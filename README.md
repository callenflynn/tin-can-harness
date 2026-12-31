# Cal AI Harness v1 - Tin Can

Desktop AI agent app: a quiet, keyboard-first workbench for working with an
OpenAI-compatible API through a local desktop window (pywebview + Qt on Linux).

See `docs/` for architecture, safety, and development notes.

## Stack

- Python 3.11+ (tested on 3.14)
- [pywebview](https://pywebview.flowrl.com/) with the Qt backend for the window
- Plain HTML/CSS/JS UI (no build step) in `ui/`
- [httpx](https://www.python-httpx.org/) for the API, `sqlite3` for sessions,
  `keyring` for the API key, PyYAML for Agent Skills frontmatter, `pytest` for tests

## Install

```bash
python3 -m venv .venv
.venv/bin/pip install --upgrade pip
.venv/bin/pip install httpx keyring PyYAML pytest "pywebview[qt]"
```

On Linux you need Qt libraries for the webview backend (e.g. `libqt6widgets6`
or the PyQt6/PySide6 wheel — `.venv/bin/pip install "pywebview[qt]"` pulls
PyQt6 in).

## Run

```bash
.venv/bin/python src/app.py
```

The app opens a ~1200x800 window. On a headless machine you can test with
`QT_QPA_PLATFORM=offscreen .venv/bin/python app.py`.

## First run

1. The app asks for your API key. It is verified with `GET /models` on the
   base URL (`https://ai.callen.page/v1`, editable in Settings).
2. The key is stored in your OS keyring. If no keyring is available, the app
   says so and keeps the key in memory only (lost on exit).
3. You then choose a project folder; all file and command tools stay inside it.

## Modes

- **Plan:** list, read, search only. Write and command tools are not offered
  by the backend at all (enforced in Python).
- **Act:** all tools. `write_file`, `edit_file`, and `run_command` show a diff
  or the exact command and wait for your Allow/Deny — checked in Python, never
  only in JavaScript. The approval dialog states plainly that an approved shell
  command is **not sandboxed**.

## Agent loop

Send a message, stream the reply, run requested tools, return results, repeat
until no tool calls. Stops after 25 steps and asks to continue. A Stop button
cancels the request and any running process. Errors (401, 403, 429, network)
show a clear message; 429 is retried at most twice with backoff. The model is
never silently switched.

## Sessions

Messages, tool calls and token usage are saved in SQLite under the user data
folder (`~/.local/share/cal-ai-harness` on Linux). Sessions can be listed,
reopened, renamed and deleted. Token usage is shown as returned by the API, or
"unknown" when absent. When context gets too large, old tool output is dropped
first and a notice is posted in the transcript.

## Skills

The Skills page discovers skills in GitHub repositories and installs validated
`SKILL.md` folders into the user data directory. Built-in skills are synced in
the background on startup; the last successful local copy remains usable
offline. Automatic updates can be disabled in Settings.

The marketplace has Discover (browse repositories, search, filter by category,
install) and Installed (enable/disable, update, uninstall, view instructions,
details) tabs. Skill-to-skill dependencies (for example `grill-me` requires
`grilling`) are resolved, missing and circular dependencies are reported, and
the UI offers to install missing dependencies.

Only the compact name/description index is added to the agent context. The
agent loads a relevant skill's `SKILL.md` and referenced support files only
when needed. Skills are untrusted reference material, separate from executable
tools; downloaded scripts are never run automatically, and their metadata
cannot grant tool permissions.

The built-in starter skills installed on first run are every skill published in
`mattpocock/skills` (Matt Pocock), `frontend-design` (Anthropic) and the
Ponytail suite (Dietrich Gebert). Whole-repository defaults install every skill
the repository currently publishes and pick up newly published skills on later
syncs without a code change.

Skills that declare `disable-model-invocation: true` are user-invoked: the
agent does not load them on its own. Run one by typing `/skill-name` in the
composer (the `/` menu lists installed skills) or with the Use button on the
Skills page. The skill's `SKILL.md` is added to that request and to the
conversation history when it is replayed.

## Subagents

The main agent can delegate independent, parallelizable work to subagents with
the `delegate_task` tool. Each subagent runs on its own model and reasoning
configuration with an independent execution context and an explicitly granted
tool set, and returns a structured report. Monitoring is available through
`list_subagents`, `get_subagent_result`, `wait_for_subagent`, and
`cancel_subagent`.

The Subagents page in the sidebar lists active and finished subagents and the
model pool; subagent models and delegation defaults are configured in the model
pool and persist across restarts. Subagents reuse the existing agent loop and
tool registry; they never share the main conversation, never run destructive or
system-changing commands, and never read credentials. Reasoning effort is mapped
to each provider's supported parameters and is only sent when the provider
supports it. Usage is tracked per subagent and separately from the main agent.

## Safety

- Paths are resolved with `realpath`; anything outside the project folder
  (including `..` and symlink escapes) is rejected in Python.
- Reading `.env`, private keys and credential files requires approval.
- Model output and file contents are untrusted: a locally bundled Markdown
  renderer (marked) and DOMPurify sanitize all rendered HTML, a strict Content
  Security Policy is set, and no remote content is loaded.
- Downloaded skills are also untrusted. They cannot override application
  safety rules or grant tools; their scripts are stored as data and never
  executed automatically.
- The API key is never logged. No telemetry.

## Tests

```bash
.venv/bin/python -m pytest tests/
```

Tests cover path escape, denied approvals, `edit_file` with zero or two
matches, and Plan mode refusing write tools.

## Pre-flight check (streaming tool calls)Before building or using agent mode against a new provider, verify the default
model streams tool calls:

```bash
CAL_AI_HARNESS_API_KEY=<key> .venv/bin/python scripts/check_streaming_tools.py
```

If the model does not stream tool calls, agent mode will not work with it.

## Themes

Dark, Light, Beige and GitHub Dark, per `DESIGN.md`. The default follows the OS
(Light or Dark); Beige and GitHub Dark are manual choices in Settings.

## Context and skills

See [docs/context.md](docs/context.md) for progressive disclosure, how to organize skills, and how to inspect context usage.

## Uploaded files

See [docs/files.md](docs/files.md) for automatic document extraction, chunk retrieval, page inspection, and file settings.

## Conversations and workspaces

See [docs/conversations.md](docs/conversations.md) for general chat by default, optional project workspaces, explicit paths, and migration.
