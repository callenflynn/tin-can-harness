"""SQLite session store and user settings for Cal AI Harness."""

from __future__ import annotations

import json
import os
import sqlite3
import time
import uuid
from pathlib import Path
from typing import Any

APP_NAME = "cal-ai-harness"
KEYRING_SERVICE = "cal-ai-harness"
KEYRING_KEY = "api_key"

DEFAULT_SETTINGS = {
    "base_url": "https://ai.callen.page/v1",
    "theme": "ember",
    "titlebar": True,
    "mode": "Plan",
    "approval": "Smart",
    "persistent": False,
    "provider": "",
    "model": "",
    "project_folder": "",
    "onboarding_done": False,
}


def data_dir() -> Path:
    """User data directory, following XDG on Linux."""
    env = os.environ.get("XDG_DATA_HOME") or os.environ.get("APPDATA")
    if env:
        return Path(env) / APP_NAME
    home = Path.home()
    if os.name == "nt":
        return home / "AppData" / "Roaming" / APP_NAME
    return home / ".local" / "share" / APP_NAME


def now() -> float:
    return time.time()


class Store:
    def __init__(self, directory: Path | str | None = None):
        self.directory = Path(directory or data_dir())
        self.directory.mkdir(parents=True, exist_ok=True)
        self.db_path = self.directory / "sessions.db"
        self.settings_path = self.directory / "settings.json"
        self.conn = sqlite3.connect(self.db_path, check_same_thread=False)
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA foreign_keys = ON")
        self._init_db()
        self._settings = dict(DEFAULT_SETTINGS)
        self._load_settings()

    def _init_db(self) -> None:
        self.conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS sessions (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                project_folder TEXT,
                model TEXT,
                mode TEXT,
                created_at REAL NOT NULL,
                updated_at REAL NOT NULL
            );
            CREATE TABLE IF NOT EXISTS messages (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                session_id TEXT NOT NULL,
                role TEXT NOT NULL,
                content TEXT,
                thinking TEXT,
                tool_calls TEXT,
                tool_call_id TEXT,
                usage TEXT,
                created_at REAL NOT NULL,
                FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id, id);
            CREATE TABLE IF NOT EXISTS subagent_runs (
                subagent_id TEXT PRIMARY KEY,
                task TEXT,
                status TEXT NOT NULL,
                model TEXT,
                reasoning TEXT,
                report TEXT,
                created_at REAL NOT NULL,
                updated_at REAL NOT NULL
            );
            """
        )
        self.conn.commit()

        cols = {r["name"] for r in self.conn.execute("PRAGMA table_info(messages)")}
        if "tool_call_id" not in cols:
            self.conn.execute("ALTER TABLE messages ADD COLUMN tool_call_id TEXT")
            self.conn.commit()
        if "thinking" not in cols:
            self.conn.execute("ALTER TABLE messages ADD COLUMN thinking TEXT")
            self.conn.commit()

    def _load_settings(self) -> None:
        if self.settings_path.exists():
            try:
                with open(self.settings_path, "r", encoding="utf-8") as f:
                    data = json.load(f)
                if isinstance(data, dict):
                    self._settings.update(data)
            except (OSError, json.JSONDecodeError):
                pass

    def save_settings(self) -> None:
        tmp = self.settings_path.with_suffix(".json.tmp")
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(self._settings, f, indent=2)
        tmp.replace(self.settings_path)

    def get(self, key: str) -> Any:
        return self._settings.get(key)

    def set(self, key: str, value: Any) -> None:
        self._settings[key] = value
        self.save_settings()

    # sessions

    def list_sessions(self) -> list[dict]:
        rows = self.conn.execute(
            "SELECT id, name, project_folder, model, mode, created_at, updated_at "
            "FROM sessions ORDER BY updated_at DESC"
        ).fetchall()
        return [dict(r) for r in rows]

    def create_session(
        self, name: str, project_folder: str | None, model: str, mode: str
    ) -> str:
        sid = uuid.uuid4().hex
        t = now()
        self.conn.execute(
            "INSERT INTO sessions (id, name, project_folder, model, mode, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
            (sid, name, project_folder, model, mode, t, t),
        )
        self.conn.commit()
        return sid

    def get_session(self, sid: str) -> dict | None:
        row = self.conn.execute(
            "SELECT * FROM sessions WHERE id = ?", (sid,)
        ).fetchone()
        return dict(row) if row else None

    def rename_session(self, sid: str, name: str) -> None:
        self.conn.execute(
            "UPDATE sessions SET name = ?, updated_at = ? WHERE id = ?",
            (name, now(), sid),
        )
        self.conn.commit()

    def set_session_model(self, sid: str, model: str) -> None:
        self.conn.execute(
            "UPDATE sessions SET model = ?, updated_at = ? WHERE id = ?",
            (model, now(), sid),
        )
        self.conn.commit()

    def delete_session(self, sid: str) -> None:
        self.conn.execute("DELETE FROM sessions WHERE id = ?", (sid,))
        self.conn.commit()

    # messages

    def has_successful_reply(self) -> bool:
        """True when at least one assistant message with text is stored."""
        row = self.conn.execute(
            "SELECT 1 FROM messages "
            "WHERE role = 'assistant' AND content IS NOT NULL AND TRIM(content) != '' LIMIT 1"
        ).fetchone()
        return row is not None

    def append_message(
        self,
        session_id: str,
        role: str,
        content: str | None,
        tool_calls: list[dict] | None = None,
        tool_call_id: str | None = None,
        usage: dict | None = None,
        thinking: str | None = None,
    ) -> int:
        cur = self.conn.execute(
            "INSERT INTO messages (session_id, role, content, thinking, tool_calls, tool_call_id, usage, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (
                session_id,
                role,
                content,
                thinking,
                json.dumps(tool_calls) if tool_calls is not None else None,
                tool_call_id,
                json.dumps(usage) if usage is not None else None,
                now(),
            ),
        )
        self.conn.commit()
        self.conn.execute(
            "UPDATE sessions SET updated_at = ? WHERE id = ?", (now(), session_id)
        )
        self.conn.commit()
        return cur.lastrowid

    def get_messages(self, session_id: str) -> list[dict]:
        rows = self.conn.execute(
            "SELECT id, role, content, thinking, tool_calls, tool_call_id, usage, created_at "
            "FROM messages WHERE session_id = ? ORDER BY id ASC",
            (session_id,),
        ).fetchall()
        out = []
        for r in rows:
            item = dict(r)
            item["tool_calls"] = (
                json.loads(item["tool_calls"]) if item["tool_calls"] else None
            )
            item["usage"] = json.loads(item["usage"]) if item["usage"] else None
            out.append(item)
        return out

    # subagent runs

    def save_subagent_run(self, subagent_id: str, task: str, status: str,
                          model: str, reasoning: str, report: dict) -> None:
        self.conn.execute(
            "INSERT INTO subagent_runs (subagent_id, task, status, model, reasoning, report, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?) "
            "ON CONFLICT(subagent_id) DO UPDATE SET status=excluded.status, model=excluded.model, "
            "reasoning=excluded.reasoning, report=excluded.report, updated_at=excluded.updated_at",
            (
                subagent_id, task, status, model, reasoning,
                json.dumps(report), now(), now(),
            ),
        )
        self.conn.commit()

    def list_subagent_runs(self) -> list[dict]:
        rows = self.conn.execute(
            "SELECT * FROM subagent_runs ORDER BY updated_at DESC"
        ).fetchall()
        out = []
        for r in rows:
            item = dict(r)
            item["report"] = json.loads(item["report"]) if item["report"] else None
            out.append(item)
        return out

    def recover_subagent_runs(self) -> int:
        """Mark any 'running'/'pending' subagent runs as interrupted after a restart."""
        cur = self.conn.execute(
            "UPDATE subagent_runs SET status='interrupted', updated_at=? "
            "WHERE status IN ('running', 'pending')",
            (now(),),
        )
        self.conn.commit()
        return cur.rowcount

    def close(self) -> None:
        self.conn.close()
