"""Application window and bridge between the UI and the agent backend."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path
import threading

import keyring
import webview

from agent import Agent
from api import ApiClient, DEFAULT_BASE_URL
from skills import SkillError, SkillManager
from store import KEYRING_KEY, KEYRING_SERVICE, Store, data_dir

UI_DIR = Path(__file__).resolve().parent / "ui"
INDEX_HTML = UI_DIR / "index.html"

MAX_LISTED_FILES = 300
SKIP_DIRS = {".git", "node_modules", ".venv", "venv", "__pycache__", "dist", "build", ".idea", ".vscode"}


def _clear_web_cache() -> None:
    """Remove QtWebEngine's HTTP cache so changed UI files load on every start."""
    cache_root = Path(os.environ.get("XDG_CACHE_HOME") or (Path.home() / ".cache"))
    names = {"app.py"}
    try:
        name = Path(sys.argv[0]).name
        if name:
            names.add(name)
    except Exception:
        pass
    for name in names:
        base = cache_root / name / "QtWebEngine" / "pywebview"
        for sub in ("Cache", "Code Cache"):
            target = base / sub
            if target.is_dir():
                shutil.rmtree(target, ignore_errors=True)


def _qt_window_actions():
    """Build a QObject that runs window actions on the Qt GUI thread."""
    try:
        from PyQt6.QtCore import Qt, QObject, pyqtSignal
    except Exception:
        return None

    class WindowActions(QObject):
        startMove = pyqtSignal()
        toggleMax = pyqtSignal()
        setFrameless = pyqtSignal(bool)

        def __init__(self):
            super().__init__()
            self.window = None
            self.startMove.connect(self._on_start_move)
            self.toggleMax.connect(self._on_toggle_max)
            self.setFrameless.connect(self._on_set_frameless)

        def _native(self):
            win = self.window
            return getattr(win, "native", None) if win is not None else None

        def _on_start_move(self):
            native = self._native()
            if native is None:
                return
            handle = native.windowHandle()
            if handle is not None:
                handle.startSystemMove()

        def _on_toggle_max(self):
            native = self._native()
            if native is None:
                return
            if native.isMaximized():
                native.showNormal()
            else:
                native.showMaximized()

        def _on_set_frameless(self, frameless):
            native = self._native()
            if native is None:
                return
            was_maximized = native.isMaximized()
            native.frameless = bool(frameless)
            native.setWindowFlag(Qt.WindowType.FramelessWindowHint, bool(frameless))
            native.show()
            if was_maximized:
                native.showMaximized()

    return WindowActions()


