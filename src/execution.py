"""Persistent agent execution helpers.

This module holds the small pieces that let an agent run survive multiple
model generations, tool rounds, temporary provider failures, and restarts:

- execution status values
- configurable execution limits
- temporary vs permanent error classification
- exponential backoff with jitter
- response classification and completion checks
- duplicate / stall detection helpers
"""

from __future__ import annotations

import hashlib
import json
import random
import re
import time

QUEUED = "queued"
RUNNING = "running"
WAITING_FOR_MODEL = "waiting_for_model"
EXECUTING_TOOLS = "executing_tools"
RECOVERING = "recovering"
COMPLETED = "completed"
FAILED = "failed"
CANCELLED = "cancelled"

ACTIVE_STATUSES = (QUEUED, RUNNING, WAITING_FOR_MODEL, EXECUTING_TOOLS, RECOVERING)
TERMINAL_STATUSES = (COMPLETED, FAILED, CANCELLED)

DEFAULT_LIMITS = {
    "max_iterations": 25,
    "max_tool_executions": 200,
    "max_consecutive_failures": 5,
    "max_recoveries": 4,
    "max_duration": 1800.0,
    "max_continuations": 4,
    "max_stall_rounds": 4,
    "persistent_max_iterations": 200,
}


class ExecutionLimits:
    """Resolved, validated execution limits for one run."""

    def __init__(self, overrides: dict | None = None, persistent: bool = False):
        merged = dict(DEFAULT_LIMITS)
        for key, value in (overrides or {}).items():
            if key not in DEFAULT_LIMITS or value is None:
                continue
            try:
                merged[key] = type(DEFAULT_LIMITS[key])(value)
            except (TypeError, ValueError):
                continue
        if persistent:
            merged["max_iterations"] = max(
                int(merged["max_iterations"]), int(merged["persistent_max_iterations"])
            )
        self.max_iterations = max(1, int(merged["max_iterations"]))
        self.max_tool_executions = max(1, int(merged["max_tool_executions"]))
        self.max_consecutive_failures = max(1, int(merged["max_consecutive_failures"]))
        self.max_recoveries = max(0, int(merged["max_recoveries"]))
        self.max_duration = max(1.0, float(merged["max_duration"]))
        self.max_continuations = max(0, int(merged["max_continuations"]))
        self.max_stall_rounds = max(1, int(merged["max_stall_rounds"]))

    def to_dict(self) -> dict:
        return {
            "max_iterations": self.max_iterations,
            "max_tool_executions": self.max_tool_executions,
            "max_consecutive_failures": self.max_consecutive_failures,
            "max_recoveries": self.max_recoveries,
            "max_duration": self.max_duration,
            "max_continuations": self.max_continuations,
            "max_stall_rounds": self.max_stall_rounds,
        }


# ---------- error handling ----------

TEMPORARY_HTTP_STATUSES = {408, 409, 425, 429, 500, 502, 503, 504}
PERMANENT_HTTP_STATUSES = {400, 401, 403, 404, 405, 413, 422}

_TEMPORARY_MESSAGE_MARKERS = (
    "unable to reach",
    "timeout",
    "timed out",
    "connection",
    "temporarily",
    "rate limit",
    "server error",
    "invalid json response",
    "unexpected response",
    "overloaded",
    "bad gateway",
    "gateway timeout",
    "no response",
)


def is_temporary_error(exc: Exception, status: int | None = None) -> bool:
    """Classify a provider error as temporary (worth retrying) or permanent."""
    code = status if status is not None else getattr(exc, "status", None)
    message = str(getattr(exc, "message", "") or exc or "")
    low = message.lower()
    if "cancelled" in low or "canceled" in low:
        return False
    if code in PERMANENT_HTTP_STATUSES:
        return False
    if code in TEMPORARY_HTTP_STATUSES:
        return True
    if code is None:
        return any(marker in low for marker in _TEMPORARY_MESSAGE_MARKERS)
    # Other 5xx and unexpected codes are treated as temporary.
    return 500 <= int(code) < 600


