# Architecture

High-level layout of the Python source in `src/`.

- `app.py` — pywebview window, JS bridge, first-run flow (API key → keyring or memory → project folder), session and settings wiring.
- `api.py` — httpx client for the OpenAI-compatible provider: `GET /models`, streaming `POST /chat/completions` with tool calls, 401/403/429/network errors, 429 retried at most twice with backoff.
- `agent.py` — agent loop: stream model reply, run requested tools, return results, repeat until no tool calls. Stops after 25 steps and asks to continue. Stop cancels the request and any running process.
- `skills.py` — GitHub-backed Agent Skills discovery, validation, persistent cache, dependency resolution and reporting, and atomic updates. Skill-reading tools are separate from executable project tools; only compact metadata is loaded into the agent context, and full instructions are loaded on demand via `skill_view` / `skill_read_file`. Installed skills live under `data/skills/<name>/` with per-skill metadata (repo, commit, license, checksum, enable state, update history) in `data/registry.json`, kept separate from the skill files.
- `subagents.py` — multi-model subagent orchestration. The main agent delegates independent work via `delegate_task`; each subagent runs on its own model/provider/reasoning configuration with an isolated context and an explicitly granted tool set, reusing the existing agent loop and tool registry. The model pool and delegation defaults persist in settings (API keys stay in the keyring); subagents cannot override the security policy and never run destructive commands.
- `tools.py` — filesystem and shell tools. `realpath` resolution rejects anything outside the project folder (`..`, absolute paths, symlink escapes). `edit_file` requires exactly one match. `write_file`/`edit_file`/`run_command` require approval.
- `store.py` — SQLite session store (messages, tool calls, token usage) under the user data folder, plus JSON settings.
- `ui/` — plain HTML/CSS/JS UI. Bundled `marked` and `DOMPurify`; strict CSP; no remote content.

## Progressive disclosure and context resources

`src/context.py` builds a compact discovery index at initialization from
metadata only: skills, user and project instructions, manifest resources,
and memory files. Full contents load on activation (`context_load`,
`skill_view`), and individual supporting files load with `context_read` or
`skill_read_file`. The system prompt keeps the global safety rules first and
adds the compact index plus small core memory. Subagents get their own
compact index and authorized tools, never the main conversation.

See [context.md](context.md) for the full design, skill layout, manifest
format, and context statistics.

## Uploaded file processing

Uploads are stored unchanged under the application data directory, extracted in
an isolated worker subprocess, and converted to Markdown and plain text.
Small documents are attached directly to the agent context; large documents
are chunked and searched with `file_*` tools. Records, chunks, and session
attachments use the existing SQLite store (`uploaded_files`, `file_chunks`,
`session_files`). Subagents receive only delegated file ids. See
[files.md](files.md) for the pipeline, engines, tools, settings, and security
rules.

## Conversations and optional workspaces

Conversations are conversation-first: `sessions.workspace_id` is nullable and
`conversation_mode` defaults to `general`. Optional workspaces live in the
`workspaces` table; project conversations link to one workspace and pass its
folder to the agent. General conversations pass no folder: chat answers stay in
the conversation, explicit user paths still work, and relative filesystem
paths return a clear error. Subagent prompts and tools follow the same rules.
See [conversations.md](conversations.md) for migration, API, UI, and behavior.
