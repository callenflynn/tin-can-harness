"""Project filesystem and shell tools with path safety and approval rules."""

from __future__ import annotations

import difflib
import fnmatch
import os
import re
import subprocess
from pathlib import Path
from typing import Any

READ_CAP = 100_000
OUTPUT_CAP = 64_000
COMMAND_TIMEOUT = 120

# Files whose contents are credentials and always require approval before reading.
CREDENTIAL_EXACT = {".env"}
CREDENTIAL_GLOBS = (
    "*.env",
    "*.env.*",
    "id_*",
    "*.pem",
    "*.key",
    "*secret*",
    "*credential*",
)


class ToolError(Exception):
    pass


class PathEscapeError(ToolError):
    pass


class EditError(ToolError):
    pass


class CommandTimeoutError(ToolError):
    pass


def is_credential_file(name: str) -> bool:
    if name in CREDENTIAL_EXACT:
        return True
    for glob in CREDENTIAL_GLOBS:
        if fnmatch.fnmatch(name, glob):
            return True
    return False


def resolve_path(project_folder: str, rel_path: str) -> str:
    """Resolve rel_path inside project_folder, rejecting escapes and symlink escapes."""
    base = os.path.realpath(project_folder)
    if not os.path.isdir(base):
        raise ToolError(f"Project folder does not exist: {project_folder}")
    target = os.path.realpath(os.path.join(base, rel_path))
    if target != base and not target.startswith(base + os.sep):
        raise PathEscapeError(rel_path)
    return target


def list_dir(project_folder: str, rel_path: str = "") -> list[dict]:
    target = resolve_path(project_folder, rel_path)
    if not os.path.isdir(target):
        raise ToolError(f"Not a directory: {rel_path or '.'}")
    entries: list[dict] = []
    with os.scandir(target) as it:
        for entry in sorted(it, key=lambda e: (not e.is_dir(), e.name.lower())):
            try:
                st = entry.stat(follow_symlinks=False)
            except OSError:
                continue
            entries.append(
                {
                    "name": entry.name,
                    "dir": entry.is_dir(follow_symlinks=False),
                    "symlink": entry.is_symlink(),
                    "size": st.st_size if entry.is_file(follow_symlinks=False) else None,
                }
            )
    return entries


def read_file(project_folder: str, rel_path: str) -> dict:
    target = resolve_path(project_folder, rel_path)
    if not os.path.isfile(target):
        raise ToolError(f"Not a file: {rel_path}")
    if os.path.islink(target) and not os.path.realpath(target).startswith(
        os.path.realpath(project_folder) + os.sep
    ) and os.path.realpath(target) != os.path.realpath(project_folder):
        raise PathEscapeError(rel_path)
    try:
        with open(target, "rb") as f:
            raw = f.read(READ_CAP + 1)
    except OSError as exc:
        raise ToolError(f"Cannot read {rel_path}: {exc}")
    truncated = len(raw) > READ_CAP
    raw = raw[:READ_CAP]
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        text = raw.decode("utf-8", errors="replace")
        truncated = True
    if truncated:
        text += "\n[output truncated]"
    return {"text": text, "credential": is_credential_file(os.path.basename(target))}


def search(project_folder: str, pattern: str, rel_path: str = "") -> list[dict]:
    target = resolve_path(project_folder, rel_path)
    if os.path.isfile(target):
        files = [target]
    elif os.path.isdir(target):
        files = []
        for root, dirs, names in os.walk(target, followlinks=False):
            dirs[:] = [d for d in dirs if not d.startswith(".")]
            for name in sorted(names):
                if name.startswith("."):
                    continue
                files.append(os.path.join(root, name))
    else:
        raise ToolError(f"Not found: {rel_path or '.'}")
    try:
        regex = re.compile(pattern)
    except re.error as exc:
        raise ToolError(f"Invalid search pattern: {exc}")
    matches: list[dict] = []
    for path in files:
        try:
            with open(path, "rb") as f:
                raw = f.read(READ_CAP + 1)
        except OSError:
            continue
        try:
            text = raw.decode("utf-8")
        except UnicodeDecodeError:
            continue
        for lineno, line in enumerate(text.splitlines(), start=1):
            if regex.search(line):
                matches.append(
                    {
                        "file": os.path.relpath(path, os.path.realpath(project_folder)),
                        "line": lineno,
                        "text": line[:200],
                    }
                )
                if len(matches) >= 100:
                    return matches
    return matches


