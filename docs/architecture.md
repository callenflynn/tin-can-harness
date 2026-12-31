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
