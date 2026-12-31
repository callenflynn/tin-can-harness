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
from fileproc import (
    FileProcessingError,
    cleanup_temp_uploads,
    decode_upload_base64,
    load_config as load_file_config,
    process_file,
    save_upload,
    uploads_root_for,
)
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

# bu bu buggin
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
        # New conversations are general by default; workspaces are optional.
        self.project_folder = ""
        self.current_workspace_id = None
        self.workspace_name = ""
        self.conversation_mode = "general"
        self.model = self.settings.get("model") or ""
        self.mode = self.settings.get("mode") or "Plan"
        if self.mode not in ("Plan", "Act"):
            self.mode = "Plan"
        self.approval = self.settings.get("approval") or "Smart"
        if self.approval not in ("Manual", "Smart", "Auto"):
            self.approval = "Smart"
        self.persistent = bool(self.settings.get("persistent"))
        self.auto_invoke_skills = self.settings.get("auto_invoke_skills", True) is not False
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
        self._fallback_client = None
        self.execution_limits = self.store.get("execution_limits") or {}
        self.file_processing = load_file_config(self.store)
        self._file_threads: dict[str, threading.Thread] = {}
        self._file_lock = threading.Lock()
        try:
            self.interrupted_runs = self.store.recover_interrupted_runs()
        except Exception:
            self.interrupted_runs = []
        self._recover_uploaded_files()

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
            "needs_folder": False,
            "base_url": self.base_url,
            "provider": self.provider,
            "theme": self.theme,
            "titlebar": self.titlebar,
            "mode": self.mode,
            "approval": self.approval,
            "persistent": self.persistent,
            "auto_invoke_skills": self.auto_invoke_skills,
            "onboarding_done": bool(self.store.get("onboarding_done"))
            or self.store.has_successful_reply(),
            "model": self.model,
            "project_folder": self.project_folder,
            "workspace_id": self.current_workspace_id,
            "current_workspace_id": self.current_workspace_id,
            "workspace_name": self.workspace_name,
            "conversation_mode": self.conversation_mode,
            "workspaces": self.store.list_workspaces(),
            "sessions": self.store.list_sessions(),
            "models": models,
            "current_session": self.current_session_id,
            "auto_update_skills": self.auto_update_skills,
            "ponytail_mode": self.ponytail_mode,
            "execution_limits": self.execution_limits,
            "file_processing": self.file_processing,
            "file_config_defaults": load_file_config(None),
            "uploaded_files": self.files_list(),
            "context_stats": self.context_stats(),
            "interrupted_runs": [
                {
                    "run_id": run.get("run_id"),
                    "session_id": run.get("session_id"),
                    "request": run.get("request"),
                    "status": run.get("status"),
                    "error": run.get("error"),
                    "iteration_count": run.get("iteration_count"),
                }
                for run in self.interrupted_runs
            ],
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

    def workspaces_list(self):
        return {"ok": True, "workspaces": self.store.list_workspaces()}

    def create_workspace(self, name, path=None, create_dir=False):
        if not path:
            path = self.select_folder()
            if not path:
                return {"ok": False, "cancelled": True}
        try:
            workspace = self.store.create_workspace(name, path, bool(create_dir))
        except (ValueError, OSError) as exc:
            return {"ok": False, "error": str(exc)}
        return {"ok": True, "workspace": workspace, "workspaces": self.store.list_workspaces()}

    def delete_workspace(self, workspace_id):
        if self.current_session_id:
            session = self.store.get_session(self.current_session_id)
            if session and session.get("workspace_id") == workspace_id:
                self.current_workspace_id = None
                self.project_folder = ""
                self.workspace_name = ""
                self.conversation_mode = "general"
        ok = self.store.delete_workspace(workspace_id)
        return {
            "ok": ok,
            "workspaces": self.store.list_workspaces(),
            "sessions": self.store.list_sessions(),
        }

    def _apply_session_workspace(self, session):
        workspace = None
        if session and session.get("workspace_id"):
            workspace = self.store.get_workspace(session["workspace_id"])
        if workspace is not None:
            self.current_workspace_id = workspace["id"]
            self.project_folder = workspace["root_path"]
            self.workspace_name = workspace["name"]
            self.conversation_mode = "project"
        else:
            self.current_workspace_id = None
            self.project_folder = ""
            self.workspace_name = ""
            self.conversation_mode = "general"

    def set_workspace(self, workspace_id):
        """Attach a workspace to the current conversation, or select it for a new one."""
        if self.current_session_id:
            try:
                session = self.store.set_session_workspace(self.current_session_id, workspace_id)
            except ValueError as exc:
                return {"ok": False, "error": str(exc)}
            if session is None:
                return {"ok": False, "error": "Unknown conversation."}
            self._apply_session_workspace(session)
        elif workspace_id:
            workspace = self.store.get_workspace(workspace_id)
            if workspace is None:
                return {"ok": False, "error": "Unknown workspace."}
            self.current_workspace_id = workspace["id"]
            self.project_folder = workspace["root_path"]
            self.workspace_name = workspace["name"]
            self.conversation_mode = "project"
        else:
            self.current_workspace_id = None
            self.project_folder = ""
            self.workspace_name = ""
            self.conversation_mode = "general"
        return {
            "ok": True,
            "workspace": self.store.get_workspace(self.current_workspace_id),
            "workspace_id": self.current_workspace_id,
            "conversation_mode": self.conversation_mode,
            "project_folder": self.project_folder,
            "branch": self.get_git_branch(),
        }

    def set_project_folder(self, path):
        """Legacy helper: link a folder as a workspace and attach it."""
        path = (path or "").strip()
        if not path:
            return self.set_workspace(None) | {"folder": ""}
        try:
            workspace = self.store.create_workspace(None, path, False)
        except (ValueError, OSError) as exc:
            return {"ok": False, "error": str(exc)}
        result = self.set_workspace(workspace["id"])
        result["folder"] = workspace["root_path"]
        result["branch"] = self.get_git_branch()
        return result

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
                     "auto_invoke_skills", "ponytail_mode", "titlebar", "execution_limits",
                     "fallback_model", "fallback_base_url", "fallback_api_key", "file_processing"):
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
        self.auto_invoke_skills = self.settings.get("auto_invoke_skills", True) is not False
        self.auto_update_skills = self.settings.get("auto_update_skills", True) is not False
        ponytail_mode = self.settings.get("ponytail_mode")
        if ponytail_mode in ("", "lite", "full", "ultra", "off"):
            self.ponytail_mode = ponytail_mode or ""
        self.titlebar = self.settings.get("titlebar", True) is not False
        if "execution_limits" in settings and isinstance(settings["execution_limits"], dict):
            self.execution_limits = dict(settings["execution_limits"])
        if "file_processing" in settings and isinstance(settings["file_processing"], dict):
            self.file_processing = load_file_config(self.store, settings["file_processing"])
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
            return {"ok": False, "error": "No workspace is attached to this conversation."}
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

    def new_session(self, name=None, workspace_id=None, conversation_mode=None):
        if not name:
            name = "Session"
        if workspace_id is None and conversation_mode is None and self.current_workspace_id:
            workspace_id = self.current_workspace_id
        sid = self.store.create_session(
            name, None, self.model, self.mode,
            workspace_id=workspace_id, conversation_mode=conversation_mode,
        )
        self.current_session_id = sid
        self._apply_session_workspace(self.store.get_session(sid))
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
            self._apply_session_workspace(session)
        else:
            self._apply_session_workspace(None)
        messages = self.store.get_messages(sid) if sid else []
        return {"session": session, "messages": messages}

    def clear_session(self):
        if self.agent_thread and self.agent_thread.is_alive():
            self.stop()
        self.current_session_id = None
        # A new conversation defaults to a general conversation.
        self.current_workspace_id = None
        self.project_folder = ""
        self.workspace_name = ""
        self.conversation_mode = "general"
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

    def send_message(self, text, file_ids=None, workspace_id=None):
        if not self.connected:
            return {"ok": False, "error": "Connect an AI provider first."}
        if self.agent_thread and self.agent_thread.is_alive():
            return {"ok": False, "error": "Already running."}

        sid = self.current_session_id
        if not sid:
            first_line = (text or "").strip().splitlines()[0] if (text or "").strip() else "Session"
            if workspace_id is not None:
                try:
                    sid = self.new_session(first_line[:40] or "Session", workspace_id=workspace_id)
                except Exception as exc:
                    return {"ok": False, "error": str(exc)}
            else:
                sid = self.new_session(first_line[:40] or "Session")
        session = self.store.get_session(sid)
        self._apply_session_workspace(session)

        self.api.api_key = self.api_key
        self.api.base_url = self.base_url
        subagent_manager = self._ensure_subagent_manager()
        fallback_api, fallback_model = self._build_fallback()
        attached_ids = []
        if isinstance(file_ids, (list, tuple)):
            for file_id in file_ids:
                if isinstance(file_id, str) and self.store.get_uploaded_file(file_id):
                    self.store.attach_file_to_session(sid, file_id)
                    attached_ids.append(file_id)
        # Include files already attached to this session.
        for record in self.store.list_session_files(sid):
            if record["file_id"] not in attached_ids:
                attached_ids.append(record["file_id"])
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
            limits=self.execution_limits,
            fallback_api=fallback_api,
            fallback_model=fallback_model,
            file_ids=attached_ids,
            workspace_name=self.workspace_name,
            workspace_id=self.current_workspace_id,
            conversation_mode=self.conversation_mode,
        )
        self.agent_thread = threading.Thread(target=self.agent.run, args=(text,), daemon=True)
        self.agent_thread.start()
        return {"ok": True, "session": sid, "run_id": self.agent.run_id}

    def _build_fallback(self):
        """Optional configured fallback provider (settings keys, no UI needed)."""
        model = (self.settings.get("fallback_model") or "").strip()
        if not model:
            return None, None
        base = (self.settings.get("fallback_base_url") or self.base_url or "").strip()
        key = self.settings.get("fallback_api_key") or self.api_key
        if self._fallback_client is None:
            self._fallback_client = ApiClient(base_url=base, api_key=key)
        else:
            self._fallback_client.base_url = base
            self._fallback_client.api_key = key
        return self._fallback_client, model

    def context_stats(self):
        """Return context token accounting and discovery diagnostics."""
        agent = self.agent
        last_run = dict(getattr(agent, "context_stats", None) or {})
        manager = getattr(agent, "context", None)
        resources = []
        if manager is not None:
            try:
                resources = [
                    {
                        "id": item.get("id"),
                        "type": item.get("type"),
                        "description": item.get("description"),
                        "location": item.get("location"),
                    }
                    for item in manager.discover()
                ]
            except Exception:
                resources = []
        return {
            "last_run": last_run,
            "resources": resources,
            "estimate": "characters / 4 heuristic (no provider tokenizer)",
        }

    # ---------- uploaded files ----------

    def _file_summary(self, record):
        meta = record.get("meta") or {}
        return {
            "file_id": record.get("file_id"),
            "name": record.get("original_name"),
            "mime_type": record.get("mime_type"),
            "size": record.get("size"),
            "status": record.get("status"),
            "kind": meta.get("kind"),
            "engine": record.get("engine"),
            "engine_version": record.get("engine_version"),
            "page_count": record.get("page_count"),
            "token_estimate": record.get("token_estimate"),
            "delivery": meta.get("delivery"),
            "chunks": meta.get("chunks"),
            "error": record.get("error"),
            "warnings": meta.get("warnings") or [],
            "extracted_md": record.get("extracted_md_path"),
            "extracted_txt": record.get("extracted_txt_path"),
            "original_path": record.get("original_path"),
            "created_at": record.get("created_at"),
            "updated_at": record.get("updated_at"),
            "attached": bool(
                self.current_session_id
                and self.store.session_has_file(self.current_session_id, record.get("file_id"))
            ),
        }

    def files_list(self):
        return [self._file_summary(record) for record in self.store.list_uploaded_files()]

    def file_info(self, file_id):
        record = self.store.get_uploaded_file(file_id)
        if record is None:
            return {"ok": False, "error": "Unknown uploaded file."}
        summary = self._file_summary(record)
        try:
            summary["chunk_count"] = len(self.store.list_file_chunks(file_id))
        except Exception:
            summary["chunk_count"] = 0
        return {"ok": True, "file": summary}

    def _emit_file_status(self, file_id, status=None, detail=None):
        record = self.store.get_uploaded_file(file_id)
        if record is None:
            return
        self._emit_event({
            "type": "file_status",
            "file_id": file_id,
            "status": status or record.get("status"),
            "detail": detail,
            "file": self._file_summary(record),
        })

    def _process_upload_async(self, file_id):
        def status_callback(status, record, detail=None):
            self._emit_file_status(file_id, status, detail)

        try:
            process_file(
                self.store, uploads_root_for(data_dir()), file_id,
                config=load_file_config(self.store), status_callback=status_callback,
            )
        except Exception as exc:
            self.store.update_uploaded_file(file_id, status="failed", error=str(exc))
            self._emit_file_status(file_id, "failed", str(exc))
        finally:
            with self._file_lock:
                self._file_threads.pop(file_id, None)

    def _start_file_processing(self, file_id):
        with self._file_lock:
            existing = self._file_threads.get(file_id)
            if existing is not None and existing.is_alive():
                return
            thread = threading.Thread(
                target=self._process_upload_async, args=(file_id,), daemon=True
            )
            self._file_threads[file_id] = thread
            thread.start()

    def _recover_uploaded_files(self):
        try:
            with self._file_lock:
                cleanup_temp_uploads(uploads_root_for(data_dir()))
            for record in self.store.list_recoverable_files():
                original = Path(record.get("original_path") or "")
                if original.is_file():
                    self.store.update_uploaded_file(record["file_id"], status="processing")
                    self._start_file_processing(record["file_id"])
                else:
                    self.store.update_uploaded_file(
                        record["file_id"], status="failed", error="Original upload was not found on disk."
                    )
        except Exception:
            pass

    def upload_file(self, name, data_base64):
        """Store an uploaded file and start automatic extraction in the background."""
        config = load_file_config(self.store)
        try:
            data = decode_upload_base64(data_base64, config["max_upload_bytes"])
            record = save_upload(self.store, uploads_root_for(data_dir()), name, data, config)
        except FileProcessingError as exc:
            return {"ok": False, "error": str(exc)}
        except Exception as exc:
            return {"ok": False, "error": f"Upload failed: {exc}"}
        file_id = record["file_id"]
        if self.current_session_id:
            self.store.attach_file_to_session(self.current_session_id, file_id)
        summary = self._file_summary(record)
        self._emit_file_status(file_id, record.get("status"))
        if config.get("auto_extract") and record.get("status") not in ("ready", "failed"):
            self._start_file_processing(file_id)
        return {"ok": True, "file": summary, "duplicate": bool(record.get("duplicate"))}

    def retry_file(self, file_id):
        record = self.store.get_uploaded_file(file_id)
        if record is None:
            return {"ok": False, "error": "Unknown uploaded file."}
        if not Path(record.get("original_path") or "").is_file():
            return {"ok": False, "error": "Original upload was not found on disk."}
        self.store.update_uploaded_file(file_id, status="processing", error=None)
        self._start_file_processing(file_id)
        return {"ok": True, "file": self._file_summary(self.store.get_uploaded_file(file_id))}

    def file_attach(self, file_id):
        record = self.store.get_uploaded_file(file_id)
        if record is None:
            return {"ok": False, "error": "Unknown uploaded file."}
        if not self.current_session_id:
            return {"ok": True, "attached": False, "note": "Will attach when a message is sent."}
        self.store.attach_file_to_session(self.current_session_id, file_id)
        return {"ok": True, "attached": True}

    def file_detach(self, file_id):
        if self.current_session_id:
            try:
                self.store.conn.execute(
                    "DELETE FROM session_files WHERE session_id = ? AND file_id = ?",
                    (self.current_session_id, file_id),
                )
                self.store.conn.commit()
            except Exception:
                pass
        return {"ok": True}

    def file_extracted(self, file_id, fmt="md"):
        record = self.store.get_uploaded_file(file_id)
        if record is None:
            return {"ok": False, "error": "Unknown uploaded file."}
        fmt = "txt" if str(fmt).lower() in ("txt", "text", "plain") else "md"
        path = record.get("extracted_md_path") if fmt == "md" else record.get("extracted_txt_path")
        if record.get("status") != "ready" or not path or not Path(path).is_file():
            return {"ok": False, "error": record.get("error") or "Extraction is not ready."}
        try:
            content = Path(path).read_text(encoding="utf-8", errors="replace")
        except OSError as exc:
            return {"ok": False, "error": str(exc)}
        name = Path(record.get("original_name") or "document").stem + (".md" if fmt == "md" else ".txt")
        return {
            "ok": True, "content": content[:2_000_000], "format": fmt,
            "filename": name, "truncated": len(content) > 2_000_000,
            "file": self._file_summary(record),
        }

    def file_download(self, file_id, fmt="md"):
        result = self.file_extracted(file_id, fmt)
        if not result.get("ok"):
            return result
        return {
            "ok": True, "filename": result["filename"], "content": result["content"],
            "mime_type": "text/markdown" if result["format"] == "md" else "text/plain",
        }

    def file_open(self, file_id, which="original"):
        record = self.store.get_uploaded_file(file_id)
        if record is None:
            return {"ok": False, "error": "Unknown uploaded file."}
        if which in ("md", "markdown"):
            path = record.get("extracted_md_path")
        elif which in ("txt", "text"):
            path = record.get("extracted_txt_path")
        else:
            path = record.get("original_path")
        if not path or not Path(path).is_file():
            return {"ok": False, "error": "File is not available."}
        try:
            if sys.platform.startswith("win"):
                os.startfile(path)  # type: ignore[attr-defined]
            elif sys.platform == "darwin":
                subprocess.Popen(["open", path])
            else:
                subprocess.Popen(["xdg-open", path])
            return {"ok": True, "path": path}
        except Exception as exc:
            return {"ok": False, "error": str(exc), "path": path}

    def list_runs(self, limit=50, session_id=None):
        try:
            return self.store.list_runs(limit=limit, session_id=session_id)
        except Exception:
            return []

    def resume_run(self, run_id=None):
        """Resume an interrupted or limit-stopped run from its last checkpoint."""
        if self.agent_thread and self.agent_thread.is_alive():
            return {"ok": False, "error": "Already running."}
        if not self.connected:
            return {"ok": False, "error": "Connect an AI provider first."}
        run = self.store.get_run(run_id) if run_id else None
        if run is None:
            candidates = [r for r in self.store.list_runs(limit=20) if r.get("status") in ("recovering", "failed")]
            candidates = [r for r in candidates if not r.get("session_id") or self.store.get_session(r["session_id"])]
            run = candidates[0] if candidates else None
        if run is None:
            return {"ok": False, "error": "No unfinished run to resume."}
        if run.get("session_id"):
            self.current_session_id = run["session_id"]
        else:
            if not self.current_session_id:
                self.current_session_id = self.new_session((run.get("request") or "Resumed")[:40])
        sid = self.current_session_id
        self._apply_session_workspace(self.store.get_session(sid))
        self.api.api_key = self.api_key
        self.api.base_url = self.base_url
        fallback_api, fallback_model = self._build_fallback()
        self.agent = Agent(
            api=self.api,
            project_folder=self.project_folder,
            mode=self.mode,
            model=run.get("model") or self.model,
            store=self.store,
            session_id=sid,
            emit=lambda event: self._emit_event(event),
            approval=self.approval,
            persistent=self.persistent,
            skill_manager=self.skill_manager,
            subagent_manager=self._ensure_subagent_manager(),
            ponytail_mode=self.ponytail_mode,
            limits=self.execution_limits,
            fallback_api=fallback_api,
            fallback_model=fallback_model,
            run_id=run["run_id"],
            workspace_name=self.workspace_name,
            workspace_id=self.current_workspace_id,
            conversation_mode=self.conversation_mode,
        )
        self.agent_thread = threading.Thread(target=self.agent.resume, args=(run["run_id"],), daemon=True)
        self.agent_thread.start()
        return {"ok": True, "run_id": run["run_id"], "session": sid}

    def steer_message(self, text):
        """Inject a user message into the running agent loop."""
        if self.agent is None or not (self.agent_thread and self.agent_thread.is_alive()):
            return {"ok": False, "error": "No model is running."}
        try:
            ok = self.agent.steer(text)
        except Exception as exc:
            return {"ok": False, "error": str(exc)}
        if not ok:
            return {"ok": False, "error": "Empty message."}
        return {"ok": True}

    def _ensure_subagent_manager(self):
        if self.subagent_manager is None:
            from subagents import SubagentManager
            self.subagent_manager = SubagentManager(
                self.store,
                self.api,
                project_folder=self.project_folder,
                emit=lambda event: self._emit_event(event),
                skill_manager=self.skill_manager,
            )
            self.subagent_manager.recover_after_restart()
        else:
            self.subagent_manager.project_folder = self.project_folder
            self.subagent_manager.main_api = self.api
            self.subagent_manager.skill_manager = self.skill_manager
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

    def subagent_transcript(self, subagent_id):
        manager = self._ensure_subagent_manager()
        sub = manager.get_subagent(subagent_id)
        if sub is None:
            return {"ok": False, "error": "Unknown subagent."}
        return {
            "ok": True,
            "subagent_id": sub.id,
            "task": sub.task,
            "status": sub.status,
            "model": sub.actual_model or sub.requested_model or "",
            "report": sub.result,
            "errors": sub.errors,
            "transcript": list(sub.transcript or []),
        }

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
            if bridge._fallback_client is not None:
                bridge._fallback_client.close()
        except Exception:
            pass
        try:
            cleanup_temp_uploads(uploads_root_for(data_dir()))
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