def _diff_lines(old_text: str, new_text: str) -> str:
    old_lines = old_text.splitlines(keepends=True)
    new_lines = new_text.splitlines(keepends=True)
    diff = difflib.unified_diff(old_lines, new_lines, lineterm="")
    return "".join(diff)


def write_file(project_folder: str, rel_path: str, content: str) -> dict:
    target = resolve_path(project_folder, rel_path)
    base = os.path.realpath(project_folder)
    old_text = ""
    if os.path.exists(target):
        with open(target, "r", encoding="utf-8", errors="replace") as f:
            old_text = f.read()
    diff = _diff_lines(old_text, content)
    return {
        "rel_path": rel_path,
        "target": target,
        "inside_project": target == base or target.startswith(base + os.sep),
        "old_text": old_text,
        "new_text": content,
        "diff": diff,
        "is_new": not os.path.exists(target),
    }


def edit_file(project_folder: str, rel_path: str, old_str: str, new_str: str) -> dict:
    target = resolve_path(project_folder, rel_path)
    base = os.path.realpath(project_folder)
    if not os.path.isfile(target):
        raise ToolError(f"Not a file: {rel_path}")
    with open(target, "r", encoding="utf-8", errors="replace") as f:
        text = f.read()
    count = text.count(old_str)
    if count == 0:
        raise EditError(f"No match found for: {old_str!r}")
    if count > 1:
        raise EditError(f"Found {count} matches for: {old_str!r}; edit is ambiguous")
    new_text = text.replace(old_str, new_str, 1)
    diff = _diff_lines(text, new_text)
    return {
        "rel_path": rel_path,
        "target": target,
        "inside_project": target == base or target.startswith(base + os.sep),
        "old_text": text,
        "new_text": new_text,
        "diff": diff,
        "is_new": False,
    }


def apply_write(project_folder: str, rel_path: str, content: str) -> str:
    target = resolve_path(project_folder, rel_path)
    with open(target, "w", encoding="utf-8") as f:
        f.write(content)
    return target


def apply_edit(project_folder: str, rel_path: str, old_str: str, new_str: str) -> str:
    target = resolve_path(project_folder, rel_path)
    with open(target, "r", encoding="utf-8", errors="replace") as f:
        text = f.read()
    count = text.count(old_str)
    if count != 1:
        raise EditError(f"Expected 1 match, found {count}")
    with open(target, "w", encoding="utf-8") as f:
        f.write(text.replace(old_str, new_str, 1))
    return target


class Command:
    def __init__(self, project_folder: str, command: str):
        self.project_folder = os.path.realpath(project_folder)
        self.command = command
        self.proc: subprocess.Popen[str] | None = None
        self.output = ""
        self.returncode: int | None = None

    def run(self, timeout: float = COMMAND_TIMEOUT) -> dict:
        try:
            self.proc = subprocess.Popen(
                self.command,
                shell=True,
                cwd=self.project_folder,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                bufsize=1,
            )
        except OSError as exc:
            raise ToolError(f"Cannot run command: {exc}")
        assert self.proc.stdout is not None
        chunks: list[str] = []
        try:
            for line in self.proc.stdout:
                chunks.append(line)
                if sum(len(c) for c in chunks) > OUTPUT_CAP:
                    chunks.append("[output truncated]\n")
                    break
            self.returncode = self.proc.wait(timeout=max(0, timeout - 0.1))
        except subprocess.TimeoutExpired:
            self.kill()
            self.returncode = self.proc.poll()
            raise CommandTimeoutError(
                f"Command timed out after {timeout:.0f}s and was killed."
            )
        self.output = "".join(chunks)
        if len(self.output) > OUTPUT_CAP:
            self.output = self.output[:OUTPUT_CAP] + "\n[output truncated]"
        return {
            "command": self.command,
            "folder": os.path.relpath(self.project_folder),
            "output": self.output,
            "returncode": self.returncode,
        }

    def kill(self) -> None:
        if self.proc and self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                self.proc.kill()
