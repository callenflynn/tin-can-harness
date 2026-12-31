# Cal AI Harness v1 — Tin Can

A quiet, keyboard-first desktop workbench for working with an AI agent against
any OpenAI-compatible API. Runs as a local window (pywebview + Qt on Linux) over
a plain HTML/CSS/JS UI — no build step, no telemetry, no remote content.

The agent can read, edit, and search your project, run shell commands with your
approval, manage Agent Skills, and delegate work to subagents on other models.

## Quick start

```bash
python3 -m venv .venv
.venv/bin/pip install --upgrade pip
.venv/bin/pip install -r requirements.txt keyring pytest "pywebview[qt]"
.venv/bin/python src/app.py
```

On Linux the webview needs Qt libraries — `"pywebview[qt]"` pulls PyQt6 in.

Headless (CI, no display):

```bash
QT_QPA_PLATFORM=offscreen .venv/bin/python src/app.py
```

Tests:

```bash
.venv/bin/python -m pytest tests/
```

## First run

1. Enter an API key. It is checked with `GET /models` against the base URL
   (`https://ai.callen.page/v1` by default, editable in Settings).
2. The key goes to your OS keyring. If no keyring is available the app tells
   you and keeps the key in memory for the session only.
3. Start a general conversation, or attach a workspace to work on project
   files. Every file and command tool is confined to the attached folder.

## What it does

- **Plan / Act modes.** Plan offers list, read, and search only — write and
  command tools are not registered at all. Act offers everything;
  `write_file`, `edit_file`, and `run_command` show a diff or the exact command
  and wait for Allow/Deny. Approval is enforced in Python, never only in the
  UI. An approved shell command is **not sandboxed**, and the dialog says so.
- **Streaming loop with thinking.** Replies stream; model thinking shows in a
  collapsible block; tool calls run and feed back until the model stops. Stop
  cancels the request and any running process. Temporary provider errors are
  retried with backoff; the model is never silently switched. A run that is
  cut off keeps its checkpoint and can be resumed.
- **Sessions.** Messages, tool calls, and token usage persist in SQLite under
  the user data directory (`~/.local/share/cal-ai-harness` on Linux). Rename,
  reopen, delete. When context grows, old tool output is dropped first and a
  notice is posted.
- **File uploads.** Dropped documents are converted to Markdown/text by an
  isolated worker (pypdf, python-docx/pptx, openpyxl, Pillow, markitdown;
  docling if installed) and added to context directly or in retrievable chunks.
- **Skills.** A marketplace browses GitHub repositories and installs validated
  `SKILL.md` folders with dependency resolution. Only the compact
  name/description index sits in context. For each request the agent scores
  those descriptions and auto-invokes the single most helpful skill when it
  fits a size budget; larger matches get a short hint instead of the full text.
  The agent can also rank skills itself with `skill_search` and load one with
  `skill_view`. Built-in starters are synced in the background and stay usable
  offline; auto-invocation can be turned off in Settings. Skills declaring
  `disable-model-invocation: true` are user-invoked only: type one or more
  `/skill-name` commands in the composer, e.g. `/coding /research compare these
  options`, or use the Use button on the Skills page.
- **Subagents.** `delegate_task` runs independent work on its own model and
  context with an explicitly granted tool set and returns a structured report.
  The model pool and delegation defaults persist across restarts.
- **Conversations and workspaces.** General chat is the default; attach a
  project folder when you want file tools.

## Themes

Ember (default), Light, Beige, GitHub Dark, and Phtalo, per `DESIGN.md`.
Switch in Settings.

## Safety

- Paths are resolved with `realpath`; anything outside the project folder
  (`..`, absolute paths, symlink escapes) is rejected in Python.
- Reading `.env`, private keys, and credential files requires approval.
- Model output, file contents, and downloaded skills are untrusted: HTML is
  sanitized through a bundled marked + DOMPurify renderer under a strict CSP,
  skill scripts are stored as data and never run automatically, and skill
  metadata cannot grant tools.
- The API key is never logged.

## Pre-flight: streaming tool calls

Before pointing agent mode at a new provider, confirm the default model
streams tool calls:

```bash
CAL_AI_HARNESS_API_KEY=<key> .venv/bin/python scripts/check_streaming_tools.py [base-url]
```

Exit code 0 means agent mode will work; 1 means it will not.

## Where to go next

- `docs/architecture.md` — module map of `src/`
- `docs/safety.md` — the full safety model
- `docs/context.md` — progressive disclosure and the context index
- `docs/files.md` — upload extraction and retrieval pipeline
- `docs/conversations.md` — general chat, workspaces, and migration
- `docs/development.md` — install, run, and test details

## License

Apache 2.0 — see `LICENSE` and `NOTICE`.
