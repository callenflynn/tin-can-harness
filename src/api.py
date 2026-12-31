"""HTTP client for the OpenAI-compatible API.

Handles /models, streaming /chat/completions with tool calls, 429 retries
(with backoff, max 2), and clear error messages for 401/403/429/network.
"""

from __future__ import annotations

import json
import re
import time
from typing import Callable

import httpx

from execution import TEMPORARY_HTTP_STATUSES, backoff_delay, sleep_with_cancel

DEFAULT_BASE_URL = "https://ai.callen.page/v1"
MAX_429_RETRIES = 2
MAX_TRANSIENT_RETRIES = 2
RETRY_BASE_DELAY = 0.5
# A model stuck in a text loop repeats the same short phrase many times.
TEXT_LOOP_NGRAM = 5
TEXT_LOOP_REPEATS = 6


def _text_loop_cut(text: str) -> int | None:
    """Return a cut offset when the text repeats one phrase too often, else None."""
    window = text[-1500:]
    words = list(re.finditer(r"[A-Za-z0-9']+", window.lower()))
    if len(words) < 40:
        return None
    starts = [word.start() for word in words]
    seen: dict[tuple[str, ...], list[int]] = {}
    for i in range(len(words) - TEXT_LOOP_NGRAM + 1):
        gram = tuple(word.group(0) for word in words[i:i + TEXT_LOOP_NGRAM])
        occurrences = seen.setdefault(gram, [])
        occurrences.append(i)
        if len(occurrences) >= TEXT_LOOP_REPEATS:
            cut = len(text) - len(window) + starts[occurrences[1]]
            return cut if cut > 0 else None
    return None
# Phase budgets: connects and writes are fast; a streamed answer can run long.
DEFAULT_TIMEOUT = httpx.Timeout(connect=10.0, read=120.0, write=10.0, pool=10.0)

REASONING_LEVELS = ("low", "medium", "high", "extra_high")

# Provider-specific reasoning parameter mapping. Only include keys the provider
# actually accepts. If a provider is not listed here, reasoning is sent as the
# standard ``reasoning_effort`` field (OpenAI-compatible), which is the common case.
# Providers that do not support configurable reasoning should be listed with
# ``supports: False`` so no unsupported parameter is sent.
REASONING_PARAM_BY_HOST = {
    "api.anthropic.com": {"supports": False},
    "api.openai.com": {"supports": True},
    "openrouter.ai": {"supports": True},
    "api.moonshot.ai": {"supports": False},
    "api.z.ai": {"supports": True},
    "localhost": {"supports": False},
}


def reasoning_parameter_for(base_url: str, level: str) -> dict | None:
    """Return provider-specific request fields for a logical reasoning level.

    Returns ``None`` when the provider does not support configurable reasoning or
    when the level is unknown, so callers can avoid sending unsupported parameters.
    """
    if level not in REASONING_LEVELS:
        return None
    host = (base_url or "").lower()
    for key, config in REASONING_PARAM_BY_HOST.items():
        if key in host:
            if not config.get("supports", True):
                return None
            return {"reasoning_effort": level}
    # Default: OpenAI-compatible reasoning_effort field.
    return {"reasoning_effort": level}


def _response_detail(resp: httpx.Response, limit: int = 200) -> str:
    """Read a short piece of an error response body.

    A streamed response has no body until read(); reading it here keeps a real
    HTTP error visible instead of a ResponseNotRead error.
    """
    try:
        resp.read()
    except Exception:
        return ""
    try:
        return " ".join(resp.text.split())[:limit]
    except Exception:
        return ""


def _delta_text(value) -> str:
    """Return plain text from a streamed content or reasoning field."""
    if isinstance(value, str):
        return value
    if isinstance(value, list):
        parts: list[str] = []
        for part in value:
            if isinstance(part, str):
                parts.append(part)
            elif isinstance(part, dict):
                text = part.get("text") or part.get("thinking") or part.get("content")
                if isinstance(text, str):
                    parts.append(text)
        return "".join(parts)
    if isinstance(value, dict):
        text = value.get("text") or value.get("content")
        return text if isinstance(text, str) else ""
    return ""


