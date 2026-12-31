"""SQLite session store and user settings for Cal AI Harness."""

from __future__ import annotations

import json
import os
import functools
import sqlite3
import threading
import time
import uuid
from pathlib import Path
from typing import Any

APP_NAME = "cal-ai-harness"
KEYRING_SERVICE = "cal-ai-harness"
KEYRING_KEY = "api_key"


def _synchronized(method):
    """Serialize a Store method on the shared connection lock."""
    @functools.wraps(method)
    def wrapper(self, *args, **kwargs):
        with self._lock:
            return method(self, *args, **kwargs)
    return wrapper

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
    "auto_invoke_skills": True,
    "onboarding_done": False,
    "execution_limits": {},
    "file_processing": {},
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
        self._lock = threading.RLock()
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
                workspace_id TEXT,
                conversation_mode TEXT NOT NULL DEFAULT 'general',
                model TEXT,
                mode TEXT,
                created_at REAL NOT NULL,
                updated_at REAL NOT NULL
            );
            CREATE TABLE IF NOT EXISTS workspaces (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                root_path TEXT NOT NULL UNIQUE,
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
            CREATE TABLE IF NOT EXISTS agent_runs (
                run_id TEXT PRIMARY KEY,
                session_id TEXT,
                request TEXT,
                status TEXT NOT NULL,
                messages TEXT,
                iteration_count INTEGER NOT NULL DEFAULT 0,
                tool_executions INTEGER NOT NULL DEFAULT 0,
                pending_tool_calls TEXT,
                completed_tool_calls TEXT,
                last_progress_at REAL,
                started_at REAL,
                finished_at REAL,
                final_response TEXT,
                error TEXT,
                model TEXT,
                provider TEXT,
                meta TEXT,
                created_at REAL NOT NULL,
                updated_at REAL NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_agent_runs_status ON agent_runs(status, updated_at);
            CREATE INDEX IF NOT EXISTS idx_agent_runs_session ON agent_runs(session_id, updated_at);
            CREATE TABLE IF NOT EXISTS uploaded_files (
                file_id TEXT PRIMARY KEY,
                sha256 TEXT NOT NULL,
                original_name TEXT NOT NULL,
                mime_type TEXT,
                size INTEGER NOT NULL DEFAULT 0,
                original_path TEXT,
                extracted_md_path TEXT,
                extracted_txt_path TEXT,
                status TEXT NOT NULL DEFAULT 'uploading',
                engine TEXT,
                engine_version TEXT,
                token_estimate INTEGER NOT NULL DEFAULT 0,
                page_count INTEGER,
                error TEXT,
                meta TEXT,
                created_at REAL NOT NULL,
                updated_at REAL NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_uploaded_files_sha ON uploaded_files(sha256);
            CREATE TABLE IF NOT EXISTS file_chunks (
                chunk_id TEXT PRIMARY KEY,
                file_id TEXT NOT NULL,
                chunk_index INTEGER NOT NULL,
                page_start INTEGER,
                page_end INTEGER,
                heading TEXT,
                content TEXT NOT NULL,
                token_estimate INTEGER NOT NULL DEFAULT 0,
                created_at REAL NOT NULL,
                FOREIGN KEY (file_id) REFERENCES uploaded_files(file_id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_file_chunks_file ON file_chunks(file_id, chunk_index);
            CREATE TABLE IF NOT EXISTS session_files (
                session_id TEXT NOT NULL,
                file_id TEXT NOT NULL,
                attached_at REAL NOT NULL,
                PRIMARY KEY (session_id, file_id),
                FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE,
                FOREIGN KEY (file_id) REFERENCES uploaded_files(file_id) ON DELETE CASCADE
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
        session_cols = {r["name"] for r in self.conn.execute("PRAGMA table_info(sessions)")}
        if "workspace_id" not in session_cols:
            self.conn.execute("ALTER TABLE sessions ADD COLUMN workspace_id TEXT")
        if "conversation_mode" not in session_cols:
            self.conn.execute(
                "ALTER TABLE sessions ADD COLUMN conversation_mode TEXT NOT NULL DEFAULT 'general'"
            )
        self.conn.commit()
        self._migrate_workspaces()

    def _migrate_workspaces(self) -> None:
        """Create workspace records for legacy sessions and preserve associations."""
        rows = self.conn.execute(
            "SELECT id, project_folder, workspace_id, conversation_mode FROM sessions"
        ).fetchall()
        for row in rows:
            if row["workspace_id"]:
                if row["conversation_mode"] != "project":
                    self.conn.execute(
                        "UPDATE sessions SET conversation_mode = 'project' WHERE id = ?",
                        (row["id"],),
                    )
                continue
            folder = (row["project_folder"] or "").strip()
            if not folder:
                if row["conversation_mode"] != "general":
                    self.conn.execute(
                        "UPDATE sessions SET conversation_mode = 'general' WHERE id = ?",
                        (row["id"],),
                    )
                continue
            workspace = self._ensure_workspace_for_path(folder)
            if workspace is not None:
                self.conn.execute(
                    "UPDATE sessions SET workspace_id = ?, conversation_mode = 'project', "
                    "project_folder = ? WHERE id = ?",
                    (workspace["id"], workspace["root_path"], row["id"]),
                )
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

    # workspaces

    def _normalize_workspace_path(self, path: str) -> str:
        raw = str(path or "").strip()
        if not raw:
            return ""
        expanded = os.path.expanduser(raw)
        return os.path.realpath(expanded)

    def _ensure_workspace_for_path(self, path: str) -> dict | None:
        root = self._normalize_workspace_path(path)
        if not root:
            return None
        row = self.conn.execute(
            "SELECT * FROM workspaces WHERE root_path = ?", (root,)
        ).fetchone()
        if row:
            return dict(row)
        # Preserve legacy associations even if the directory is now missing.
        workspace_id = uuid.uuid4().hex
        name = os.path.basename(root.rstrip(os.sep)) or root
        t = now()
        self.conn.execute(
            "INSERT INTO workspaces (id, name, root_path, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, ?)",
            (workspace_id, name, root, t, t),
        )
        self.conn.commit()
        return self.get_workspace(workspace_id)

    def list_workspaces(self) -> list[dict]:
        rows = self.conn.execute(
            "SELECT w.id, w.name, w.root_path, w.created_at, w.updated_at, "
            "(SELECT COUNT(*) FROM sessions s WHERE s.workspace_id = w.id) AS conversation_count "
            "FROM workspaces w ORDER BY w.updated_at DESC"
        ).fetchall()
        result = []
        for row in rows:
            item = dict(row)
            item["exists"] = os.path.isdir(item["root_path"])
            result.append(item)
        return result

    def get_workspace(self, workspace_id: str | None) -> dict | None:
        if not workspace_id:
            return None
        row = self.conn.execute(
            "SELECT id, name, root_path, created_at, updated_at FROM workspaces WHERE id = ?",
            (workspace_id,),
        ).fetchone()
        if not row:
            return None
        item = dict(row)
        item["exists"] = os.path.isdir(item["root_path"])
        return item

    def get_workspace_by_root(self, path: str) -> dict | None:
        root = self._normalize_workspace_path(path)
        if not root:
            return None
        row = self.conn.execute(
            "SELECT id FROM workspaces WHERE root_path = ?", (root,)
        ).fetchone()
        return self.get_workspace(row["id"]) if row else None

    def create_workspace(self, name: str | None, root_path: str, create_dir: bool = False) -> dict:
        root = self._normalize_workspace_path(root_path)
        if not root:
            raise ValueError("Workspace path is required.")
        if not os.path.isdir(root):
            if create_dir:
                os.makedirs(root, exist_ok=True)
            else:
                raise ValueError(f"Workspace directory does not exist: {root}")
        existing = self.conn.execute(
            "SELECT id FROM workspaces WHERE root_path = ?", (root,)
        ).fetchone()
        display = str(name or "").strip() or (os.path.basename(root.rstrip(os.sep)) or root)
        t = now()
        if existing:
            self.conn.execute(
                "UPDATE workspaces SET name = ?, updated_at = ? WHERE id = ?",
                (display, t, existing["id"]),
            )
            self.conn.commit()
            return self.get_workspace(existing["id"])
        workspace_id = uuid.uuid4().hex
        self.conn.execute(
            "INSERT INTO workspaces (id, name, root_path, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, ?)",
            (workspace_id, display, root, t, t),
        )
        self.conn.commit()
        return self.get_workspace(workspace_id)

    def delete_workspace(self, workspace_id: str) -> bool:
        workspace = self.get_workspace(workspace_id)
        if workspace is None:
            return False
        # Keep conversations; they become general conversations.
        self.conn.execute(
            "UPDATE sessions SET workspace_id = NULL, project_folder = NULL, "
            "conversation_mode = 'general' WHERE workspace_id = ?",
            (workspace_id,),
        )
        self.conn.execute("DELETE FROM workspaces WHERE id = ?", (workspace_id,))
        self.conn.commit()
        return True

    # sessions

    _SESSION_SELECT = (
        "SELECT s.id, s.name, s.project_folder, s.workspace_id, s.conversation_mode, "
        "s.model, s.mode, s.created_at, s.updated_at, "
        "w.name AS workspace_name, w.root_path AS workspace_root "
        "FROM sessions s LEFT JOIN workspaces w ON w.id = s.workspace_id "
    )

    def list_sessions(self) -> list[dict]:
        rows = self.conn.execute(
            self._SESSION_SELECT + "ORDER BY s.updated_at DESC"
        ).fetchall()
        return [dict(r) for r in rows]

    def create_session(
        self,
        name: str,
        project_folder: str | None,
        model: str,
        mode: str,
        workspace_id: str | None = None,
        conversation_mode: str | None = None,
    ) -> str:
        workspace = self.get_workspace(workspace_id) if workspace_id else None
        if workspace_id and workspace is None:
            raise ValueError("Unknown workspace.")
        if workspace is None and (project_folder or "").strip():
            workspace = self._ensure_workspace_for_path(project_folder)
        if workspace is not None:
            conversation = "project"
            folder = workspace["root_path"]
            wid = workspace["id"]
        elif conversation_mode == "project":
            conversation = "general"
            folder = None
            wid = None
        else:
            conversation = "general"
            folder = None
            wid = None
        sid = uuid.uuid4().hex
        t = now()
        self.conn.execute(
            "INSERT INTO sessions (id, name, project_folder, workspace_id, conversation_mode, "
            "model, mode, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (sid, name, folder, wid, conversation, model, mode, t, t),
        )
        self.conn.commit()
        return sid

    def set_session_workspace(self, sid: str, workspace_id: str | None) -> dict | None:
        session = self.get_session(sid)
        if session is None:
            return None
        if workspace_id:
            workspace = self.get_workspace(workspace_id)
            if workspace is None:
                raise ValueError("Unknown workspace.")
            self.conn.execute(
                "UPDATE sessions SET workspace_id = ?, project_folder = ?, "
                "conversation_mode = 'project', updated_at = ? WHERE id = ?",
                (workspace["id"], workspace["root_path"], now(), sid),
            )
        else:
            self.conn.execute(
                "UPDATE sessions SET workspace_id = NULL, project_folder = NULL, "
                "conversation_mode = 'general', updated_at = ? WHERE id = ?",
                (now(), sid),
            )
        self.conn.commit()
        return self.get_session(sid)

    def get_session(self, sid: str) -> dict | None:
        row = self.conn.execute(
            self._SESSION_SELECT + "WHERE s.id = ?", (sid,)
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

    # uploaded files and extracted representations

    UPLOADED_FILE_FIELDS = (
        "original_name", "mime_type", "size", "original_path", "extracted_md_path",
        "extracted_txt_path", "status", "engine", "engine_version", "token_estimate",
        "page_count", "error", "meta",
    )

    @_synchronized
    def create_uploaded_file(self, file_id: str, sha256: str, original_name: str,
                             mime_type: str = "", size: int = 0, **fields) -> dict:
        t = now()
        values = {
            "file_id": file_id,
            "sha256": sha256,
            "original_name": original_name,
            "mime_type": mime_type,
            "size": int(size or 0),
            "status": fields.pop("status", "uploading"),
            "created_at": t,
            "updated_at": t,
        }
        for key in self.UPLOADED_FILE_FIELDS:
            if key in fields:
                value = fields[key]
                if key == "meta" and not isinstance(value, str):
                    value = json.dumps(value, ensure_ascii=False)
                values[key] = value
        columns = list(values.keys())
        placeholders = ", ".join("?" for _ in columns)
        self.conn.execute(
            f"INSERT INTO uploaded_files ({', '.join(columns)}) VALUES ({placeholders})",
            tuple(values[column] for column in columns),
        )
        self.conn.commit()
        return self.get_uploaded_file(file_id)

    @_synchronized
    def update_uploaded_file(self, file_id: str, **fields) -> dict | None:
        updates = {}
        for key, value in fields.items():
            if key not in self.UPLOADED_FILE_FIELDS:
                continue
            if key == "meta" and not isinstance(value, str):
                value = json.dumps(value, ensure_ascii=False)
            updates[key] = value
        if updates:
            updates["updated_at"] = now()
            assignments = ", ".join(f"{key} = ?" for key in updates)
            self.conn.execute(
                f"UPDATE uploaded_files SET {assignments} WHERE file_id = ?",
                (*updates.values(), file_id),
            )
            self.conn.commit()
        return self.get_uploaded_file(file_id)

    @_synchronized
    def get_uploaded_file(self, file_id: str) -> dict | None:
        row = self.conn.execute(
            "SELECT * FROM uploaded_files WHERE file_id = ?", (file_id,)
        ).fetchone()
        if not row:
            return None
        record = dict(row)
        try:
            record["meta"] = json.loads(record.get("meta") or "{}")
        except (ValueError, TypeError):
            record["meta"] = {}
        return record

    @_synchronized
    def find_uploaded_file_by_sha(self, sha256: str) -> dict | None:
        row = self.conn.execute(
            "SELECT file_id FROM uploaded_files WHERE sha256 = ? AND status = 'ready' "
            "ORDER BY created_at LIMIT 1", (sha256,)
        ).fetchone()
        return self.get_uploaded_file(row["file_id"]) if row else None

    @_synchronized
    def list_uploaded_files(self, limit: int = 200) -> list[dict]:
        rows = self.conn.execute(
            "SELECT * FROM uploaded_files ORDER BY created_at DESC LIMIT ?", (int(limit),)
        ).fetchall()
        results = []
        for row in rows:
            record = dict(row)
            try:
                record["meta"] = json.loads(record.get("meta") or "{}")
            except (ValueError, TypeError):
                record["meta"] = {}
            results.append(record)
        return results

    @_synchronized
    def list_recoverable_files(self) -> list[dict]:
        rows = self.conn.execute(
            "SELECT file_id FROM uploaded_files WHERE status IN ('uploading','processing','extracting','ocr')"
        ).fetchall()
        return [self.get_uploaded_file(row["file_id"]) for row in rows]

    @_synchronized
    def attach_file_to_session(self, session_id: str, file_id: str) -> bool:
        if not session_id or not file_id or not self.get_uploaded_file(file_id):
            return False
        try:
            self.conn.execute(
                "INSERT OR IGNORE INTO session_files (session_id, file_id, attached_at) VALUES (?, ?, ?)",
                (session_id, file_id, now()),
            )
            self.conn.commit()
            return True
        except sqlite3.Error:
            return False

    @_synchronized
    def session_has_file(self, session_id: str, file_id: str) -> bool:
        row = self.conn.execute(
            "SELECT 1 FROM session_files WHERE session_id = ? AND file_id = ?",
            (session_id, file_id),
        ).fetchone()
        return row is not None

    @_synchronized
    def list_session_files(self, session_id: str) -> list[dict]:
        rows = self.conn.execute(
            "SELECT file_id FROM session_files WHERE session_id = ? ORDER BY attached_at",
            (session_id,),
        ).fetchall()
        return [record for row in rows if (record := self.get_uploaded_file(row["file_id"]))]

    @_synchronized
    def replace_file_chunks(self, file_id: str, chunks: list[dict]) -> None:
        t = now()
        self.conn.execute("DELETE FROM file_chunks WHERE file_id = ?", (file_id,))
        for index, chunk in enumerate(chunks):
            self.conn.execute(
                "INSERT INTO file_chunks (chunk_id, file_id, chunk_index, page_start, page_end, "
                "heading, content, token_estimate, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    uuid.uuid4().hex, file_id, int(chunk.get("chunk_index", index)),
                    chunk.get("page_start"), chunk.get("page_end"),
                    chunk.get("heading") or "", chunk.get("content") or "",
                    int(chunk.get("token_estimate") or 0), t,
                ),
            )
        self.conn.commit()

    @_synchronized
    def list_file_chunks(self, file_id: str) -> list[dict]:
        rows = self.conn.execute(
            "SELECT chunk_id, file_id, chunk_index, page_start, page_end, heading, content, "
            "token_estimate, created_at FROM file_chunks WHERE file_id = ? ORDER BY chunk_index",
            (file_id,),
        ).fetchall()
        return [dict(row) for row in rows]

    @_synchronized
    def get_file_chunk(self, file_id: str, chunk_index: int) -> dict | None:
        row = self.conn.execute(
            "SELECT chunk_id, file_id, chunk_index, page_start, page_end, heading, content, "
            "token_estimate, created_at FROM file_chunks WHERE file_id = ? AND chunk_index = ?",
            (file_id, int(chunk_index)),
        ).fetchone()
        return dict(row) if row else None

    @_synchronized
    def search_file_chunks(self, file_id: str, query: str, regex: bool = False,
                           case_sensitive: bool = False, limit: int = 20) -> list[dict]:
        import re
        if regex:
            flags = 0 if case_sensitive else re.IGNORECASE
            pattern = re.compile(query, flags)
        else:
            needle = query if case_sensitive else query.casefold()
        matches = []
        for chunk in self.list_file_chunks(file_id):
            content = chunk.get("content") or ""
            hit = None
            if regex:
                hit = pattern.search(content)
            else:
                haystack = content if case_sensitive else content.casefold()
                pos = haystack.find(needle)
                if pos >= 0:
                    hit = type("Match", (), {"start": lambda self, p=pos: p})()
            if hit is None:
                continue
            start = max(0, hit.start() - 120)
            end = min(len(content), hit.start() + len(query) + 180)
            snippet = ("…" if start > 0 else "") + content[start:end].replace("\n", " ") + ("…" if end < len(content) else "")
            matches.append({
                "chunk_index": chunk["chunk_index"],
                "page_start": chunk.get("page_start"),
                "page_end": chunk.get("page_end"),
                "heading": chunk.get("heading") or "",
                "snippet": snippet,
            })
            if len(matches) >= max(1, int(limit)):
                break
        return matches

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

    # agent execution runs

    RUN_FIELDS = {
        "session_id", "request", "status", "messages", "iteration_count",
        "tool_executions", "pending_tool_calls", "completed_tool_calls",
        "last_progress_at", "started_at", "finished_at", "final_response",
        "error", "model", "provider", "meta",
    }
    RUN_JSON_FIELDS = ("messages", "pending_tool_calls", "completed_tool_calls", "meta")

    def create_run(self, run_id: str, session_id: str | None, request: str,
                   model: str = "", provider: str = "", messages: list | None = None) -> None:
        t = now()
        self.conn.execute(
            "INSERT INTO agent_runs (run_id, session_id, request, status, messages, "
            "iteration_count, tool_executions, pending_tool_calls, completed_tool_calls, "
            "last_progress_at, started_at, finished_at, final_response, error, model, provider, meta, "
            "created_at, updated_at) "
            "VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?, ?, ?, ?)",
            (
                run_id, session_id, request, "queued",
                json.dumps(messages or []), json.dumps([]), json.dumps([]),
                t, t, model, provider, json.dumps({}), t, t,
            ),
        )
        self.conn.commit()

    def update_run(self, run_id: str, **fields: Any) -> None:
        updates = []
        values = []
        for key, value in fields.items():
            if key not in self.RUN_FIELDS:
                continue
            if key in self.RUN_JSON_FIELDS:
                value = json.dumps(value)
            updates.append(f"{key} = ?")
            values.append(value)
        if not updates:
            return
        updates.append("updated_at = ?")
        values.append(now())
        values.append(run_id)
        self.conn.execute(
            f"UPDATE agent_runs SET {', '.join(updates)} WHERE run_id = ?", values
        )
        self.conn.commit()

    def _decode_run(self, row: sqlite3.Row) -> dict:
        item = dict(row)
        for key in self.RUN_JSON_FIELDS:
            raw = item.get(key)
            if raw:
                try:
                    item[key] = json.loads(raw)
                except (TypeError, json.JSONDecodeError):
                    item[key] = [] if key != "meta" else {}
            else:
                item[key] = {} if key == "meta" else []
        return item

    def get_run(self, run_id: str) -> dict | None:
        row = self.conn.execute(
            "SELECT * FROM agent_runs WHERE run_id = ?", (run_id,)
        ).fetchone()
        return self._decode_run(row) if row else None

    def list_runs(self, limit: int = 50, session_id: str | None = None) -> list[dict]:
        if session_id:
            rows = self.conn.execute(
                "SELECT * FROM agent_runs WHERE session_id = ? ORDER BY updated_at DESC LIMIT ?",
                (session_id, limit),
            ).fetchall()
        else:
            rows = self.conn.execute(
                "SELECT * FROM agent_runs ORDER BY updated_at DESC LIMIT ?", (limit,)
            ).fetchall()
        return [self._decode_run(r) for r in rows]

    def recover_interrupted_runs(self) -> list[dict]:
        """Mark unfinished runs from a previous process as 'recovering'."""
        rows = self.conn.execute(
            "SELECT * FROM agent_runs WHERE status IN "
            "('queued', 'running', 'waiting_for_model', 'executing_tools')"
            " ORDER BY updated_at ASC"
        ).fetchall()
        if not rows:
            return []
        ids = [row["run_id"] for row in rows]
        t = now()
        for run_id in ids:
            self.conn.execute(
                "UPDATE agent_runs SET status = 'recovering', updated_at = ?, "
                "error = COALESCE(error, 'Interrupted by application restart.'), "
                "meta = ? WHERE run_id = ?",
                (
                    t,
                    json.dumps({"interrupted": True, "resumable": True}),
                    run_id,
                ),
            )
        self.conn.commit()
        out = []
        for run_id in ids:
            run = self.get_run(run_id)
            if run:
                out.append(run)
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
