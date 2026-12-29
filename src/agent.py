"""Agent loop: stream model responses, run tools, return results, repeat."""

from __future__ import annotations

import json
import threading
from typing import Callable

from api import ApiClient, ApiError
from tools import (
    Command,
    EditError,
    PathEscapeError,
    ToolError,
    apply_edit,
    apply_write,
    edit_file,
    is_credential_file,
    list_dir,
    read_file,
    search,
    write_file,
)

MAX_STEPS = 25

READ_ONLY_TOOLS = ["list_dir", "read_file", "search"]
WRITE_TOOLS = ["write_file", "edit_file", "run_command"]

TOOL_SPECS = [
    {
        "type": "function",
        "function": {
            "name": "list_dir",
            "description": "List entries of a directory inside the project folder.",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {
                        "type": "string",
                        "description": "Directory path relative to the project folder (default '.').",
                    }
                },
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "read_file",
            "description": "Read a file inside the project folder. Output is capped.",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {
                        "type": "string",
                        "description": "File path relative to the project folder.",
                    }
                },
                "required": ["path"],
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "search",
            "description": "Search file contents for a regex pattern inside the project folder.",
            "parameters": {
                "type": "object",
                "properties": {
                    "pattern": {
                        "type": "string",
                        "description": "Regular expression to search for.",
                    },
                    "path": {
                        "type": "string",
                        "description": "Directory or file to search (default '.').",
                    },
                },
                "required": ["pattern"],
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "write_file",
            "description": "Write (create or overwrite) a file inside the project folder. Requires approval.",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {"type": "string", "description": "File path relative to the project folder."},
                    "content": {"type": "string", "description": "File content."},
                },
                "required": ["path", "content"],
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "edit_file",
            "description": "Replace one exact, unique string in a file inside the project folder. Requires approval.",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {"type": "string", "description": "File path relative to the project folder."},
                    "old_str": {
                        "type": "string",
                        "description": "Exact string to replace. Must occur exactly once.",
                    },
                    "new_str": {
                        "type": "string",
                        "description": "Replacement string.",
                    },
                },
                "required": ["path", "old_str", "new_str"],
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "run_command",
            "description": "Run a shell command inside the project folder (120s timeout). Not sandboxed. Requires approval.",
            "parameters": {
                "type": "object",
                "properties": {
                    "command": {
                        "type": "string",
                        "description": "Exact shell command to run.",
                    }
                },
                "required": ["command"],
                "additionalProperties": False,
            },
        },
    },
]

TOOL_REGISTRY = {
    "list_dir": list_dir,
    "read_file": read_file,
    "search": search,
    "write_file": write_file,
    "edit_file": edit_file,
    "run_command": lambda project, command: Command(project, command).run(),
}

SYSTEM_PROMPT = """You are a coding agent working inside a project folder.

Available tools: list_dir, read_file, search, write_file, edit_file, run_command.
(list_dir, read_file, search are read-only; write_file, edit_file, run_command require user approval.)

Rules:
- All paths are relative to the project folder. Never access files outside it.
- edit_file replaces one exact, unique string; it fails if the string occurs zero or more than once.
- run_command runs a shell command in the project folder. It is not sandboxed - only run commands the user would want run.
- Prefer read-only tools to understand the project before writing.
- Be concise in tool output handling."""