class Bridge:
    def __init__(self, window, store=None, api=None, window_actions=None):
        self.window = window
        self.store = store or Store(data_dir())
        self.skill_manager = SkillManager(data_dir())
        self.api = api or ApiClient()
        self.subagent_manager = None
        self.window_actions = window_actions
        self.settings = dict(self.store._settings)
        self.api_key = None
        self.keyring_available = None  # None = not probed yet
        self.keyring_message = None
        self.connected = False
        self.provider = self.settings.get("provider") or ""
        self.project_folder = self.settings.get("project_folder") or ""
        self.model = self.settings.get("model") or ""
        self.mode = self.settings.get("mode") or "Plan"
        if self.mode not in ("Plan", "Act"):
            self.mode = "Plan"
        self.approval = self.settings.get("approval") or "Smart"
        if self.approval not in ("Manual", "Smart", "Auto"):
            self.approval = "Smart"
        self.persistent = bool(self.settings.get("persistent"))
        self.theme = self.settings.get("theme") or "ember"
        self.titlebar = self.settings.get("titlebar", True) is not False
        self.base_url = self.settings.get("base_url") or DEFAULT_BASE_URL
        self.auto_update_skills = self.settings.get(
            "auto_update_skills", self.skill_manager.status()["auto_update_skills"]
        ) is not False
        self.skill_manager.set_auto_update(self.auto_update_skills)
        self.ponytail_mode = self.settings.get("ponytail_mode") or ""
        if self.ponytail_mode not in ("", "lite", "full", "ultra", "off"):
            self.ponytail_mode = ""
        self.api.base_url = self.base_url

        self.agent_thread = None
        self.agent = None
        self.current_session_id = None
        self._pending_models = []
        self._first_run_banner_shown = False

        self._probe_keyring()
        self._restore_connection()
        self.skill_sync_thread = threading.Thread(
            target=self.skill_manager.sync_defaults,
            kwargs={"check_updates": self.auto_update_skills},
            daemon=True,
        )
        self.skill_sync_thread.start()

    # ---------- keyring ----------

    def _probe_keyring(self):
        try:
            keyring.get_password(KEYRING_SERVICE, KEYRING_KEY)
            self.keyring_available = True
        except Exception as exc:
            self.keyring_available = False
            self.keyring_message = f"No OS keyring available: {exc}. The API key will be kept in memory only."

    def _load_key_from_keyring(self):
        if not self.keyring_available:
            return None
        try:
            return keyring.get_password(KEYRING_SERVICE, KEYRING_KEY)
        except Exception:
            return None

    def _save_key_to_keyring(self, key):
        if not self.keyring_available:
            return False
        try:
            keyring.set_password(KEYRING_SERVICE, KEYRING_KEY, key)
            return True
        except Exception as exc:
            self.keyring_available = False
            self.keyring_message = (
                f"Cannot write to the OS keyring ({exc}). Keeping the key in memory only."
            )
            return False

    def _clear_key_from_keyring(self):
        if not self.keyring_available:
            return
        try:
            keyring.delete_password(KEYRING_SERVICE, KEYRING_KEY)
        except Exception:
            pass

    def _restore_connection(self):
        saved = self._load_key_from_keyring()
        if saved:
            self.api_key = saved
            self.api.api_key = saved
            self.connected = True
        elif self.provider in ("local/ollama", "custom") and self.settings.get("connected"):
            # Keyless local/custom endpoints have nothing to read from the keyring.
            self.connected = True

    # ---------- state ----------

    def get_state(self):
        models = self._pending_models or ([self.model] if self.model else [])
        return {
            "has_key": self.connected,
            "keyring_available": self.keyring_available,
            "keyring_message": self.keyring_message,
            "needs_key": not self.connected,
            "needs_folder": not bool(self.project_folder),
            "base_url": self.base_url,
            "provider": self.provider,
            "theme": self.theme,
            "titlebar": self.titlebar,
            "mode": self.mode,
            "approval": self.approval,
            "persistent": self.persistent,
            "onboarding_done": bool(self.store.get("onboarding_done"))
            or self.store.has_successful_reply(),
            "model": self.model,
            "project_folder": self.project_folder,
            "sessions": self.store.list_sessions(),
            "models": models,
            "current_session": self.current_session_id,
            "auto_update_skills": self.auto_update_skills,
            "ponytail_mode": self.ponytail_mode,
        }

    def connect_provider(self, provider, base_url, key="", model=None):
        base_url = (base_url or "").strip().rstrip("/")
        key = (key or "").strip()
        model = (model or "").strip()
        if not base_url:
            return {"ok": False, "error": "Base URL is required."}
        if provider not in ("local/ollama", "custom") and not key:
            return {"ok": False, "error": "API key is required."}

        previous_base = self.api.base_url
        self.api.base_url = base_url
        models, error = self.api.verify_key(key)
        if error:
            self.api.base_url = previous_base
            self.api.api_key = self.api_key
            return {"ok": False, "error": error}

        self.base_url = base_url
        self.provider = provider or "custom"
        self.api_key = key
        self.api.api_key = key
        self.api.base_url = base_url
        self.connected = True
        self._pending_models = list(models)
        if model:
            if model not in self._pending_models:
                self._pending_models.append(model)
            self.model = model
        elif self.model in self._pending_models:
            pass
        else:
            self.model = self._pending_models[0] if self._pending_models else ""

        for name, value in (
            ("base_url", self.base_url),
            ("provider", self.provider),
            ("model", self.model),
            ("connected", True),
        ):
            self.settings[name] = value
            self.store.set(name, value)

        if key:
            self._save_key_to_keyring(key)
        else:
            self._clear_key_from_keyring()

        return {
            "ok": True,
            "models": self._pending_models,
            "model": self.model,
            "provider": self.provider,
            "base_url": self.base_url,
            "keyring_available": self.keyring_available,
            "keyring_message": self.keyring_message,
        }

    def set_project_folder(self, path):
        self.project_folder = path or ""
        self.settings["project_folder"] = self.project_folder
        self.store.set("project_folder", self.project_folder)
        return {"ok": True, "folder": self.project_folder, "branch": self.get_git_branch()}

    def select_folder(self):
        try:
            folders = self.window.create_file_dialog(
                webview.FileDialog.FOLDER,
                directory=self.project_folder or str(Path.home()),
            )
        except Exception:
            try:
                folders = self.window.create_file_dialog(
                    webview.FOLDER_DIALOG,
                    directory=self.project_folder or str(Path.home()),
                )
            except Exception:
                folders = None
        if not folders:
            return None
        return folders[0]

    def save_settings(self, settings):
        for key in ("theme", "mode", "model", "approval", "persistent", "auto_update_skills",
                     "ponytail_mode", "titlebar"):
            if key in settings and settings[key] is not None:
                self.settings[key] = settings[key]
                self.store.set(key, settings[key])
        self.theme = self.settings.get("theme") or self.theme
        mode = self.settings.get("mode") or self.mode
        if mode in ("Plan", "Act"):
            self.mode = mode
        self.model = self.settings.get("model") or self.model
        if "model" in settings and self.current_session_id:
            try:
                self.store.set_session_model(self.current_session_id, self.model)
            except Exception:
                pass
        approval = self.settings.get("approval") or self.approval
        if approval in ("Manual", "Smart", "Auto"):
            self.approval = approval
        self.persistent = bool(self.settings.get("persistent"))
        self.auto_update_skills = self.settings.get("auto_update_skills", True) is not False
        ponytail_mode = self.settings.get("ponytail_mode")
        if ponytail_mode in ("", "lite", "full", "ultra", "off"):
            self.ponytail_mode = ponytail_mode or ""
        self.titlebar = self.settings.get("titlebar", True) is not False
        self.store.set("mode", self.mode)
        if "auto_update_skills" in settings:
            self.skill_manager.set_auto_update(self.auto_update_skills)
        if "titlebar" in settings:
            self._apply_titlebar()
        return {"ok": True}

    def get_git_branch(self, path=None):
        folder = path or self.project_folder
        if not folder or not os.path.isdir(folder):
            return ""
        try:
            done = subprocess.run(
                ["git", "-C", folder, "rev-parse", "--abbrev-ref", "HEAD"],
                capture_output=True,
                text=True,
                timeout=4,
            )
        except Exception:
            return ""
        return done.stdout.strip() if done.returncode == 0 else ""

    # ---------- project inspection ----------

    def list_project_files(self):
        folder = self.project_folder
        if not folder or not os.path.isdir(folder):
            return []
        flags = {}
        try:
            done = subprocess.run(
                ["git", "-C", folder, "status", "--porcelain"],
                capture_output=True,
                text=True,
                timeout=6,
            )
            if done.returncode == 0:
                for line in done.stdout.splitlines():
                    if len(line) < 4:
                        continue
                    code, rel = line[:2], line[3:].strip()
                    if " -> " in rel:
                        rel = rel.split(" -> ", 1)[1]
                    rel = rel.strip('"')
                    flags[rel] = "add" if ("?" in code or "A" in code) else "mod"
        except Exception:
            pass
        base = os.path.realpath(folder)
        files = []
        for root, dirs, names in os.walk(base):
            dirs[:] = sorted(d for d in dirs if d not in SKIP_DIRS and not d.startswith("."))
            for name in sorted(names):
                if name.startswith(".") and name not in (".gitignore", ".env.example"):
                    continue
                rel = os.path.relpath(os.path.join(root, name), base).replace(os.sep, "/")
                files.append({"name": rel, "flag": flags.get(rel, "")})
        files.sort(key=lambda f: (f["flag"] == "", f["name"]))
        return files[:MAX_LISTED_FILES]

    def get_diff(self):
        folder = self.project_folder
        if not folder or not os.path.isdir(folder):
            return {"ok": False, "error": "No project folder selected."}
        try:
            done = subprocess.run(
                ["git", "-C", folder, "diff", "--no-color"],
                capture_output=True,
                text=True,
                timeout=9,
            )
            if done.returncode != 0:
                lines = (done.stderr or "").strip().splitlines()
                return {"ok": False, "error": lines[0] if lines else "Not a git repository."}
            status = subprocess.run(
                ["git", "-C", folder, "status", "--porcelain"],
                capture_output=True,
                text=True,
                timeout=6,
            )
            count = len([l for l in (status.stdout or "").splitlines() if l.strip()])
            return {"ok": True, "diff": done.stdout[:80000], "files": count}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    # ---------- sessions ----------

    def list_sessions(self):
        return self.store.list_sessions()

    def new_session(self, name=None):
        if not name:
            name = "Session"
        sid = self.store.create_session(name, self.project_folder, self.model, self.mode)
        self.current_session_id = sid
        return sid

    def open_session(self, sid):
        if self.agent_thread and self.agent_thread.is_alive():
            self.stop()
        self.current_session_id = sid
        session = self.store.get_session(sid)
        if session:
            mode = session.get("mode", self.mode)
            if mode in ("Plan", "Act"):
                self.mode = mode
                self.settings["mode"] = mode
                self.store.set("mode", mode)
            model = session.get("model") or self.model
            self.model = model
            self.settings["model"] = model
            self.store.set("model", model)
        messages = self.store.get_messages(sid) if sid else []
        return {"session": session, "messages": messages}

    def clear_session(self):
        if self.agent_thread and self.agent_thread.is_alive():
            self.stop()
        self.current_session_id = None
        return {"ok": True}

    def rename_session(self, sid, name):
        self.store.rename_session(sid, name)
        return {"ok": True}

    def delete_session(self, sid):
        if not sid:
            return {"ok": False, "error": "Missing session id."}
        if self.agent_thread and self.agent_thread.is_alive():
            running_sid = getattr(self.agent, "session_id", None)
            if sid == self.current_session_id or sid == running_sid:
                self.stop()
        self.store.delete_session(sid)
        if self.current_session_id == sid:
            self.current_session_id = None
        return {
            "ok": True,
            "sessions": self.store.list_sessions(),
            "current_session": self.current_session_id,
        }

    # ---------- chat ----------

    def send_message(self, text):
        if not self.connected:
            return {"ok": False, "error": "Connect an AI provider first."}
        if not self.project_folder:
            return {"ok": False, "error": "Choose a project folder first."}
        if self.agent_thread and self.agent_thread.is_alive():
            return {"ok": False, "error": "Already running."}

        sid = self.current_session_id
        if not sid:
            first_line = (text or "").strip().splitlines()[0] if (text or "").strip() else "Session"
            sid = self.new_session(first_line[:40] or "Session")

        self.api.api_key = self.api_key
        self.api.base_url = self.base_url
        subagent_manager = self._ensure_subagent_manager()
        self.agent = Agent(
            api=self.api,
            project_folder=self.project_folder,
            mode=self.mode,
            model=self.model,
            store=self.store,
            session_id=sid,
            emit=lambda event: self._emit_event(event),
            approval=self.approval,
            persistent=self.persistent,
            skill_manager=self.skill_manager,
            subagent_manager=subagent_manager,
            ponytail_mode=self.ponytail_mode,
        )
        self.agent_thread = threading.Thread(target=self.agent.run, args=(text,), daemon=True)
        self.agent_thread.start()
        return {"ok": True, "session": sid}

    def _ensure_subagent_manager(self):
        if self.subagent_manager is None:
            from subagents import SubagentManager
            self.subagent_manager = SubagentManager(
                self.store,
                self.api,
                project_folder=self.project_folder,
                emit=lambda event: self._emit_event(event),
            )
            self.subagent_manager.recover_after_restart()
        else:
            self.subagent_manager.project_folder = self.project_folder
            self.subagent_manager.main_api = self.api
        return self.subagent_manager

    def approve(self, call_id, allowed):
        accepted = False
        if self.agent:
            try:
                accepted = bool(self.agent.approve(call_id, bool(allowed)))
            except Exception:
                accepted = False
        return {"ok": accepted}

    def stop(self):
        if self.agent:
            try:
                self.agent.stop()
            except Exception:
                pass
        thread = self.agent_thread
        if (
            thread
            and thread.is_alive()
            and thread is not threading.current_thread()
        ):
            thread.join(timeout=3.0)
        return {"ok": True}

    def _emit_event(self, event):
        try:
            payload = json.dumps(event)
            self.window.evaluate_js(f"window.__calOnEvent && window.__calOnEvent({payload})")
        except Exception:
            pass

    def fetch_models(self):
        if not self.connected:
            return {"ok": False, "error": "Not connected."}
        try:
            models = self.api.fetch_models()
            self._pending_models = models
            if not self.model and models:
                self.model = models[0]
                self.settings["model"] = self.model
                self.store.set("model", self.model)
            return {"ok": True, "models": models, "model": self.model}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    # ---------- skills ----------

    def skills_state(self):
        return {
            "installed": self.skill_manager.list_installed(),
            "status": self.skill_manager.status(),
        }

    def skills_discover(self, repository):
        try:
            return {"ok": True, "skills": self.skill_manager.discover_repository(repository)}
        except SkillError as exc:
            return {"ok": False, "error": str(exc)}

    def skills_install(self, repository, path, name=None):
        try:
            return {"ok": True, "skill": self.skill_manager.install_skill(repository, path, name)}
        except SkillError as exc:
            return {"ok": False, "error": str(exc)}

    def skills_enable(self, name, enabled):
        try:
            return {"ok": True, "skill": self.skill_manager.set_enabled(name, bool(enabled))}
        except SkillError as exc:
            return {"ok": False, "error": str(exc)}

    def skills_uninstall(self, name):
        try:
            return {"ok": True, "skill": self.skill_manager.uninstall(name)}
        except SkillError as exc:
            return {"ok": False, "error": str(exc)}

    def skills_check_updates(self):
        try:
            updates = self.skill_manager.check_updates()
            error = self.skill_manager.status().get("updater_error")
            return {"ok": not bool(error), "updates": updates, "error": error}
        except SkillError as exc:
            return {"ok": False, "error": str(exc)}

    def skills_update(self, name):
        try:
            return {"ok": True, "skill": self.skill_manager.update_skill(name)}
        except SkillError as exc:
            return {"ok": False, "error": str(exc)}

    def skills_update_all(self):
        try:
            results = self.skill_manager.update_all()
            error = self.skill_manager.status().get("updater_error")
            return {"ok": not bool(error), "results": results, "error": error}
        except SkillError as exc:
            return {"ok": False, "error": str(exc)}

    def skills_view(self, name):
        try:
            return {"ok": True, "skill": self.skill_manager.view_skill(name, allow_unavailable=True)}
        except SkillError as exc:
            return {"ok": False, "error": str(exc)}

    def skills_resources(self, name):
        try:
            return {"ok": True, "resources": self.skill_manager.list_resources(name, allow_unavailable=True)}
        except SkillError as exc:
            return {"ok": False, "error": str(exc)}

    # ---------- subagents ----------

    def subagents_config(self):
        manager = self._ensure_subagent_manager()
        return {
            "config": manager.get_config(),
            "models": manager.available_models(self.model, self.provider),
        }

    def subagents_update_config(self, patch):
        manager = self._ensure_subagent_manager()
        try:
            return {"ok": True, "config": manager.update_config(patch)}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def subagents_add_model(self, entry):
        manager = self._ensure_subagent_manager()
        try:
            return {"ok": True, "model": manager.add_model(entry)}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def subagents_update_model(self, display_name, patch):
        manager = self._ensure_subagent_manager()
        try:
            return {"ok": True, "model": manager.update_model(display_name, patch)}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def subagents_remove_model(self, display_name):
        manager = self._ensure_subagent_manager()
        try:
            return {"ok": True, "result": manager.remove_model(display_name)}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def subagents_test_model(self, entry):
        manager = self._ensure_subagent_manager()
        try:
            model_config, _ = manager.select_model(
                entry.get("model") if isinstance(entry, dict) else None,
                self.model, self.base_url, self.api_key,
            )
            base_url = (entry or {}).get("base_url") or model_config.get("base_url") or self.base_url
            api_key = manager.resolve_api_key(model_config)
            test_api = ApiClient(base_url=base_url, api_key=api_key)
            try:
                models = test_api.fetch_models()
                return {"ok": True, "models": models}
            finally:
                test_api.close()
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def subagents_list(self):
        manager = self._ensure_subagent_manager()
        return {"ok": True, "subagents": manager.list_subagents(), "usage": manager.usage_summary()}

    def subagents_cancel(self, subagent_id):
        manager = self._ensure_subagent_manager()
        try:
            return {"ok": True, "result": manager.cancel(subagent_id)}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    # ---------- window controls ----------

    def window_minimize(self):
        try:
            self.window.minimize()
        except Exception:
            pass
        return {"ok": True}

    def window_toggle_maximize(self):
        if self.window_actions is not None and self.window_actions.window is not None:
            self.window_actions.toggleMax.emit()
        return {"ok": True}

    def window_start_move(self):
        if self.window_actions is not None and self.window_actions.window is not None:
            self.window_actions.startMove.emit()
        return {"ok": True}

    def window_close(self):
        try:
            self.window.destroy()
        except Exception:
            pass
        return {"ok": True}

    def _apply_titlebar(self):
        if self.window_actions is not None and self.window_actions.window is not None:
            try:
                self.window_actions.setFrameless.emit(not self.titlebar)
            except Exception:
                pass


def main():
    _clear_web_cache()
    window_actions = _qt_window_actions()
    bridge = Bridge(None, window_actions=window_actions)
    window = webview.create_window(
        "Cal AI",
        str(INDEX_HTML),
        js_api=bridge,
        width=1200,
        height=800,
        min_size=(900, 600),
        frameless=not bridge.titlebar,
        easy_drag=False,
        background_color="#09090b",
        text_select=True,
    )
    bridge.window = window
    if window_actions is not None:
        window_actions.window = window

    def on_closed():
        bridge.stop()
        try:
            bridge.api.close()
        except Exception:
            pass
        try:
            bridge.store.close()
        except Exception:
            pass

    window.events.closed += on_closed
    webview.start(private_mode=False, storage_path=str(data_dir()))


if __name__ == "__main__":
    main()