def backoff_delay(attempt: int, base: float = 0.5, cap: float = 8.0) -> float:
    """Exponential backoff with jitter, in seconds."""
    attempt = max(0, int(attempt))
    raw = min(cap, base * (2 ** attempt))
    return max(0.0, raw * (0.5 + random.random() * 0.5))


def sleep_with_cancel(seconds: float, should_cancel) -> bool:
    """Sleep in small chunks. Returns True when cancelled."""
    deadline = time.time() + max(0.0, float(seconds))
    while True:
        if should_cancel and should_cancel():
            return True
        remaining = deadline - time.time()
        if remaining <= 0:
            return False
        time.sleep(min(0.1, remaining))


# ---------- response classification ----------

_ACTION_VERB_RE = re.compile(
    r"\b(add|fix|implement|create|update|remove|delete|refactor|build|write|"
    r"change|rename|migrate|improve|edit|make|setup|set\s+up|configure|install|"
    r"upgrade|convert|replace|move|test|solve|debug|patch|integrate|generate)\b",
    re.IGNORECASE,
)
_QUESTION_START_RE = re.compile(
    r"^\s*(what|how|why|where|when|who|which|is|are|does|do|did|can|could|should|would|explain|describe|list|show|find|summarize|tell)\b",
    re.IGNORECASE,
)
_BLOCKER_RE = re.compile(
    r"\b(blocked|cannot continue|can't continue|unable to continue|need your approval|"
    r"please clarify|could you clarify|could you confirm|please confirm|waiting for you|"
    r"need more information|not sure what you want|which option)\b",
    re.IGNORECASE,
)
_PROGRESS_PREFIX_RE = re.compile(
    r"^\s*(i[' ]?ll|i will|let me|now i|next[, ]|first[, ]|i'm going to|i am going to|"
    r"i have (looked|read|checked|inspected|explored|searched|analyzed))",
    re.IGNORECASE,
)
_DONE_WORD_RE = re.compile(
    r"\b(done|completed|finished|fixed|implemented|updated|created|added|removed|"
    r"changed|now works|all set|successfully)\b",
    re.IGNORECASE,
)


def objective_needs_action(objective: str) -> bool:
    """True when the original request asks for code/project work, not just an answer."""
    text = str(objective or "").strip()
    if not text:
        return False
    if _QUESTION_START_RE.match(text):
        return False
    return bool(_ACTION_VERB_RE.search(text))


def looks_like_blocker(content: str) -> bool:
    return bool(_BLOCKER_RE.search(str(content or "")))


def looks_like_progress(content: str) -> bool:
    text = str(content or "").strip()
    if not text:
        return False
    if _PROGRESS_PREFIX_RE.match(text):
        return True
    if text.endswith("...") or text.endswith(":"):
        return True
    return False


def merge_continuation(previous: str, addition: str) -> str:
    """Join a continued response without duplicating overlapping text."""
    prev = str(previous or "")
    new = str(addition or "")
    if not prev:
        return new
    if not new:
        return prev
    # Longest suffix of prev that is a prefix of new.
    limit = min(len(prev), len(new), 400)
    for size in range(limit, 0, -1):
        if prev[-size:] == new[:size]:
            return prev + new[size:]
    return prev + new


def classify_response(content: str, tool_calls: list, finish_reason: str | None) -> str:
    """Classify one model response: tool_calls, truncated, empty, progress, final."""
    if finish_reason == "length":
        return "truncated"
    if tool_calls:
        return "tool_calls"
    text = str(content or "").strip()
    if not text:
        return "empty"
    if looks_like_progress(text):
        return "progress"
    return "final"


def tool_call_signature(tool_calls: list) -> str:
    items = sorted(
        (str(c.get("name") or ""), str(c.get("arguments") or ""))
        for c in (tool_calls or [])
    )
    raw = json.dumps(items, separators=(",", ":"))
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()


def result_signature(name: str, arguments: str, result: str) -> str:
    raw = json.dumps([str(name or ""), str(arguments or ""), str(result or "")], separators=(",", ":"))
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()


def is_tool_failure(result: str) -> bool:
    text = str(result or "")
    return bool(re.match(r"^(Error:|Denied:|Invalid JSON|Missing required argument|Unknown tool|Not run again|Stopped by user)", text))
