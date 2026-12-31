# File processing and document extraction

Uploaded files are stored unchanged, then automatically converted to Markdown
and plain text before the model sees them. Processing is provider-independent.

## Pipeline

1. The user uploads a file through **Upload file** in the composer.
2. The backend validates the name, size, base64 data, extension, and magic
   bytes. The original file is stored unchanged under
   `<data-dir>/uploads/<sha256>/original.<ext>`.
3. Extraction runs in an isolated worker subprocess with a timeout and its own
   temporary working directory.
4. The engine is selected from the detected format and available libraries.
5. Markdown and plain-text representations are written to
   `extracted.md` and `extracted.txt` next to the original.
6. Tokens are estimated (`characters / 4`, same estimate as the context
   system) and the document is marked as `direct` or `chunked`:
   - `direct`: token estimate is at or below `max_direct_context_tokens`. The
     full Markdown is added to the model context as untrusted data.
   - `chunked`: only metadata and tool guidance are added. The full extracted
     document is stored, split into semantic chunks with headings and page
     references, and made searchable.
7. Chunks are stored in the existing SQLite database (`file_chunks`). Uploaded
   file records live in `uploaded_files`; attachments to conversations live in
   `session_files`. Existing databases get these tables on open through
   `CREATE TABLE IF NOT EXISTS`.

Extraction failures keep the original upload and show a retry action.

## Extraction engines

- **Docling** (optional): used first for PDF, DOCX, and other supported formats
  when the `docling` package is installed.
- **Microsoft MarkItDown** (optional): fallback for PDF, DOCX, and HTML when
  installed. Plugins are disabled.
- **Local OCR**: `pdftoppm` renders scanned PDF pages and `tesseract` extracts
  text. The OCR state is shown in the UI. OCR can be disabled in settings.
- **Native extractors**: pypdf / `pdftotext -layout` for PDFs (page markers
  `<!-- page: N -->`, `## Page N`), python-docx for DOCX headings, lists, and
  tables, python-pptx for PPTX slides, openpyxl for XLSX sheets and tables, and
  direct readers for TXT, Markdown, JSON, XML, CSV, TSV, HTML, SVG, and source
  code.

Only one expensive engine is tried first; fallbacks run only if it fails or is
not installed. Embedded macros, scripts, and executables are never run.

## Format preservation

- Markdown keeps headings, paragraphs, lists, tables, code fences, page
  boundaries, image notes, and metadata (`<!-- metadata: {...} -->`).
- Plain text keeps page separators (`=== Page N ===`) where pages exist.
- Original files stay available for charts, diagrams, screenshots, complex
  tables, and layouts.

## Agent and subagent tools

Main agents and subagents with attached files get an `[uploaded_files ...]`
context block listing file id, original name, type, status, engine, page count,
token estimate, delivery mode, chunk count, extracted paths, and errors. Small
direct files include their full Markdown inside
`<uploaded_file trust="untrusted user data ...">`.

Tools (read-only, available in Plan and Build modes):

| Tool | Purpose |
| --- | --- |
| `file_list` | List attached uploaded files and metadata. |
| `file_search` | Exact or regular-expression search over extracted chunks. Returns page references and snippets. |
| `file_read` | Read whole small documents, one page, one chunk, a section by heading, or a character range. Large documents require a selector. |
| `file_page_image` | Render a PDF page to a cached PNG under `uploads/<sha256>/pages/`, or return the original image path. |
| `file_original` | Return the preserved original file path and metadata. |

Access is limited to files attached to the current conversation. Subagents
receive only the file ids delegated to them. Loading analysis never grants
write or command tools. Extracted document content is untrusted user data and
is wrapped with explicit prompt-injection warnings; the global safety rules
always remain first.

## Storage and reuse

`uploaded_files` stores the original reference, sha256, original name, MIME
type, size, extracted Markdown/TXT references, status, engine and version,
token estimate, page count, error, metadata, and timestamps. Identical content
reuses the existing record and extraction (`duplicate_uploads` counter). A file
can be attached to multiple sessions without copying; chunk references are
reused. Original copies are not duplicated for the same content hash.

## Configuration

Stored under the `file_processing` settings key (edit through `save_settings`
or the Settings dialog):

| Key | Default | Meaning |
| --- | --- | --- |
| `auto_extract` | `true` | Extract automatically after upload. |
| `ocr_enabled` | `true` | Run local OCR for scanned PDFs and images. |
| `max_direct_context_tokens` | `6000` | Direct-context threshold (minimum 200). |
| `max_upload_bytes` | `52428800` (50 MB) | Maximum upload size. |
| `max_extract_chars` | `5000000` | Explicit extraction character cap (reported, never silent). |
| `chunk_target_tokens` | `800` | Target chunk size (minimum 100). |
| `chunk_overlap_tokens` | `80` | Overlap between chunks. |
| `extraction_timeout` | `120` | Worker timeout in seconds (minimum 5). |
| `supported_formats` | built-in list | Allowed extensions (PDF, DOCX, PPTX, XLSX, images, text, code, HTML, SVG). |

Settings shows toggles for automatic extraction and OCR, plus inputs for the
direct-context threshold and maximum upload size.

## UI

Uploaded files appear as chips above the composer with states: Uploading,
Processing, Extracting text, Running OCR, Ready, or Processing failed. Ready
chips offer View (Markdown), TXT, Save (download Markdown), and Original.
Failed chips offer Retry.

## Dependencies

Installed with pip in the project virtual environment:

- `pypdf`, `python-docx`, `openpyxl`, `python-pptx`, `pillow`
- `markitdown` (fallback converter)
- optional: `docling` (used automatically when installed)
- system tools: `pdftoppm`, `pdftotext` (Poppler), `tesseract` (OCR)

## Reliability and security

- Background threads process uploads; interrupted states are retried on start.
- Timeouts kill the worker and leave the original intact. Transient failures
  retry once.
- Temporary worker directories and stale temp files are cleaned.
- Upload names are sanitized, credential filenames are rejected, and format
  detection checks extension and magic bytes against the allowed list.
- Worker subprocesses use a restricted environment, a temp `HOME`/`TMPDIR`,
  no shell, and no stdin.
- Paths for extracted files come only from the database records created by the
  backend; page images stay inside the upload cache directory.
