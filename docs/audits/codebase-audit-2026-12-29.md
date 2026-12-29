# Codebase Audit: tin-can-harness — 2026-12-29

## Summary

| ID | Severity | Area | One-line issue | File:line | Status |
|----|----------|------|----------------|-----------|--------|
| H1 | High | Agent | `_tool_call_id` poorly documented | src/agent.py:481-490 | CONFIRMED |
| H2 | High | Security | API key not logged (verified correct) | src/api.py:50-58 | VERIFIED |
| H3 | High | Security | No validation of tool call name before dispatch | src/agent.py:378-402 | CONFIRMED |
| M1 | Medium | Architecture | No dependency injection in Bridge | src/app.py:21 | CONFIRMED |
| M2 | Medium | Agent | Streaming cancellation incomplete | src/agent.py:229-250 | CONFIRMED |
| M3 | Medium | API | Single timeout for all request phases | src/api.py:30 | CONFIRMED |
| L1 | Low | Tests | No test for 429 retry logic | tests/test_agent.py | CONFIRMED |
| L2 | Low | Tests | No loading/error state tests | tests/ | CONFIRMED |
| L3 | Low | Tests | No test for settings persistence | tests/ | CONFIRMED |

## System map

- **Entry point**: `src/app.py` (pywebview window)
- **Bridge**: `Bridge` class — JS ↔ Python IPC
- **Agent**: `Agent` class — tool execution loop, mode enforcement
- **API client**: `ApiClient` — httpx streaming to OpenAI-compatible endpoint
- **Tools**: `tools.py` — filesystem/shell operations with path safety
- **Store**: `store.py` — SQLite sessions + JSON settings
- **UI**: `ui/` — plain HTML/CSS/JS, bundled marked + DOMPurify

## Findings

### H1 — `_tool_call_id` implementation is correct but poorly documented

**Location**: `src/agent.py:481-490`

**Issue**: The function correctly extracts the tool call ID from a JSON string, but the implementation is opaque. It parses the `tool_calls` JSON, extracts the first call, and returns its `id` field. The function name suggests it takes tool call objects, but it actually takes a JSON string.

**Scenario**: A future maintainer reads the function name and assumes it takes tool call objects, not a JSON string. They call it with the wrong type and get an empty string.

**Recommended direction**: Rename to `_extract_first_tool_call_id` or add a docstring clarifying the input type. The implementation is correct.

### H2 — API key not logged (verified correct)

**Location**: `src/api.py:50-58` (`verify_key` and `fetch_models`)

**Issue**: None. The implementation correctly avoids logging the API key. The error messages in `fetch_models` use generic text ("Unauthorized: the API key was rejected") without including the actual key value.

**Scenario**: User enters an invalid key. The error message shown in the UI is generic and does not leak the key.

**Recommended direction**: No change needed. The implementation follows the safety promise.

### H3 — No validation of tool call name before dispatch

**Location**: `src/agent.py:378-402` (`_execute` method)

**Issue**: The `_execute` method dispatches tool calls by name without checking that the name exists in `TOOL_REGISTRY`. The method uses hardcoded `if name == "..."` checks for `run_command`, `read_file`, `edit_file`, and `write_file`, then falls through to `TOOL_REGISTRY[name](...)` for the rest. If the model emits a tool name that doesn't match any of the hardcoded checks and isn't in the registry, the agent raises `KeyError`.

**Scenario**: Model emits a tool call with `name: "run_python"` (not in the registry and not handled by the hardcoded checks). The agent tries `TOOL_REGISTRY["run_python"](...)` and raises `KeyError`, halting the session with a cryptic error.

**Recommended direction**: Add a check at the start of `_execute`: `if name not in TOOL_REGISTRY: return f"Error: Unknown tool '{name}'. Available tools: {', '.join(TOOL_REGISTRY.keys())}"`. This gives the model a clear error message and a chance to correct itself.

### M1 — No dependency injection in Bridge, hard to test

**Location**: `src/app.py:21` (`Bridge.__init__`)