def _thinking_delta(delta: dict) -> str:
    """Return reasoning text from a streamed delta, if any.

    Providers name the field differently: reasoning_content (DeepSeek, CAL AI),
    reasoning (OpenRouter) or thinking (Anthropic-compatible proxies).
    """
    for key in ("reasoning_content", "reasoning", "thinking"):
        text = _delta_text(delta.get(key))
        if text:
            return text
    return ""


class ApiError(Exception):
    def __init__(self, status: int | None, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


class ApiClient:
    def __init__(
        self,
        base_url: str = DEFAULT_BASE_URL,
        api_key: str | None = None,
        timeout: httpx.Timeout | float = DEFAULT_TIMEOUT,
    ):
        self._base_url = ""
        self._client: httpx.Client | None = None
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key
        self.timeout = timeout
        self._client = httpx.Client(base_url=self._base_url, timeout=timeout)
        self._current_response: httpx.Response | None = None
        # Non-breaking side channel used by the agent execution loop.
        self.last_finish_reason: str | None = None
        self.last_stream_complete: bool = True
        self.retry_base_delay: float = RETRY_BASE_DELAY

    @property
    def base_url(self) -> str:
        return self._base_url

    @base_url.setter
    def base_url(self, value: str) -> None:
        # Switching providers must also move the underlying httpx client.
        self._base_url = (value or "").rstrip("/")
        if self._client is not None:
            self._client.base_url = self._base_url

    def close(self) -> None:
        self._client.close()

    def cancel(self) -> None:
        """Abort the in-flight streaming request, if any."""
        resp = self._current_response
        if resp is not None:
            resp.close()

    def _headers(self) -> dict[str, str]:
        headers = {"Accept": "application/json", "Content-Type": "application/json"}
        if self.api_key:
            # Never include the key in any log output.
            headers["Authorization"] = f"Bearer {self.api_key}"
        return headers

    def fetch_models(self) -> list[str]:
        resp = self._client.get("/models", headers=self._headers())
        if resp.status_code == 401:
            raise ApiError(401, "Unauthorized: the API key was rejected.")
        if resp.status_code == 403:
            raise ApiError(403, "Forbidden: the API key does not have access.")
        resp.raise_for_status()
        data = resp.json()
        models = []
        for item in data.get("data", []):
            mid = item.get("id") if isinstance(item, dict) else item
            if mid:
                models.append(mid)
        if not models:
            raise ApiError(None, "No models returned by the API.")
        return models

    def verify_key(self, api_key: str) -> tuple[list[str], str | None]:
        previous = self.api_key
        self.api_key = api_key
        try:
            models = self.fetch_models()
            return models, None
        except ApiError as exc:
            return None, exc.message
        except httpx.HTTPError as exc:
            return None, f"Unable to reach the API: {exc}"
        finally:
            self.api_key = previous

    def stream(
        self,
        messages: list[dict],
        tools: list[dict],
        model: str,
        on_event: Callable[[dict], None],
        should_cancel: Callable[[], bool] | None = None,
        reasoning_effort: str | None = None,
        max_tokens: int | None = None,
        extra: dict | None = None,
    ) -> tuple[str | None, dict | None]:
        """Stream chat/completions. Returns (content, usage). Raises ApiError on failure.

        ``reasoning_effort``, ``max_tokens``, and ``extra`` are optional and only
        included in the request payload when provided, so existing callers that do
        not use them are unaffected. Providers that do not support reasoning simply
        ignore the extra field; the caller is responsible for not claiming it was
        applied when the provider rejects it.
        """
        payload = {
            "model": model,
            "stream": True,
            "messages": messages,
            "tools": tools,
            "tool_choice": "auto" if tools else "none",
        }
        if max_tokens is not None:
            payload["max_tokens"] = int(max_tokens)
        if reasoning_effort:
            payload["reasoning_effort"] = reasoning_effort
        if extra:
            payload.update(extra)

        self.last_finish_reason = None
        self.last_stream_complete = False
        last_error: Exception | None = None
        max_retries = max(MAX_429_RETRIES, MAX_TRANSIENT_RETRIES)
        for attempt in range(max_retries + 1):
            if should_cancel and should_cancel():
                raise ApiError(None, "Request cancelled.")
            try:
                with self._client.stream(
                    "POST", "/chat/completions", json=payload, headers=self._headers()
                ) as resp:
                    self._current_response = resp
                    try:
                        if resp.status_code == 401:
                            raise ApiError(401, "Unauthorized: the API key was rejected.")
                        if resp.status_code == 403:
                            raise ApiError(403, "Forbidden: access denied.")
                        if resp.status_code == 429:
                            retry_after = resp.headers.get("Retry-After")
                            delay = (
                                float(retry_after) if retry_after
                                else backoff_delay(attempt, self.retry_base_delay)
                            )
                            if attempt < max_retries:
                                on_event({"type": "rate_limited", "retry_after": delay})
                                if sleep_with_cancel(min(delay, 60.0), should_cancel):
                                    raise ApiError(None, "Request cancelled.")
                                continue
                            raise ApiError(
                                429,
                                "Rate limited by the API. Please wait and try again.",
                            )
                        if resp.status_code >= 400:
                            detail = _response_detail(resp)
                            message = f"API error {resp.status_code}"
                            if detail:
                                message += f": {detail}"
                            exc = ApiError(resp.status_code, message)
                            if resp.status_code in TEMPORARY_HTTP_STATUSES and attempt < max_retries:
                                delay = backoff_delay(attempt, self.retry_base_delay)
                                on_event({
                                    "type": "retrying",
                                    "message": "Temporary server error, retrying",
                                    "retry_after": delay,
                                })
                                if sleep_with_cancel(delay, should_cancel):
                                    raise ApiError(None, "Request cancelled.") from exc
                                continue
                            raise exc
                        return self._consume_stream(resp, on_event, should_cancel)
                    finally:
                        self._current_response = None
            except ApiError:
                raise
            except (httpx.TimeoutException, httpx.TransportError) as exc:
                if should_cancel and should_cancel():
                    raise ApiError(None, "Request cancelled.") from exc
                last_error = exc
                if attempt < max_retries:
                    delay = backoff_delay(attempt, self.retry_base_delay)
                    on_event({
                        "type": "retrying",
                        "message": "Connection problem, retrying",
                        "retry_after": delay,
                    })
                    if sleep_with_cancel(delay, should_cancel):
                        raise ApiError(None, "Request cancelled.") from exc
                    continue
                raise ApiError(None, f"Unable to reach the API: {exc}") from exc
            except httpx.HTTPError as exc:
                if should_cancel and should_cancel():
                    raise ApiError(None, "Request cancelled.") from exc
                raise ApiError(None, f"Unable to reach the API: {exc}") from exc

        raise ApiError(None, str(last_error) or "Request failed")

    def _consume_stream(
        self,
        resp: httpx.Response,
        on_event: Callable[[dict], None],
        should_cancel: Callable[[], bool] | None,
    ) -> tuple[str | None, dict | None]:
        """Parse SSE stream, emit events, return (content, usage)."""
        content_type = (resp.headers.get("content-type") or "").lower()
        if "application/json" in content_type and "text/event-stream" not in content_type:
            return self._consume_json(resp, on_event)

        content_parts: list[str] = []
        usage: dict | None = None
        pending: dict[int, dict] = {}
        cancelled = False
        finish_reason: str | None = None
        saw_done = False
        interrupted = False

        try:
            for raw in resp.iter_lines():
                if cancelled:
                    break
                if should_cancel and should_cancel():
                    cancelled = True
                    break
                if not raw:
                    continue
                line = raw.strip()
                if not line.startswith("data:"):
                    continue
                data = line[5:].strip()
                if not data:
                    continue
                if data == "[DONE]":
                    saw_done = True
                    break
                try:
                    chunk = json.loads(data)
                except json.JSONDecodeError:
                    continue
                if not isinstance(chunk, dict):
                    continue
                if chunk.get("usage"):
                    usage = chunk["usage"]
                for choice in chunk.get("choices") or []:
                    if not isinstance(choice, dict):
                        continue
                    if choice.get("finish_reason"):
                        finish_reason = str(choice.get("finish_reason"))
                    delta = choice.get("delta") or {}
                    thinking = _thinking_delta(delta)
                    if thinking:
                        on_event({"type": "thinking", "delta": thinking})
                    text = _delta_text(delta.get("content"))
                    if text:
                        on_event({"type": "content", "delta": text})
                        content_parts.append(text)
                        full = "".join(content_parts)
                        cut = _text_loop_cut(full)
                        if cut is not None:
                            content_parts[:] = [full[:cut].rstrip()]
                            cancelled = True
                    for tc in delta.get("tool_calls") or []:
                        if not isinstance(tc, dict):
                            continue
                        index = tc.get("index", 0)
                        entry = pending.setdefault(
                            index,
                            {"id": None, "name": None, "arguments": ""},
                        )
                        if tc.get("id"):
                            entry["id"] = tc["id"]
                        func = tc.get("function") or {}
                        name = func.get("name")
                        if name:
                            if not entry["name"]:
                                entry["name"] = name
                            elif not entry["name"].endswith(name):
                                entry["name"] += name
                        if func.get("arguments"):
                            entry["arguments"] += func["arguments"]
        except httpx.HTTPError:
            # A dropped connection mid-stream is not a cancelled run: keep the
            # partial text already received so the agent can continue.
            if should_cancel and should_cancel():
                cancelled = True
            else:
                interrupted = True
        except Exception:
            # Closing the response to stop a run interrupts the read. Keep the
            # text already streamed instead of treating it as a network failure.
            if not (should_cancel and should_cancel()):
                raise
            cancelled = True

        if should_cancel and should_cancel():
            cancelled = True
        self.last_finish_reason = "cancelled" if cancelled else finish_reason
        self.last_stream_complete = bool(
            not cancelled and not interrupted and (saw_done or finish_reason is not None)
        )
        truncated = finish_reason == "length"
        # Never surface partially generated tool calls after a truncated stream.
        if not cancelled and not truncated:
            base_id = int(time.time() * 1000)
            for index in sorted(pending):
                entry = pending[index]
                if not entry["name"]:
                    continue
                call = {
                    "id": entry["id"] or f"call_{index}_{base_id}",
                    "name": entry["name"],
                    "arguments": entry["arguments"],
                }
                on_event({"type": "tool_call", "call": call})

        return "".join(content_parts) or None, usage

    def _consume_json(
        self,
        resp: httpx.Response,
        on_event: Callable[[dict], None],
    ) -> tuple[str | None, dict | None]:
        """Handle a server that replies with one JSON body instead of SSE."""
        try:
            resp.read()
            data = resp.json()
        except Exception as exc:
            raise ApiError(None, f"Invalid JSON response: {exc}") from exc
        if not isinstance(data, dict):
            raise ApiError(None, "Unexpected response from the API.")
        if data.get("error"):
            err = data["error"]
            message = err.get("message") if isinstance(err, dict) else str(err)
            raise ApiError(None, message or "Request failed")
        content_parts: list[str] = []
        calls: list[dict] = []
        usage = data.get("usage") if isinstance(data.get("usage"), dict) else None
        finish_reason = None
        for choice in data.get("choices") or []:
            if not isinstance(choice, dict):
                continue
            if choice.get("finish_reason"):
                finish_reason = str(choice.get("finish_reason"))
            message = choice.get("message") or {}
            thinking = _thinking_delta(message)
            if thinking:
                on_event({"type": "thinking", "delta": thinking})
            text = message.get("content")
            if isinstance(text, list):
                text = "".join(
                    part.get("text", "") for part in text if isinstance(part, dict)
                )
            if text:
                on_event({"type": "content", "delta": str(text)})
                content_parts.append(str(text))
            base_id = int(time.time() * 1000)
            for index, tc in enumerate(message.get("tool_calls") or []):
                if not isinstance(tc, dict):
                    continue
                func = tc.get("function") or {}
                if not func.get("name"):
                    continue
                calls.append(
                    {
                        "id": tc.get("id") or f"call_{index}_{base_id}",
                        "name": func["name"],
                        "arguments": func.get("arguments") or "",
                    }
                )
        self.last_finish_reason = finish_reason
        self.last_stream_complete = True
        if finish_reason != "length":
            for call in calls:
                on_event({"type": "tool_call", "call": call})
        return "".join(content_parts) or None, usage
