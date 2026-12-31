# Conversations and optional workspaces

Cal AI is conversation-first. A new conversation is a **general conversation**
unless the user attaches a workspace. General conversations work like a fresh
chat: they need no folder, and normal answers stay in the conversation.

## Data model and migration

The existing SQLite store is extended without removing existing data:

- `workspaces(id, name, root_path, created_at, updated_at)` stores optional
  project folders. `root_path` is normalized and unique.
- `sessions` gains `workspace_id` (nullable) and `conversation_mode`
  (`general` or `project`, default `general`). The existing `project_folder`
  and agent `mode` (`Plan`/`Act`) columns remain for compatibility.
- Existing databases get the new columns and table through additive migration
  on open (`ALTER TABLE ... ADD COLUMN` / `CREATE TABLE IF NOT EXISTS`).
- Every legacy session with a non-empty `project_folder` gets a workspace record
  and `workspace_id`; its history is unchanged. Legacy sessions without a folder
  become general conversations. Re-opening the database is idempotent.

One workspace can be shared by many conversations. Removing a workspace keeps
its conversations and turns them into general conversations.

## Backend interface

`Store` methods:

- `create_workspace(name, root_path, create_dir=False)` creates or links a
  workspace. Missing folders are rejected unless `create_dir=True`; the same
  folder reuses the existing workspace.
- `list_workspaces()`, `get_workspace(id)`, `delete_workspace(id)`.
- `create_session(..., workspace_id=None, conversation_mode=None)` defaults to
  general. Passing a folder or a workspace creates a project conversation.
- `set_session_workspace(session_id, workspace_id_or_none)` attaches, changes,
  or removes a workspace on an existing conversation.
- `list_sessions()` and `get_session()` include workspace fields and workspace
  name/root path.

`Bridge` methods:

- `workspaces_list()`, `create_workspace(name, path, create_dir)`,
  `delete_workspace(id)`, `select_folder()`.
- `set_workspace(id)` attaches to the active conversation, or selects the
  workspace for the next conversation when no conversation is active. `None`
  switches to general chat.
- `new_session(name, workspace_id, conversation_mode)` defaults to general;
  `clear_session()` starts the next conversation in general mode.
- `send_message(text, file_ids, workspace_id)` no longer requires a folder.
- `get_state()` adds `workspaces`, `current_workspace_id`, `workspace_name`, and
  `conversation_mode`; `needs_folder` stays false.
- Existing `set_project_folder(path)` still works as a legacy helper: it links
  the folder as a workspace and attaches it.

## Agent instructions and tool behavior

Both the main system prompts and Plan-mode/subagent prompts now say:

1. Chat responses are the default.
2. Generating content does not imply creating a file.
3. Filesystem access is optional and contextual.
4. An attached workspace is the default working directory for relative paths
   and new project files.
5. Explicit user paths (absolute or `~/...`) override workspace defaults.
6. General conversations assume no working directory.
7. The agent must not invent a destination; if unclear, it asks the user.
8. Files are created only when requested or clearly needed.
9. Tool permissions and approval requirements stay enforced.
10. Missing or inaccessible paths are reported clearly.

Tool implementation in `src/tools.py`:

- Relative paths in a project conversation stay confined to the workspace.
- Explicit absolute/`~/` paths work in both project and general conversations.
- In a general conversation, relative paths return a clear "No workspace is
  attached" error.
- A missing or inaccessible workspace folder returns a clear error.
- `run_command` runs in the workspace when attached; otherwise it uses the home
  directory and the agent is told to use explicit paths. It stays unsandboxed
  and keeps existing approval rules and destructive-command checks.

## Interface

- New session and first launch open directly into general chat with a welcome
  screen and starter prompts. No folder is required.
- The sidebar button shows **General chat** or the attached workspace name with
  git branch. Clicking it opens the workspace dialog.
- The workspace dialog lists existing workspaces, shows when a folder is
  missing, allows switching to general chat, and can create or link a workspace
  by name and path, with an optional "create folder" checkbox and a folder
  browser.
- Session rows show a **General** or **Project** badge. The status/Agents panel
  also shows the active conversation type.
- The right inspector explains that a workspace is needed for project files or
  git diff in general conversations.

## Limitations

- A general `run_command` uses the home directory as its shell start folder;
  relative paths in commands are not rewritten.
- Explicit absolute paths given to tools are accepted in any conversation once
  the model uses them, because there is no separate per-message path grant store.
  The prompt rules and approval policy still govern this behavior.
- The new workspace dialog and badges were syntax-checked but not visually
  reviewed in a browser.
