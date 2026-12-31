# Progressive disclosure and filesystem context

The harness keeps the model's initial context small. The agent learns which
resources exist, then loads only the resources it needs, when it needs them.

## Three stages

1. **Discovery** (`ContextManager.discover` in `src/context.py`): builds a
   compact index with resource name, short description, type, filesystem
   location, activation criteria, and known supporting resources. It reads
   only metadata: the skill registry, file existence, a 256-byte heading peek,
   memory frontmatter, and the optional project manifest. It never reads full
   file bodies to build the index.
2. **Activation** (`context_load` or `skill_view`): loads the main instruction
   file for one resource. The model chooses based on descriptions and task
   context. One clearly relevant skill can also be auto-invoked (see below).
3. **Resource loading** (`context_read` or `skill_read_file`): reads one
   supporting file relative to the parent directory of the resource's main
   instruction file. Nested directories such as `references/nested/file.md`
   work. Scripts are never executed by loading; normal tool permissions apply.

## Automatic skill invocation

Skills are chosen by likely helpfulness without loading every full `SKILL.md`:

- Only the compact skill index (name and short description) stays in the
  system prompt.
- Before the first model call for a user request, `Agent._auto_invoke_skills_for`
  scores that index against the request text with `rank_skills` in
  `src/skills.py`. The score uses name matches (higher weight) and shared
  description words, ignoring common filler words.
- Only the single highest-scoring skill above a small threshold is considered.
  Disabled, unavailable, and `disable-model-invocation` skills are skipped.
- If the matching skill is small enough (at most `AUTO_SKILL_MAX_TOKENS`, 4000
  tokens), its `SKILL.md` is injected once as an untrusted reference block, and
  the activation is recorded in context statistics. If it is larger, only a
  short hint is added and the model can call `skill_view` if it wants the full
  text. Unrelated skills are never loaded.
- The model can still invoke any available skill itself with `skill_search`
  (natural-language ranking over compact metadata) then `skill_view`.
- One or more leading `/skill-name` tokens in a prompt are expanded together
  in order (for example `/coding /research compare these libraries`). Repeated
  names are loaded once. A token after the valid leading skills that is not a
  valid skill stays in the user request. The expanded message already carries
  the skill texts, so automatic invocation is skipped for that request.
  Auto-invocation applies to the main agent and subagents.
- Settings has an **Auto-invoke the most helpful skill for a request** toggle
  (`auto_invoke_skills`, default on). The `skill_auto_invoked` event reports
  the skill, score, status, and token count.

## Resource types and precedence

| Type | Location | Notes |
| --- | --- | --- |
| User instructions | `<data-dir>/instructions/USER.md`, `AGENTS.md` | Lowest instruction precedence (10). |
| Project instructions | `AGENTS.md`, `CLAUDE.md`, `CALAI.md`, `.calai/instructions.md` in the project root | Precedence 20. |
| Manifest resources | `.calai/context.json` entries (`reference`, `template`, `example`, `working_file`) | Precedence 30; use for subdirectory rules and documents. |
| Skills | `<data-dir>/skills/<name>/SKILL.md` with `references/`, `examples/`, `scripts/`, etc. | Untrusted reference material. Existing Agent Skills layout works unchanged. |
| Core memory | `<data-dir>/memory/core.md` | Loaded at initialization, capped at 4000 characters. |
| Retrieved memory | `<data-dir>/memory/entries/*.md` | Indexed by frontmatter, loaded on demand. |
| Long-term records | `<data-dir>/memory/longterm/*.md` | Indexed by frontmatter, loaded on demand. |

More specific applicable project instructions override general project
instructions for conflicting project rules. Global safety rules, approval
requirements, and tool permissions always stay in the system prompt and take
precedence over every resource.

## Project manifest

`.calai/context.json` is optional:

```json
{
  "resources": [
    {
      "id": "docs:architecture",
      "name": "Architecture",
      "description": "System design notes",
      "type": "reference",
      "path": "docs/architecture.md",
      "activation": "Load when changing system design.",
      "supporting": ["adr/001.md"]
    }
  ]
}
```

Paths must be relative and stay inside the project. Symlinks and
credential-looking files (`.env`, keys, secrets) are rejected. A missing or
malformed manifest is reported in `index_errors` and skipped without failing
the run.

## Creating and organizing skills

Skills keep the standard Agent Skills format:

```text
skills/
  coding/
    SKILL.md
    references/
      architecture.md
      testing.md
    examples/
      implementation.md
    scripts/
```

`SKILL.md` starts with YAML frontmatter (`name`, `description`, optional
`allowed-tools`, `disable-model-invocation`, `license`). The description is the
activation clue shown in the index. Keep it specific. Put long details in
`references/`, examples in `examples/`, and scripts in `scripts/`. Scripts run
only through the normal authorized `run_command` tool and approval rules.

`allowed-tools` in a skill is metadata only. It never grants permissions.

## Memory disclosure

- **Core memory** is small and always included.
- **Retrieved memory** and **long-term records** are listed by name and
  description only. They load through `context_load`.
- Memory lives under the application data directory, not the project, and
  keeps the existing privacy rules: credential-looking files are skipped and
  symlinks are rejected.
- Keep task-specific notes separate from persistent memory.

## Subagents

Each subagent gets its own compact context manager and prompt: task,
concise operating rules, core memory, compact project/skill/memory index, its
authorized tools, and optional delegated context. It does not get the main
agent's conversation or full skill bodies. It can activate skills and
references with the read-only context and skill tools; write and command tools
still follow the subagent allowlist. Subagent reports include summary,
findings, completed work, decisions, remaining work, file changes, references,
limitations, and errors. Models can still be selected per subagent.

## Tool documentation

Tool schemas stay exact and small. Detailed guidance lives in
`context.TOOL_DOCS` and loads with `tool_docs(name)` only for tools available
in the current mode/allowlist. Loading documentation never makes a tool
executable or changes permissions.

## Context accounting and inspection

Statistics use a documented estimate of about four characters per token (no
provider tokenizer). They are for insight, not hard limits.

Inspect them by:

- Asking the agent to call `context_report`.
- Calling `BRIDGE.context_stats()` from the app bridge (`get_state` also
  returns `context_stats`).
- Opening the subagents popover; it shows estimated context tokens, deferred
  savings, and active resource count.

Tracked categories: core system, core memory, skill metadata, activated
resources, loaded references, tool definitions, conversation history, and tool
results. The report also lists deferred-loading savings, most activated
skills, largest loaded resources, repeated loads, cache hits, invalidations,
and index errors.

## Lifecycle

- Loaded content is cached by resource and path with an mtime/size
  fingerprint. A changed file reloads and injects updated content once.
- Re-activating an unchanged resource returns `already_loaded` and does not
  inject it again.
- `context_unload` removes that resource's context block from future requests
  in the run.
- History compression drops old tool output first and keeps the system
  prompt, core memory, activated skill/context blocks, and context tool
  results.