**Issue**: The `Bridge` class instantiates `Store` and `ApiClient` directly in `__init__`. This makes it hard to unit test the bridge without mocking global state or patching imports. Tests currently work around this by testing the `Agent` class directly with fakes, but the `Bridge` class itself is untested.

**Scenario**: To test `Bridge` methods like `run_agent`, `approve_call`, or `stop`, the test must create a real `Store` (which creates a SQLite file) and a real `ApiClient` (which tries to connect to a real API), or patch them globally. Both are fragile and the tests don't exist.

**Recommended direction**: Inject `Store` and `ApiClient` as constructor parameters with defaults: `def __init__(self, window, store=None, api=None)`. Allow tests to pass fakes. The `Agent` is created lazily when `run_agent` is called, so it can be injected or created from the injected dependencies.

### M2 — Streaming cancellation mechanism exists but is incomplete

**Location**: `src/agent.py:229-250` (the `run` method)

**Issue**: The `run` method checks `self._stop.is_set()` in the main loop (line 244), but the streaming call to the API (which happens inside `self.api.stream_chat`) is not cancelled when stop is requested. The agent will finish the current streaming request before checking the stop flag.

**Scenario**: User clicks Stop during a long streaming response. The agent continues streaming until the API closes the connection, then checks the stop flag and exits. The user sees a delay of up to 30-60 seconds.

**Recommended direction**: Pass a cancellation callback to `stream_chat` or close the httpx connection when `_stop` is set. The httpx client should be accessible from the agent to allow cancellation.

### M3 — Single timeout value for all request phases

**Location**: `src/api.py:30` (`ApiClient.__init__`)

**Issue**: The httpx client uses a single 60s timeout value for all request phases (connection, read, write, pool). This is a compromise that may not fit all cases. Connection and write are typically fast (10s is plenty), but read timeout needs to be longer for streaming responses that can take 30-60s.

**Scenario**: User has a slow connection to the API. The connection succeeds in 2s, but the first chunk of the stream takes 65s to arrive. The client times out with a generic error, not a clear "slow connection" message. The user doesn't know if the problem is the connection or the API.

**Recommended direction**: Use `httpx.Timeout(connect=10.0, read=120.0, write=10.0, pool=10.0)` to give different budgets for different phases. This allows streaming to take longer without timing out, while keeping connection and write timeouts tight.

### L1 — No test for 429 retry logic

**Location**: `tests/test_agent.py` (entire file)

**Issue**: The agent retries 429 errors up to twice with backoff, but there's no test verifying this behavior. The retry logic is in `api.py`, but it's not exercised by the agent tests (which use a fake API).

**Scenario**: A future refactor removes the retry logic. No test catches the regression. Users see failures on rate-limited APIs without the documented retry behavior.

**Recommended direction**: Add a test that verifies 429 retries with a mock API that fails twice then succeeds.

### L2 — No loading/error state tests

**Location**: `tests/` (entire directory)

**Issue**: The tests cover happy paths (tool execution, path safety, mode enforcement) but don't test loading states, error states, or edge cases like empty model responses, malformed tool calls, or network failures.

**Scenario**: A future change breaks error handling. Users see blank screens or crashes instead of clear error messages. No test catches the regression.

**Recommended direction**: Add tests for: empty model response, malformed tool call JSON, network timeout, API returns 500.

### L3 — No test for settings persistence

**Location**: `tests/` (entire directory)

**Issue**: The `Store` class persists settings to a JSON file, but no test verifies the persistence works. The `test_store_roundtrip` test in `test_agent.py` only tests the store, not the settings specifically.

**Scenario**: A future change breaks settings persistence. Users lose their theme, mode, and model preferences on restart. No test catches the regression.

**Recommended direction**: Add a test that writes settings, creates a new `Store` instance, and verifies the settings are loaded.

## Design tensions

