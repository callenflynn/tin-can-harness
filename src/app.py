"""Application window and bridge between the UI and the agent backend."""

from __future__ import annotations

import json
from pathlib import Path
import threading

import keyring
import webview

from agent import Agent
from api import ApiClient, DEFAULT_BASE_URL
from store import KEYRING_KEY, KEYRING_SERVICE, Store, data_dir

UI_DIR = Path(__file__).resolve().parent / "ui"
INDEX_HTML = UI_DIR / "index.html"


class Bridge:
    def __init__(self, window, store=None, api=None):
        self.window = window
        self.store = store or Store(data_dir())
        self.api = api or ApiClient()
        self.settings = dict(self.store._settings)
        self.api_key = None
        self.keyring_available = None  # None = not probed yet
        self.keyring_message = None
        self.project_folder = self.settings.get("project_folder") or ""
        self.model = self.settings.get("model") or ""
        self.mode = self.settings.get("mode") or "Plan"
        self.theme = self.settings.get("theme") or "system"
        self.base_url = self.settings.get("base_url") or DEFAULT_BASE_URL
        self.api.base_url = self.base_url

        self.agent_thread = None
        self.agent = None
        self.current_session_id = None
        self._pending_models = None
        self._first_run_banner_shown = False

        self._probe_keyring()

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

    # ---------- state ----------

    def get_state(self):
        return {
            "has_key": bool(self.api_key),
            "keyring_available": self.keyring_available,
            "keyring_message": self.keyring_message,
            "needs_key": not bool(self.api_key),
            "needs_folder": not bool(self.project_folder),
            "base_url": self.base_url,
            "theme": self.theme,
            "mode": self.mode,
            "model": self.model,
            "project_folder": self.project_folder,
            "sessions": self.store.list_sessions(),
            "models": self._pending_models or [],
            "current_session": self.current_session_id,
        }

    def set_api_key(self, key):
        self.api.api_key = key
        models, error = self.api.verify_key(key)
        if error:
            self.api.api_key = None
            return {"ok": False, "error": error}
        self.api_key = key
        self.base_url = self.api.base_url
        self.settings["base_url"] = self.base_url
        self.store.set("base_url", self.base_url)
        self._pending_models = models
        if not self.model:
            self.model = models[0]
            self.settings["model"] = self.model
            self.store.set("model", self.model)
        stored = self._save_key_to_keyring(key)
        if not stored and self.keyring_available is False:
            pass  # message already set
        return {"ok": True, "models": models, "keyring_available": self.keyring_available, "keyring_message": self.keyring_message}

    def set_base_url(self, base_url):
        self.base_url = base_url.rstrip("/")
        self.api.base_url = self.base_url
        self.settings["base_url"] = self.base_url
        self.store.set("base_url", self.base_url)

    def set_project_folder(self, path):
        self.project_folder = path
        self.settings["project_folder"] = path
        self.store.set("project_folder", path)

    def select_folder(self):
        try:
            folders = self.window.create_file_dialog(webview.FOLDER_DIALOG, directory=self.project_folder or str(Path.home()))
        except Exception:
            folders = None
        if not folders:
            return None
        return folders[0]

    def save_settings(self, settings):
        for key in ("theme", "mode", "model", "base_url"):
            if key in settings:
                self.settings[key] = settings[key]
                self.store.set(key, settings[key])
        self.theme = self.settings["theme"]
        self.mode = self.settings["mode"]
        self.model = self.settings["model"]
        self.base_url = self.settings["base_url"]
        self.api.base_url = self.base_url
        return {"ok": True}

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
        self.current_session_id = sid
        session = self.store.get_session(sid)
        if session:
            self.mode = session.get("mode", self.mode)
            self.model = session.get("model", self.model)
            self.settings["mode"] = self.mode
            self.settings["model"] = self.model
            self.store.set("mode", self.mode)
            self.store.set("model", self.model)
        messages = self.store.get_messages(sid) if sid else []
        return {"session": session, "messages": messages}

    def rename_session(self, sid, name):
        self.store.rename_session(sid, name)
        return {"ok": True}

    def delete_session(self, sid):
        self.store.delete_session(sid)
        if self.current_session_id == sid:
            self.current_session_id = None
        return {"ok": True}

    # ---------- chat ----------

    def send_message(self, text):
        if not self.api_key:
            return {"ok": False, "error": "No API key."}
        if not self.project_folder:
            return {"ok": False, "error": "No project folder."}
        if self.agent_thread and self.agent_thread.is_alive():
            return {"ok": False, "error": "Already running."}

        sid = self.current_session_id
        if not sid:
            sid = self.new_session()

        self.api.api_key = self.api_key
        self.agent = Agent(
            api=self.api,
            project_folder=self.project_folder,
            mode=self.mode,
            model=self.model,
            store=self.store,
            session_id=sid,
            emit=lambda event: self._emit_event(event),
        )
        self.agent_thread = threading.Thread(target=self.agent.run, args=(text,), daemon=True)
        self.agent_thread.start()
        return {"ok": True, "session": sid}

    def approve(self, call_id, allowed):
        if self.agent:
            self.agent.approve(call_id, allowed)
        return {"ok": True}

    def stop(self):
        if self.agent:
            self.agent.stop()
            if self.agent_thread and self.agent_thread.is_alive():
                self.agent_thread.join(timeout=5.0)
        return {"ok": True}

    def _emit_event(self, event):
        self.window.evaluate_js(f"window.__calOnEvent && window.__calOnEvent({json.dumps(event)})")

    def fetch_models(self):
        try:
            models = self.api.fetch_models()
            self._pending_models = models
            self.settings["model"] = self.model or (models[0] if models else "")
            self.store.set("model", self.settings["model"])
            return {"ok": True, "models": models}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}


def main():
    bridge = Bridge(None)
    window = webview.create_window(
        "Cal AI Harness",
        str(INDEX_HTML),
        js_api=bridge,
        width=1200,
        height=800,
        min_size=(900, 600),
    )
    bridge.window = window

    def on_loaded():
        window.evaluate_js("window.__calReady && window.__calReady()")

    window.events.loaded += on_loaded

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
