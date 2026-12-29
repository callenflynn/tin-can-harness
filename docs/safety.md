# Safety

Safety rules (enforced in Python, never only in JavaScript):

- Paths are resolved with `realpath`; anything outside the project folder is rejected, including `..`, absolute paths, and symlink escapes.
- Reading `.env`, private keys, and credential files requires approval.
- `write_file`, `edit_file`, and `run_command` show a diff / exact command and wait for Allow or Deny. An approved shell command is **not sandboxed** — this is stated in the approval dialog.
- Model output and file contents are untrusted: rendered through a bundled Markdown renderer + DOMPurify, strict Content Security Policy, no remote content loaded.
- The API key is never logged. No telemetry.