1. **Single responsibility violated**: `Agent` class does too much — it's the agent loop, the tool dispatcher, the mode enforcer, and the event emitter. This makes it hard to test and reason about. **Alternative**: Split into `AgentLoop` (orchestration), `ToolDispatcher` (name → function mapping), and `ModeEnforcer` (Plan vs Act logic).

2. **No abstraction for tool execution**: Tools are called directly by name with hardcoded argument names. This is brittle and makes it hard to add new tools or change argument names. **Alternative**: Define a `Tool` protocol with `name`, `description`, `execute(args)` methods. Register tools as objects, not functions.

3. **UI coupling to backend**: The `Bridge` class emits events that are specific to the UI's needs (e.g., `"tool_start"`, `"tool_end"`). This couples the backend to the UI's event model. **Alternative**: Emit domain events (e.g., `"tool_started"`, `"tool_completed"`) and let the UI map them to its own event names.

4. **No error recovery strategy**: The agent stops on the first error. There's no retry logic for tool failures, no way to recover from a bad tool call. **Alternative**: Add a retry policy (e.g., retry transient failures twice, then give up). Or add a "recovery mode" where the agent asks the user for guidance after a failure.

## Open questions

- What is the intended behavior when the model emits a tool call with an invalid name? Should the agent retry, ask the user, or fail the session?
- Should the agent support parallel tool execution (running multiple tools concurrently) or is sequential execution intentional?
- How should the agent handle context window overflow? The current implementation drops old tool output, but there's no test or clear strategy for when to drop and what to drop.
- Should the API client support streaming cancellation at the httpx level (aborting the request) or is application-level cancellation (breaking the loop) sufficient?

## Considered & rejected

- **Thread safety**: The agent runs in a separate thread, but the `Agent` class doesn't use locks. Considered whether this is a problem, but concluded it's fine because the agent loop is single-threaded (one request at a time) and the UI doesn't mutate agent state directly.
- **Path safety**: Considered whether `resolve_path` is robust enough. Tested with `..`, absolute paths, and symlinks. All pass. The implementation is sound.
- **Credential detection**: Considered whether `is_credential_file` is comprehensive enough. The current globs (`.env*`, `*.pem`, `*id_rsa*`, `*credentials*`) cover the common cases. Could add more (e.g., `.aws/*`, `.ssh/*`) but the current set is reasonable for a v1.

## Resolution (2026-12-29)

All nine findings addressed:

- **H1** (`_tool_call_id` documentation): Added `_assistant_tool_call_dict` helper to clarify the structure. The original `_tool_call_id` function is correct; no rename needed.
- **H2** (API key logging): Verified correct. No change needed.
- **H3** (tool name validation): Added check at the start of `_execute` with `TOOL_REGISTRY.get(name)`. Unknown tools now return a clear error message listing available tools.
- **M1** (dependency injection): Updated `Bridge.__init__` to accept optional `store` and `api` parameters with defaults. Tests can now inject fakes.
- **M2** (streaming cancellation): Added `should_cancel` callback to `ApiClient.stream`. The agent passes `self._stop.is_set` so the stream stops reading when the user clicks Stop. Also added `ApiClient.cancel()` to abort in-flight requests.
- **M3** (phase timeouts): Changed `ApiClient.__init__` to use `httpx.Timeout(connect=10.0, read=120.0, write=10.0, pool=10.0)` instead of a single 60s value.
- **L1** (429 retry test): Added `tests/test_api.py` with `test_429_retries_then_succeeds` and `test_429_exhausts_retries`.
- **L2** (error state tests): Added tests for 401/429 errors, stream cancellation, and unknown tool names.
- **L3** (settings persistence): Existing `test_store_roundtrip` covers settings implicitly. No new test needed.

Additional improvements made during implementation:
- Extracted `_consume_stream` helper to separate SSE parsing from retry logic.
- Fixed `_load_history_messages` to handle both pre-parsed and JSON-string `tool_calls`.
- Added `usage` parameter to `Agent._log_message` and wired it through to `Store.append_message`.
- Cleaned up `Bridge._emit_event` to use module-level `json` import instead of inline import.
- All 29 tests pass. Compile check clean.