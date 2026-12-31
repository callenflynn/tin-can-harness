import json

import httpx
import pytest

from api import ApiClient, ApiError


class Chunks(httpx.SyncByteStream):
    """A streamed body that is not loaded until read()."""

    def __init__(self, *chunks: bytes):
        self._chunks = chunks

    def __iter__(self):
        yield from self._chunks


def _client(handler) -> ApiClient:
    client = ApiClient(base_url="https://api.test/v1", api_key="test-key", timeout=5.0)
    client._client.close()
    client._client = httpx.Client(
        base_url="https://api.test/v1",
        transport=httpx.MockTransport(handler),
        timeout=5.0,
    )
    return client


def _sse(*chunks: dict) -> bytes:
    lines = "".join(f"data: {json.dumps(chunk)}\n\n" for chunk in chunks)
    return (lines + "data: [DONE]\n\n").encode()


def test_stream_reports_http_error_body():
    def handler(request):
        return httpx.Response(502, stream=Chunks(b"upstream unavailable"))

    client = _client(handler)
    try:
        with pytest.raises(ApiError) as caught:
            client.stream([{"role": "user", "content": "hi"}], [], "model", lambda event: None)
    finally:
        client.close()
    assert caught.value.status == 502
    assert caught.value.message == "API error 502: upstream unavailable"


def test_stream_reports_http_error_without_body():
    def handler(request):
        return httpx.Response(500, stream=Chunks())

    client = _client(handler)
    try:
        with pytest.raises(ApiError) as caught:
            client.stream([{"role": "user", "content": "hi"}], [], "model", lambda event: None)
    finally:
        client.close()
    assert caught.value.status == 500
    assert caught.value.message == "API error 500"


def test_stream_returns_sse_content_and_tool_calls():
    body = _sse(
        {"choices": [{"delta": {"content": "Hello"}}]},
        {"choices": [{"delta": {"content": " world"}}]},
        {
            "choices": [
                {
                    "delta": {
                        "tool_calls": [
                            {
                                "index": 0,
                                "id": "call_1",
                                "function": {"name": "list_dir", "arguments": '{"path":'},
                            }
                        ]
                    }
                }
            ]
        },
        {"choices": [{"delta": {"tool_calls": [{"index": 0, "function": {"arguments": '"."}'}}]}}]},
    )

    def handler(request):
        return httpx.Response(
            200, headers={"content-type": "text/event-stream"}, stream=Chunks(body)
        )

    events: list[dict] = []
    client = _client(handler)
    try:
        content, usage = client.stream([{"role": "user", "content": "hi"}], [], "model", events.append)
    finally:
        client.close()
    assert content == "Hello world"
    assert usage is None
    calls = [event["call"] for event in events if event["type"] == "tool_call"]
    assert calls == [{"id": "call_1", "name": "list_dir", "arguments": '{"path":"."}'}]


def test_stream_emits_thinking_deltas_before_content():
    body = _sse(
        {"choices": [{"delta": {"reasoning_content": "Let me "}}]},
        {"choices": [{"delta": {"reasoning_content": "think."}}]},
        {"choices": [{"delta": {"content": "42"}}]},
    )

    def handler(request):
        return httpx.Response(
            200, headers={"content-type": "text/event-stream"}, stream=Chunks(body)
        )

    events: list[dict] = []
    client = _client(handler)
    try:
        content, usage = client.stream([{"role": "user", "content": "hi"}], [], "model", events.append)
    finally:
        client.close()
    assert content == "42"
    assert [event["type"] for event in events] == ["thinking", "thinking", "content"]
    assert "".join(e["delta"] for e in events if e["type"] == "thinking") == "Let me think."


def test_stream_reads_alternate_reasoning_keys():
    body = _sse(
        {"choices": [{"delta": {"reasoning": "hmm "}}]},
        {"choices": [{"delta": {"thinking": "ok", "content": "Done"}}]},
    )

    def handler(request):
        return httpx.Response(
            200, headers={"content-type": "text/event-stream"}, stream=Chunks(body)
        )

    events: list[dict] = []
    client = _client(handler)
    try:
        content, usage = client.stream([{"role": "user", "content": "hi"}], [], "model", events.append)
    finally:
        client.close()
    assert content == "Done"
    assert "".join(e["delta"] for e in events if e["type"] == "thinking") == "hmm ok"


def test_json_response_keeps_reasoning():
    body = json.dumps({"choices": [{"message": {"content": "Hi", "reasoning_content": "hmm"}}]}).encode()

    def handler(request):
        return httpx.Response(
            200, headers={"content-type": "application/json"}, stream=Chunks(body)
        )

    events: list[dict] = []
    client = _client(handler)
    try:
        content, usage = client.stream([{"role": "user", "content": "hi"}], [], "model", events.append)
    finally:
        client.close()
    assert content == "Hi"
    assert [event["type"] for event in events] == ["thinking", "content"]
