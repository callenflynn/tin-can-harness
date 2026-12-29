# Architecture

High-level layout of the Python source in `src/`.

- `app.py` — pywebview window, JS bridge, first-run flow (API key → keyring or memory → project folder), session and settings wiring.
- `api.py` — httpx client for the OpenAI-compatible provider: `GET /models`, streaming `POST /chat/completions` with tool calls, 401/403/429/network errors, 429 retried at most twice with backoff.
- `agent.py` — agent loop: stream model reply, run requested tools, return results, repeat until no tool calls. Stops after 25 steps and asks to continue. Stop cancels the request and any running process.
- `tools.py` — filesystem and shell tools. `realpath` resolution rejects anything outside the project folder (`..`, absolute paths, symlink escapes). `edit_file` requires exactly one match. `write_file`/`edit_file`/`run_command` require approval.
- `store.py` — SQLite session store (messages, tool calls, token usage) under the user data folder, plus JSON settings.
- `ui/` — plain HTML/CSS/JS UI. Bundled `marked` and `DOMPurify`; strict CSP; no remote content.
