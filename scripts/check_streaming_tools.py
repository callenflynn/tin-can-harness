"""Check that the default model supports streaming tool calls.

Usage:
    CAL_AI_HARNESS_API_KEY=<key> python scripts/check_streaming_tools.py [base-url]

Exits 0 if streaming tool calls work, 1 otherwise.
"""

from __future__ import annotations

import json
import sys
import time

import httpx

DEFAULT_BASE = "https://ai.callen.page/v1"


def main() -> int:
    api_key = None
    for env in ("CAL_AI_HARNESS_API_KEY", "CAL_AI_API_KEY", "OPENAI_API_KEY"):
        api_key = __import__("os").environ.get(env)
        if api_key:
            break
    base = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_BASE

    headers = {"Authorization": f"Bearer {api_key}"} if api_key else {}

    try:
        with httpx.Client(base_url=base, timeout=30.0, headers=headers) as client:
            r = client.get("/models")
            if r.status_code == 401:
                print("ERROR: 401 Unauthorized - no valid API key available to run the check")
                return 1
            r.raise_for_status()
            models = r.json().get("data", [])
            if not models:
                print("ERROR: /models returned no models")
                return 1
            model = models[0].get("id") or models[0]
            print(f"Default model: {model}")

            tools = [
                {
                    "type": "function",
                    "function": {
                        "name": "echo",
                        "description": "Echo back a string",
                        "parameters": {
                            "type": "object",
                            "properties": {"text": {"type": "string"}},
                            "required": ["text"],
                        },
                    },
                }
            ]

            t0 = time.monotonic()
            saw_content_delta = False
            saw_tool_call = False
            with client.stream(
                "POST",
                "/chat/completions",
                json={
                    "model": model,
                    "stream": True,
                    "tool_choice": "required",
                    "tools": tools,
                    "messages": [{"role": "user", "content": "Use the echo tool with text 'ping'"}],
                },
            ) as resp:
                if resp.status_code == 401:
                    print("ERROR: 401 Unauthorized on /chat/completions")
                    return 1
                resp.raise_for_status()
                for raw in resp.iter_lines():
                    if not raw or not raw.startswith("data: "):
                        continue
                    data = raw[6:]
                    if data.strip() == "[DONE]":
                        break
                    try:
                        chunk = json.loads(data)
                    except json.JSONDecodeError:
                        continue
                    for choice in chunk.get("choices", []):
                        delta = choice.get("delta", {})
                        if delta.get("content"):
                            saw_content_delta = True
                        for tc in delta.get("tool_calls") or []:
                            if tc.get("function", {}).get("name") or tc.get("function", {}).get("arguments"):
                                saw_tool_call = True
            elapsed = time.monotonic() - t0
    except httpx.HTTPError as exc:
        print(f"ERROR: request failed: {exc}")
        return 1

    print(f"streamed in {elapsed:.2f}s: content_delta={saw_content_delta} tool_call_delta={saw_tool_call}")
    if not saw_tool_call:
        print("RESULT: model does NOT stream tool calls - stop.")
        return 1
    print("RESULT: model streams tool calls - OK to build agent mode.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
