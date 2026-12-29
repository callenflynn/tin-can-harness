"""HTTP client for the OpenAI-compatible API.

Handles /models, streaming /chat/completions with tool calls, 429 retries
(with backoff, max 2), and clear error messages for 401/403/429/network.
"""

from __future__ import annotations

import json
import time
from typing import Callable

import httpx

DEFAULT_BASE_URL = "https://ai.callen.page/v1"
MAX_429_RETRIES = 2
# Phase budgets: connects and writes are fast; a streamed answer can run long.
DEFAULT_TIMEOUT = httpx.Timeout(connect=10.0, read=120.0, write=10.0, pool=10.0)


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
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key
        self.timeout = timeout
        self._client = httpx.Client(base_url=self.base_url, timeout=timeout)
        self._current_response: httpx.Response | None = None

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
    ) -> tuple[str | None, dict | None]:
        """Stream chat/completions. Returns (content, usage). Raises ApiError on failure."""
        payload = {
            "model": model,
            "stream": True,
            "messages": messages,
            "tools": tools,
            "tool_choice": "required" if tools else "none",
        }

        last_error: Exception | None = None
        for attempt in range(MAX_429_RETRIES + 1):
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
                            delay = float(retry_after) if retry_after else (1.0 if attempt == 0 else 2.0)
                            if attempt < MAX_429_RETRIES:
                                on_event({"type": "rate_limited", "retry_after": delay})
                                time.sleep(delay)
                                continue
                            raise ApiError(
                                429,
                                "Rate limited by the API. Please wait and try again.",
                            )
                        resp.raise_for_status()
                        return self._consume_stream(resp, on_event, should_cancel)
                    finally:
                        self._current_response = None
            except ApiError:
                raise
            except httpx.HTTPStatusError as exc:
                raise ApiError(
                    exc.response.status_code,
                    f"API error {exc.response.status_code}: {exc.response.text[:200]}",
                ) from exc
            except (httpx.ConnectError, httpx.ReadTimeout, httpx.NetworkError) as exc:
                last_error = exc
                if attempt < MAX_429_RETRIES:
                    on_event({"type": "rate_limited", "retry_after": 1.0 + attempt})
                    time.sleep(1.0 + attempt)
                    continue
                raise ApiError(None, f"Unable to reach the API: {exc}") from exc
            except httpx.HTTPError as exc:
                raise ApiError(None, f"Unable to reach the API: {exc}") from exc

        raise ApiError(None, str(last_error) or "Request failed")

    def _consume_stream(
        self,
        resp: httpx.Response,
        on_event: Callable[[dict], None],
        should_cancel: Callable[[], bool] | None,
    ) -> tuple[str | None, dict | None]:
        """Parse SSE stream, emit events, return (content, usage)."""
        content_parts: list[str] = []
        usage: dict | None = None
        pending: dict[int, dict] = {}

        for raw in resp.iter_lines():
            if should_cancel and should_cancel():
                break
            if not raw or not raw.startswith("data: "):
                continue
            data = raw[6:].strip()
            if data == "[DONE]":
                break
            try:
                chunk = json.loads(data)
            except json.JSONDecodeError:
                continue
            if chunk.get("usage"):
                usage = chunk["usage"]
            for choice in chunk.get("choices", []) or []:
                delta = choice.get("delta") or {}
                if delta.get("content"):
                    on_event({"type": "content", "delta": delta["content"]})
                    content_parts.append(delta["content"])
                for tc in delta.get("tool_calls") or []:
                    index = tc.get("index", 0)
                    entry = pending.setdefault(
                        index,
                        {"id": tc.get("id"), "name": None, "arguments": ""},
                    )
                    if tc.get("id"):
                        entry["id"] = tc["id"]
                    func = tc.get("function") or {}
                    if func.get("name"):
                        entry["name"] = func["name"]
                    if func.get("arguments"):
                        entry["arguments"] += func["arguments"]
                        on_event(
                            {
                                "type": "tool_call_arg",
                                "index": index,
                                "delta": func["arguments"],
                            }
                        )
                    if tc.get("id") and entry["name"]:
                        on_event(
                            {
                                "type": "tool_call",
                                "call": {
                                    "id": entry["id"],
                                    "name": entry["name"],
                                    "arguments": entry["arguments"],
                                },
                            }
                        )
                        pending.pop(index, None)

        return "".join(content_parts) or None, usage