class Agent:
    def __init__(
        self,
        api: ApiClient,
        project_folder: str,
        mode: str,
        model: str,
        store=None,
        session_id: str | None = None,
        emit: Callable[[dict], None] | None = None,
    ):
        self.api = api
        self.project_folder = project_folder
        self.mode = mode
        self.model = model
        self.store = store
        self.session_id = session_id
        self.emit = emit or (lambda event: None)
        self._stop = threading.Event()
        self._approve = threading.Event()
        self._approve_allowed = False
        self._current_command: Command | None = None
        self._lock = threading.Lock()
        self._pending_approval_call: dict | None = None
        self._stream_tool_calls: list[dict] = []

    def stop(self) -> None:
        self._stop.set()
        self._approve.set()
        with self._lock:
            if self._current_command:
                self._current_command.kill()

    def _available_tools(self) -> list[dict]:
        if self.mode == "Plan":
            return [spec for spec in TOOL_SPECS if spec["function"]["name"] in READ_ONLY_TOOLS]
        return list(TOOL_SPECS)

    def _emit(self, event: dict) -> None:
        try:
            self.emit(event)
        except Exception:
            pass

    def _log_message(
        self, role: str, content: str | None, tool_calls=None, tool_call_id: str | None = None, usage=None
    ) -> None:
        if self.store and self.session_id:
            self.store.append_message(
                self.session_id, role, content, tool_calls, tool_call_id, usage
            )

    # Approval -----------------------------------------------------------

    def approve(self, call_id: str, allowed: bool) -> None:
        self._approve_allowed = allowed
        self._approve.set()

    # Core loop ----------------------------------------------------------

    def run(self, user_text: str) -> None:
        self._stop.clear()
        self._pending_approval_call = None
        if user_text and user_text.strip():
            self._log_message("user", user_text)
            self._emit({"type": "user_message", "text": user_text})

        messages: list[dict] = []
        if self.store and self.session_id:
            messages = self._load_history_messages()
        if user_text and user_text.strip():
            messages.append({"role": "user", "content": user_text})

        steps = 0
        while not self._stop.is_set():
            steps += 1
            if steps > MAX_STEPS:
                self._emit({"type": "max_steps"})
                return

            tools = self._available_tools()
            self._stream_tool_calls = []
            try:
                content, usage = self.api.stream(
                    messages, tools, self.model, self._stream_event,
                    should_cancel=self._stop.is_set,
                )
            except ApiError as exc:
                self._emit({"type": "error", "message": exc.message})
                return
            except Exception as exc:
                self._emit({"type": "error", "message": str(exc)})
                return

            if usage:
                self._emit({"type": "usage", "usage": usage})

            tool_calls = self._stream_tool_calls
            self._log_message(
                "assistant", content or None,
                [{"id": c.get("id"), "name": c.get("name"), "arguments": c.get("arguments", "")} for c in tool_calls],
                usage=usage,
            )
            self._emit({"type": "assistant_message", "content": content or "", "tool_calls": tool_calls})

            if not tool_calls:
                return

            if self._stop.is_set():
                return

            pending = list(tool_calls)
            while pending:
                call = pending.pop(0)
                if self._stop.is_set():
                    self._emit(
                        {"type": "tool_result", "call_id": call.get("id"), "result": "Stopped by user."}
                    )
                    return
                result = self._run_tool(call)
                self._log_message("tool", result, tool_call_id=call.get("id"))
                self._emit(
                    {
                        "type": "tool_result",
                        "call_id": call.get("id"),
                        "name": call.get("name"),
                        "result": result,
                    }
                )
                messages.append({"role": "assistant", "content": content or None, "tool_calls": pending + [call]})
                messages.append({"role": "tool", "tool_call_id": call.get("id"), "content": result})
                content = ""

    def _stream_event(self, event: dict) -> None:
        kind = event.get("type")
        if kind == "content":
            self._emit(event)
        elif kind == "tool_call":
            self._stream_tool_calls.append(event["call"])
            self._emit({"type": "tool_call_line", "call": event["call"], "state": "?"})
        elif kind == "rate_limited":
            self._emit(event)

    def _run_tool(self, call: dict) -> str:
        name = call.get("name")
        arguments = call.get("arguments") or ""
        try:
            args = json.loads(arguments or "{}")
        except json.JSONDecodeError:
            args = {}

        diff_info = None
        if name in WRITE_TOOLS and self.mode != "Act":
            return f"Denied: {name} is not available in Plan mode."

        needs_approval = name in WRITE_TOOLS
        credential_path = None
        if name == "read_file":
            credential_path = args.get("path")
            if credential_path and is_credential_file(credential_path):
                needs_approval = True

        if needs_approval:
            if name == "edit_file":
                try:
                    diff_info = edit_file(
                        self.project_folder, args["path"], args["old_str"], args["new_str"]
                    )
                except ToolError as exc:
                    return f"Error: {exc}"
            elif name == "write_file":
                diff_info = write_file(self.project_folder, args["path"], args["content"])

            self._pending_approval_call = call
            self._emit(
                {
                    "type": "approval_required",
                    "call": {
                        "id": call.get("id"),
                        "name": name,
                        "arguments": args,
                        "credential_path": credential_path,
                        "diff": diff_info.get("diff") if diff_info else None,
                        "rel_path": diff_info.get("rel_path") if diff_info else None,
                        "is_new": bool(diff_info and diff_info.get("is_new")),
                    },
                }
            )
            self._approve.clear()
            self._approve_allowed = False
            self._approve.wait()
            if self._stop.is_set():
                return "Stopped by user."
            if not self._approve_allowed:
                return "Denied by user."
            self._pending_approval_call = None
            if name == "edit_file":
                apply_edit(self.project_folder, args["path"], args["old_str"], args["new_str"])
                return self._format_diff(diff_info)
            if name == "write_file":
                apply_write(self.project_folder, args["path"], args["content"])
                return self._format_diff(diff_info)

        try:
            return self._execute(name, args)
        except ToolError as exc:
            return f"Error: {exc}"
        except Exception as exc:
            return f"Error: {type(exc).__name__}: {exc}"

    def _execute(self, name: str, args: dict) -> str:
        tool = TOOL_REGISTRY.get(name)
        if tool is None:
            available = ", ".join(spec["function"]["name"] for spec in TOOL_SPECS)
            return f"Error: Unknown tool '{name}'. Available tools: {available}."
        if name == "run_command":
            cmd = Command(self.project_folder, args.get("command", ""))
            with self._lock:
                self._current_command = cmd
            try:
                out = cmd.run()
            finally:
                with self._lock:
                    self._current_command = None
            return (
                f"$ {out['command']}  (folder: {out['folder']})\n"
                f"exit {out['returncode']}\n{out['output']}"
            )
        if name == "list_dir":
            return str(list_dir(self.project_folder, args.get("path", "")))
        if name == "read_file":
            data = read_file(self.project_folder, args["path"])
            return data["text"]
        if name == "search":
            return str(search(self.project_folder, args["pattern"], args.get("path", "")))
        if name == "edit_file":
            info = edit_file(
                self.project_folder, args["path"], args["old_str"], args["new_str"]
            )
            apply_edit(self.project_folder, args["path"], args["old_str"], args["new_str"])
            return self._format_diff(info)
        if name == "write_file":
            info = write_file(self.project_folder, args["path"], args["content"])
            apply_write(self.project_folder, args["path"], args["content"])
            return self._format_diff(info)
        return str(tool(self.project_folder, **args))

    def _format_diff(self, info: dict) -> str:
        lines = [f"{'new file' if info.get('is_new') else 'edit'}: {info['rel_path']}"]
        if info.get("diff"):
            lines.append(info["diff"])
        return "\n".join(lines)

    # History / context --------------------------------------------------

    def _load_history_messages(self) -> list[dict]:
        rows = self.store.get_messages(self.session_id) if self.store else []
        messages: list[dict] = []
        for row in rows:
            role = row["role"]
            content = row["content"] or ""
            tool_calls = row["tool_calls"]
            if role == "assistant" and tool_calls:
                calls = tool_calls if isinstance(tool_calls, list) else json.loads(tool_calls or "[]")
                messages.append(
                    {
                        "role": "assistant",
                        "content": content or None,
                        "tool_calls": [_assistant_tool_call_dict(tc) for tc in calls],
                    }
                )
            elif role == "tool":
                messages.append(
                    {"role": "tool", "tool_call_id": row["tool_call_id"] or "", "content": content}
                )
            else:
                messages.append({"role": role, "content": content})
        messages.insert(0, {"role": "system", "content": SYSTEM_PROMPT})
        return self._compress(messages)

    def _compress(self, messages: list[dict]) -> list[dict]:
        """Drop old tool output first when context gets large."""
        limit = 60_000
        total = sum(len(m.get("content") or "") for m in messages)
        if total <= limit:
            return messages
        kept: list[dict] = []
        dropped = 0
        for m in reversed(messages):
            content = m.get("content") or ""
            if m["role"] == "tool" and total > limit:
                total -= len(content)
                dropped += 1
                continue
            kept.append(m)
        kept.reverse()
        if dropped:
            note = {
                "role": "system",
                "content": f"[system] {dropped} earlier tool output entries were dropped to keep context manageable.",
            }
            kept.insert(1, note)
            self._emit(
                {
                    "type": "context_dropped",
                    "message": note["content"],
                }
            )
        return kept


def _assistant_tool_call_dict(call: dict) -> dict:
    return {
        "id": call.get("id"),
        "type": "function",
        "function": {"name": call.get("name"), "arguments": call.get("arguments", "")},
    }
