"""Native file processing and document extraction.

The pipeline is: store the original upload, detect its format, select an
extraction engine, extract text/markdown/metadata, write Markdown and plain
text representations, estimate tokens, chunk large documents, and store
searchable chunk records in the existing SQLite store.

Extraction engines:
- Docling (optional, preferred when installed).
- Microsoft MarkItDown (optional, fallback).
- Local OCR with Tesseract + pdftoppm for scanned PDFs and images.
- Native extractors: pypdf/pdftotext, python-docx, python-pptx, openpyxl,
  and direct text handling for text formats.

Extraction runs in an isolated worker subprocess with a timeout. Embedded
scripts, macros, and executables are never run. Extracted text is untrusted
user data and must never be treated as system instructions.
"""

from __future__ import annotations

import base64
import contextlib
import csv
import hashlib
import html
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import uuid
from contextlib import contextmanager
from pathlib import Path, PurePosixPath

sys.path.insert(0, str(Path(__file__).resolve().parent))

from context import estimate_tokens
from tools import is_credential_file  # noqa: F401  (kept for upload safety helpers)

MAX_EXTRACT_CHARS_DEFAULT = 5_000_000

DEFAULT_CONFIG = {
    "auto_extract": True,
    "ocr_enabled": True,
    "max_direct_context_tokens": 6000,
    "max_upload_bytes": 50 * 1024 * 1024,
    "max_extract_chars": MAX_EXTRACT_CHARS_DEFAULT,
    "chunk_target_tokens": 800,
    "chunk_overlap_tokens": 80,
    "extraction_timeout": 120,
    "supported_formats": [
        "txt", "md", "markdown", "json", "xml", "csv", "tsv", "html", "htm",
        "pdf", "docx", "pptx", "xlsx", "png", "jpg", "jpeg", "tiff", "tif", "svg",
        "bmp", "webp", "yaml", "yml", "py", "js", "ts", "jsx", "tsx", "css",
        "sql", "sh", "java", "c", "cpp", "go", "rs", "rb", "php", "ini",
        "toml", "log", "rtf",
    ],
}

# Source/text extensions mapped to a fenced code language (or None for prose).
TEXT_FORMATS = {
    "txt": "text", "md": "markdown", "markdown": "markdown", "json": "json",
    "xml": "xml", "csv": "csv", "tsv": "tsv", "html": "html", "htm": "html",
    "yaml": "yaml", "yml": "yaml", "py": "python", "js": "javascript",
    "ts": "typescript", "jsx": "jsx", "tsx": "tsx", "css": "css",
    "sql": "sql", "sh": "bash", "java": "java", "c": "c", "cpp": "cpp",
    "go": "go", "rs": "rust", "rb": "ruby", "php": "php", "ini": "ini",
    "toml": "toml", "log": "text", "rtf": "rtf",
}
IMAGE_FORMATS = {"png", "jpg", "jpeg", "tiff", "tif", "bmp", "webp"}
CODE_FORMATS = {
    "py", "js", "ts", "jsx", "tsx", "css", "sql", "sh", "java", "c", "cpp",
    "go", "rs", "rb", "php", "ini", "toml", "yaml", "yml", "xml", "json",
}
MIME_BY_EXT = {
    "pdf": "application/pdf",
    "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "html": "text/html", "htm": "text/html",
    "png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg",
    "tiff": "image/tiff", "tif": "image/tiff", "bmp": "image/bmp",
    "webp": "image/webp",
    "txt": "text/plain", "md": "text/markdown", "csv": "text/csv",
    "tsv": "text/tab-separated-values", "json": "application/json",
    "xml": "application/xml",
}


class FileProcessingError(Exception):
    """An upload or extraction error with a user-readable message."""


def load_config(store=None, override: dict | None = None) -> dict:
    config = dict(DEFAULT_CONFIG)
    raw = None
    if store is not None:
        try:
            raw = store.get("file_processing")
        except Exception:
            raw = None
    if isinstance(raw, dict):
        config.update({k: v for k, v in raw.items() if v is not None})
    if isinstance(override, dict):
        config.update({k: v for k, v in override.items() if v is not None})
    # Normalize and clamp to safe values.
    config["auto_extract"] = bool(config.get("auto_extract", True))
    config["ocr_enabled"] = bool(config.get("ocr_enabled", True))
    for key, default, minimum in (
        ("max_direct_context_tokens", 6000, 200),
        ("max_upload_bytes", 50 * 1024 * 1024, 1024),
        ("max_extract_chars", MAX_EXTRACT_CHARS_DEFAULT, 1000),
        ("chunk_target_tokens", 800, 100),
        ("chunk_overlap_tokens", 80, 0),
        ("extraction_timeout", 120, 5),
    ):
        try:
            value = int(config.get(key, default))
        except (TypeError, ValueError):
            value = default
        config[key] = max(minimum, value)
    formats = config.get("supported_formats")
    if isinstance(formats, str):
        formats = [item.strip() for item in formats.split(",")]
    if not isinstance(formats, list) or not formats:
        formats = list(DEFAULT_CONFIG["supported_formats"])
    config["supported_formats"] = sorted({str(item).lower().lstrip(".") for item in formats if str(item).strip()})
    return config


def _extension(name: str) -> str:
    suffix = PurePosixPath(str(name or "")).suffix.lower().lstrip(".")
    return suffix


def _sniff_mime(path: Path) -> str:
    try:
        head = path.read_bytes()[:16]
    except OSError:
        return ""
    if head.startswith(b"%PDF-"):
        return "application/pdf"
    if head.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if head.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if head.startswith((b"GIF87a", b"GIF89a")):
        return "image/gif"
    if head.startswith(b"II*\x00") or head.startswith(b"MM\x00*"):
        return "image/tiff"
    if head.startswith(b"BM"):
        return "image/bmp"
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "image/webp"
    if head.startswith(b"PK\x03\x04"):
        return "application/zip"
    stripped = head.lstrip().lower()
    if stripped.startswith((b"<!doctype html", b"<html")):
        return "text/html"
    return ""


def detect_format(path: Path, original_name: str, supported_formats: list[str] | None = None) -> dict:
    """Detect the file format from the extension plus magic-byte sniffing."""
    allowed = set(supported_formats or DEFAULT_CONFIG["supported_formats"])
    ext = _extension(original_name)
    if not ext and not str(path.name).startswith(".upload-"):
        ext = _extension(path.name)
    sniffed = _sniff_mime(path)
    kind = None
    mime = ""
    if sniffed == "application/pdf" or ext == "pdf":
        kind, mime = "pdf", "application/pdf"
    elif sniffed.startswith("image/") or ext in IMAGE_FORMATS:
        kind = "image"
        mime = sniffed if sniffed.startswith("image/") else MIME_BY_EXT.get(ext, "image/*")
        if ext == "webp" or mime == "image/webp":
            ext = ext or "webp"
    elif sniffed == "application/zip" or ext in ("docx", "xlsx", "pptx"):
        # OOXML containers are ZIP archives; verify the internal marker when
        # the extension is absent or wrong.
        detected = _detect_ooxml(path)
        if detected:
            kind, ext = detected, detected
            mime = MIME_BY_EXT[detected]
        elif ext in ("docx", "xlsx", "pptx"):
            kind, mime = ext, MIME_BY_EXT[ext]
    elif sniffed == "text/html" or ext in ("html", "htm"):
        kind, ext, mime = "html", "html", "text/html"
    elif ext == "svg":
        kind, ext, mime = "text", "svg", "image/svg+xml"
    elif ext in TEXT_FORMATS:
        kind, mime = "text", MIME_BY_EXT.get(ext, "text/plain")
    if kind is None:
        raise FileProcessingError(f"Unsupported file type: .{ext or 'unknown'}")
    if ext and ext not in allowed:
        raise FileProcessingError(f"File format .{ext} is not in the supported formats list.")
    if kind == "image" and ext == "gif":
        raise FileProcessingError("GIF images are not in the supported formats list.")
    return {"kind": kind, "extension": ext or kind, "mime": mime or "application/octet-stream"}


def _detect_ooxml(path: Path) -> str | None:
    try:
        import zipfile
        with zipfile.ZipFile(path) as archive:
            names = set(archive.namelist())
        if "word/document.xml" in names:
            return "docx"
        if "xl/workbook.xml" in names:
            return "xlsx"
        if "ppt/presentation.xml" in names:
            return "pptx"
    except Exception:
        return None
    return None


# ---------------------------------------------------------------------------
# Upload storage (original is always preserved)

def sanitize_filename(name: str) -> str:
    """Return a safe basename for display and storage metadata."""
    raw = str(name or "").replace("\\", "/").split("/")[-1].strip()
    raw = raw.replace("\x00", "")
    raw = re.sub(r"[\r\n\t]", " ", raw).strip(" .")
    if not raw:
        raw = "upload"
    if len(raw) > 180:
        ext = Path(raw).suffix[:16]
        raw = raw[: 180 - len(ext)] + ext
    return raw


def uploads_root_for(data_dir) -> Path:
    return Path(data_dir) / "uploads"


def _sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def save_upload(store, uploads_root: Path, original_name: str, data: bytes,
                config: dict | None = None) -> dict:
    """Validate and store an uploaded file. Reuses identical content."""
    config = load_config(store, config)
    if not isinstance(data, (bytes, bytearray)):
        raise FileProcessingError("Upload data must be bytes.")
    data = bytes(data)
    if not data:
        raise FileProcessingError("Uploaded file is empty.")
    if len(data) > config["max_upload_bytes"]:
        raise FileProcessingError(
            f"File is too large ({len(data)} bytes). Limit is {config['max_upload_bytes']} bytes."
        )
    raw_name = str(original_name or "").replace("\\", "/").split("/")[-1].strip()
    if raw_name.lower() in (".env",) or raw_name.lower().startswith(".env."):
        raise FileProcessingError("Credential files cannot be uploaded as documents.")
    name = sanitize_filename(original_name)
    sha = _sha256_bytes(data)
    existing = store.find_uploaded_file_by_sha(sha)
    if existing:
        existing_path = Path(existing.get("original_path") or "")
        if existing_path.is_file():
            meta = dict(existing.get("meta") or {})
            meta["duplicate_uploads"] = int(meta.get("duplicate_uploads", 0)) + 1
            store.update_uploaded_file(existing["file_id"], meta=meta)
            existing["meta"] = meta
            existing["duplicate"] = True
            return existing

    uploads_root.mkdir(parents=True, exist_ok=True)
    # Validate format before storing (stored bytes unchanged).
    file_id = uuid.uuid4().hex
    directory = uploads_root / sha
    directory.mkdir(parents=True, exist_ok=True)
    ext = _extension(name)
    # Store the original bytes without modification. If a directory with the
    # same hash exists from a failed upload, keep it and reuse the original.
    original = directory / ("original" + (("." + ext) if ext else ""))
    if not original.exists():
        tmp = directory / f".upload-{file_id}.tmp"
        try:
            tmp.write_bytes(data)
            detect_format(tmp, name, config["supported_formats"])
            os.replace(tmp, original)
        except Exception:
            with contextlib.suppress(OSError):
                tmp.unlink()
            raise
    else:
        detect_format(original, name, config["supported_formats"])
    fmt = detect_format(original, name, config["supported_formats"])
    try:
        record = store.create_uploaded_file(
            file_id, sha, name, fmt["mime"], len(data),
            original_path=str(original),
            status="processing" if config["auto_extract"] else "ready",
            meta={
                "kind": fmt["kind"], "extension": fmt["extension"],
                "duplicate_uploads": 0, "delivery": "chunked",
            },
        )
    except Exception:
        # Do not leave an unreferenced copy if the DB insert fails.
        if not store.get_uploaded_file(file_id):
            with contextlib.suppress(OSError):
                shutil.rmtree(directory, ignore_errors=False)
        raise
    return record


# ---------------------------------------------------------------------------
# Text helpers

def _read_text_file(path: Path, cap: int) -> str:
    raw = path.read_bytes()[: cap + 1]
    truncated = len(raw) > cap
    text = raw[:cap].decode("utf-8", errors="replace")
    if truncated:
        text += "\n[document truncated at extraction limit]"
    return text


def _csv_to_markdown(text: str, delimiter: str = ",") -> tuple[str, str]:
    rows = list(csv.reader(io.StringIO(text), delimiter=delimiter))
    if not rows:
        return "", ""
    width = max(len(row) for row in rows)
    rows = [row + [""] * (width - len(row)) for row in rows]
    def cell(value: str) -> str:
        return str(value).replace("|", "\\|").replace("\n", " ").strip()
    lines = ["| " + " | ".join(cell(c) for c in rows[0]) + " |",
             "| " + " | ".join("---" for _ in rows[0]) + " |"]
    for row in rows[1:]:
        lines.append("| " + " | ".join(cell(c) for c in row) + " |")
    plain = "\n".join("\t".join(row) for row in rows)
    return "\n".join(lines), plain


def _html_to_markdown(text: str) -> tuple[str, str]:
    from html.parser import HTMLParser

    class Converter(HTMLParser):
        def __init__(self):
            super().__init__(convert_charrefs=True)
            self.md: list[str] = []
            self.plain: list[str] = []
            self.stack: list[str] = []
            self.table_rows: list[list[str]] = []
            self.table_cell: list[str] | None = None

        def handle_starttag(self, tag, attrs):
            self.stack.append(tag)
            if tag in ("h1", "h2", "h3", "h4", "h5", "h6"):
                self.md.append("\n\n" + "#" * int(tag[1]) + " ")
            elif tag == "p":
                self.md.append("\n\n")
            elif tag == "li":
                self.md.append("\n- ")
            elif tag == "br":
                self.md.append("  \n")
            elif tag == "tr":
                self.table_rows.append([])
            elif tag in ("td", "th"):
                self.table_cell = []

        def handle_endtag(self, tag):
            if tag in ("h1", "h2", "h3", "h4", "h5", "h6", "p", "li"):
                self.md.append("\n")
            elif tag in ("td", "th"):
                if self.table_cell is not None and self.table_rows:
                    self.table_rows[-1].append(" ".join("".join(self.table_cell).split()))
                self.table_cell = None
            elif tag == "table":
                if self.table_rows:
                    width = max(len(row) for row in self.table_rows)
                    rows = [row + [""] * (width - len(row)) for row in self.table_rows]
                    self.md.append("\n\n| " + " | ".join(rows[0]) + " |\n")
                    self.md.append("| " + " | ".join("---" for _ in rows[0]) + " |\n")
                    for row in rows[1:]:
                        self.md.append("| " + " | ".join(row) + " |\n")
                    self.table_rows = []
                self.md.append("\n")
            elif tag == "a":
                self.md.append(" ")
            if self.stack:
                self.stack.pop()

        def handle_data(self, data):
            if self.table_cell is not None:
                self.table_cell.append(data)
                self.plain.append(data)
                return
            text = data
            self.md.append(text)
            if "script" not in self.stack and "style" not in self.stack:
                self.plain.append(text)

    parser = Converter()
    try:
        parser.feed(text)
    except Exception:
        pass
    lines = []
    for line in "".join(parser.md).splitlines():
        lines.append(line.rstrip())
    markdown = re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip()
    plain = re.sub(r"\n{3,}", "\n\n", "".join(parser.plain)).strip()
    return markdown, plain


def _strip_markdown(md: str) -> str:
    text = re.sub(r"<!--.*?-->", "", md, flags=re.S)
    text = re.sub(r"```[^\n]*\n?", "", text)
    lines = []
    for line in text.splitlines():
        line = re.sub(r"^#{1,6}\s+", "", line)
        line = re.sub(r"^\s*[-*+]\s+", "", line)
        if re.match(r"^\s*\|?\s*:?-{3,}", line):
            continue
        line = line.replace("|", " ").strip()
        lines.append(line)
    return re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip()


def _text_to_markdown(text: str) -> str:
    """Convert layout text with column-aligned tables into readable markdown."""
    lines = text.splitlines()
    out = []
    block: list[str] = []

    def flush_block():
        if not block:
            return
        # Detect a simple column table: two or more lines with 2+ columns separated by 2+ spaces.
        split_rows = [re.split(r"\s{2,}", line.strip()) for line in block if line.strip()]
        if len(split_rows) >= 2 and all(len(row) >= 2 for row in split_rows):
            width = max(len(row) for row in split_rows)
            rows = [row + [""] * (width - len(row)) for row in split_rows]
            out.append("| " + " | ".join(rows[0]) + " |")
            out.append("| " + " | ".join("---" for _ in rows[0]) + " |")
            for row in rows[1:]:
                out.append("| " + " | ".join(row) + " |")
            out.append("")
        else:
            out.append(" ".join(line.strip() for line in block))
            out.append("")
        block.clear()

    for line in lines:
        if not line.strip():
            flush_block()
            continue
        if line.lstrip().startswith(("#", "-", "*", ">", "```")) or re.match(r"^\s*\d+\.\s", line):
            flush_block()
            out.append(line.rstrip())
            out.append("")
            continue
        block.append(line)
    flush_block()
    result = "\n".join(out).strip()
    return re.sub(r"\n{3,}", "\n\n", result)


# ---------------------------------------------------------------------------
# Engine adapters

def _engine_version(module_name: str) -> str:
    try:
        module = __import__(module_name)
        return str(getattr(module, "__version__", "unknown"))
    except Exception:
        return "unknown"


def _run_command(args: list[str], timeout: float = 60) -> subprocess.CompletedProcess:
    return subprocess.run(
        args, capture_output=True, text=True, timeout=timeout,
        stdin=subprocess.DEVNULL, check=False,
    )


def _markitdown_convert(path: Path, timeout: float) -> str:
    from markitdown import MarkItDown
    converter = MarkItDown(enable_plugins=False)
    result = converter.convert(str(path))
    return getattr(result, "text_content", None) or getattr(result, "markdown", "") or ""


def _docling_convert(path: Path) -> str:
    from docling.document_converter import DocumentConverter
    converter = DocumentConverter()
    result = converter.convert(str(path))
    document = result.document
    if hasattr(document, "export_to_markdown"):
        return document.export_to_markdown()
    return str(document)


def _ocr_image(image_path: Path, timeout: float, lang: str = "eng") -> str:
    if shutil.which("tesseract") is None:
        return ""
    try:
        done = _run_command(["tesseract", str(image_path), "stdout", "-l", lang], timeout=timeout)
        if done.returncode == 0:
            return (done.stdout or "").strip()
    except Exception:
        pass
    return ""


def _ocr_progress():
    try:
        progress_path = os.environ.get("CAL_PROGRESS_PATH")
        if progress_path:
            Path(progress_path).write_text("ocr", encoding="utf-8")
    except Exception:
        pass


def _render_pdf_page(pdf_path: Path, page: int, out_prefix: Path, timeout: float) -> Path | None:
    if shutil.which("pdftoppm") is None:
        return None
    try:
        done = _run_command(
            ["pdftoppm", "-f", str(page), "-l", str(page), "-r", "150", "-png", "-singlefile",
             str(pdf_path), str(out_prefix)],
            timeout=timeout,
        )
        target = Path(str(out_prefix) + ".png")
        if done.returncode == 0 and target.is_file():
            return target
    except Exception:
        pass
    return None


def _pdf_page_text(path: Path, page: int, timeout: float) -> str:
    if shutil.which("pdftotext") is not None:
        try:
            done = _run_command(
                ["pdftotext", "-layout", "-enc", "UTF-8", "-f", str(page), "-l", str(page), str(path), "-"],
                timeout=timeout,
            )
            if done.returncode == 0 and (done.stdout or "").strip():
                return done.stdout
        except Exception:
            pass
    try:
        from pypdf import PdfReader
        reader = PdfReader(str(path))
        return (reader.pages[page - 1].extract_text() or "").strip()
    except Exception:
        return ""


def _pdf_metadata(path: Path) -> tuple[int, dict]:
    pages = 0
    meta: dict = {}
    try:
        from pypdf import PdfReader
        reader = PdfReader(str(path))
        pages = len(reader.pages)
        info = reader.metadata or {}
        for key in ("title", "author", "subject", "creator", "producer"):
            value = info.get("/" + key.capitalize()) if hasattr(info, "get") else None
            if value:
                meta[key] = str(value)
    except Exception:
        pass
    if not pages and shutil.which("pdfinfo") is not None:
        try:
            done = _run_command(["pdfinfo", str(path)], timeout=20)
            match = re.search(r"^Pages:\s+(\d+)", done.stdout or "", re.M)
            if match:
                pages = int(match.group(1))
        except Exception:
            pass
    return pages, meta


def extract_pdf(path: Path, config: dict, hint_markdown: str | None = None) -> dict:
    """Extract a PDF, preserving page boundaries and running OCR when needed."""
    timeout = float(config.get("extraction_timeout", 120))
    # Validate that the PDF can be opened before attempting extraction.
    valid_pdf = False
    try:
        from pypdf import PdfReader
        reader = PdfReader(str(path))
        _ = len(reader.pages)
        valid_pdf = True
    except Exception:
        valid_pdf = False
    if not valid_pdf and shutil.which("pdfinfo") is not None:
        try:
            probe = _run_command(["pdfinfo", str(path)], timeout=20)
            valid_pdf = probe.returncode == 0
        except Exception:
            valid_pdf = False
    if not valid_pdf:
        raise FileProcessingError("Invalid or corrupt PDF file.")
    pages, metadata = _pdf_metadata(path)
    warnings: list[str] = []
    engine = "native-pdf"
    markdown = ""
    plain = ""

    # Prefer structured engines when they are installed and succeed.
    if not hint_markdown:
        for engine_name, runner in (("docling", lambda: _docling_convert(path)),
                                    ("markitdown", lambda: _markitdown_convert(path, timeout))):
            try:
                candidate = runner()
            except Exception:
                candidate = ""
            if candidate and len(candidate.strip()) >= 40:
                markdown = candidate
                engine = engine_name
                plain = _strip_markdown(markdown)
                break
    else:
        markdown = hint_markdown
        engine = "docling"
        plain = _strip_markdown(markdown)

    if not markdown:
        # Native extraction with per-page boundaries. Preserve page references.
        page_sections_md = []
        page_sections_plain = []
        ocr_pages = []
        for page in range(1, max(1, pages) + 1):
            text = _pdf_page_text(path, page, timeout)
            method = "text"
            if len((text or "").strip()) < 10 and config.get("ocr_enabled", True):
                _ocr_progress()
                with tempfile.TemporaryDirectory(prefix="cal-ocr-") as tmp:
                    image = _render_pdf_page(path, page, Path(tmp) / f"page-{page}", timeout)
                    if image is not None:
                        text = _ocr_image(image, timeout)
                        method = "ocr"
                        if text:
                            ocr_pages.append(page)
            if method == "ocr":
                engine = "native-pdf+ocr"
            body_md = _text_to_markdown(text or "")
            if not body_md:
                body_md = "_(No extractable text on this page.)_"
                if config.get("ocr_enabled", True):
                    warnings.append(f"Page {page} has no extractable text (OCR found nothing).")
                else:
                    warnings.append(f"Page {page} has no extractable text (OCR disabled).")
            page_sections_md.append(f"<!-- page: {page} -->\n\n## Page {page}\n\n{body_md}")
            page_sections_plain.append(f"=== Page {page} ===\n{text or ''}".strip())
        markdown = "\n\n---\n\n".join(page_sections_md)
        plain = "\n\n".join(page_sections_plain)
        if ocr_pages:
            metadata["ocr_pages"] = ocr_pages
    else:
        pages = pages or len(re.findall(r"<!-- page: \d+ -->", markdown))
        # Some converters omit page markers; add page count metadata only.
    page_count = pages or (markdown.count("## Page ") or None)
    headings = re.findall(r"(?m)^#{1,6}\s+(.+)$", markdown)
    return {
        "markdown": markdown, "plain_text": plain, "engine": engine,
        "engine_version": _engine_version("pypdf" if engine.startswith("native") else engine),
        "page_count": page_count, "metadata": metadata,
        "headings": headings, "warnings": warnings,
    }


def extract_docx(path: Path, config: dict) -> dict:
    warnings: list[str] = []
    try:
        markdown = _docling_convert(path)
        if markdown and markdown.strip():
            return {
                "markdown": markdown, "plain_text": _strip_markdown(markdown),
                "engine": "docling", "engine_version": _engine_version("docling"),
                "page_count": None, "metadata": {}, "headings": [], "warnings": [],
            }
    except Exception:
        pass

    try:
        from docx import Document
        from docx.table import Table
        from docx.text.paragraph import Paragraph
        document = Document(str(path))
        out: list[str] = []
        headings: list[str] = []
        images = 0
        metadata = {}
        props = document.core_properties
        for attr in ("title", "author", "subject", "keywords"):
            value = getattr(props, attr, None)
            if value:
                metadata[attr] = str(value)
        try:
            images = len(document.inline_shapes)
        except Exception:
            images = 0

        def render_table(table) -> list[str]:
            rows = []
            for row in table.rows:
                rows.append([re.sub(r"\s+", " ", cell.text or "").strip().replace("|", "\\|") for cell in row.cells])
            if not rows:
                return []
            width = max(len(row) for row in rows)
            rows = [row + [""] * (width - len(row)) for row in rows]
            lines = ["", "| " + " | ".join(rows[0]) + " |", "| " + " | ".join("---" for _ in rows[0]) + " |"]
            for row in rows[1:]:
                lines.append("| " + " | ".join(row) + " |")
            lines.append("")
            return lines

        def render_paragraph(paragraph) -> list[str]:
            text = (paragraph.text or "").strip()
            if not text:
                return []
            style = (paragraph.style.name if paragraph.style is not None else "") or ""
            lower = style.lower()
            if lower.startswith("heading"):
                match = re.search(r"(\d+)", style)
                level = max(1, min(6, int(match.group(1)) if match else 1))
                headings.append(text)
                return ["", "#" * level + " " + text, ""]
            if "list bullet" in lower:
                return ["- " + text]
            if "list number" in lower:
                return ["1. " + text]
            if "title" in lower:
                headings.append(text)
                return ["", "# " + text, ""]
            return [text, ""]

        body = document.element.body
        for child in body.iterchildren():
            tag = child.tag.split("}")[-1]
            if tag == "p":
                out.extend(render_paragraph(Paragraph(child, document)))
            elif tag == "tbl":
                out.extend(render_table(Table(child, document)))
        if images:
            out.extend(["", f"<!-- document contains {images} embedded image(s); original file retained for visual inspection -->"])
        markdown = re.sub(r"\n{3,}", "\n\n", "\n".join(out)).strip()
        if not markdown:
            raise ValueError("no text found in docx")
        return {
            "markdown": markdown, "plain_text": _strip_markdown(markdown),
            "engine": "python-docx", "engine_version": _engine_version("docx"),
            "page_count": None, "metadata": dict(metadata, images=images),
            "headings": headings, "warnings": warnings,
        }
    except Exception as exc:
        try:
            markdown = _markitdown_convert(path, float(config.get("extraction_timeout", 120)))
        except Exception:
            markdown = ""
        if markdown.strip():
            return {
                "markdown": markdown, "plain_text": _strip_markdown(markdown),
                "engine": "markitdown", "engine_version": _engine_version("markitdown"),
                "page_count": None, "metadata": {}, "headings": [], "warnings": [],
            }
        raise FileProcessingError(f"DOCX extraction failed: {exc}")


def extract_pptx(path: Path, config: dict) -> dict:
    try:
        from pptx import Presentation
    except Exception as exc:
        try:
            markdown = _markitdown_convert(path, float(config.get("extraction_timeout", 120)))
            if markdown.strip():
                return {
                    "markdown": markdown, "plain_text": _strip_markdown(markdown),
                    "engine": "markitdown", "engine_version": _engine_version("markitdown"),
                    "page_count": None, "metadata": {}, "headings": [], "warnings": [],
                }
        except Exception:
            pass
        raise FileProcessingError(f"PPTX extraction failed: {exc}")
    presentation = Presentation(str(path))
    out: list[str] = []
    headings: list[str] = []
    images = 0
    for index, slide in enumerate(presentation.slides, start=1):
        title = ""
        try:
            if slide.shapes.title is not None:
                title = (slide.shapes.title.text or "").strip()
        except Exception:
            title = ""
        heading = f"Slide {index}" + (": " + title if title else "")
        headings.append(heading)
        out.extend(["", f"## {heading}", ""])
        for shape in slide.shapes:
            if getattr(shape, "shape_type", None) is not None and shape.shape_type == 13:
                images += 1
                out.append(f"<!-- image on slide {index}: {getattr(shape, 'name', 'image')} -->")
            if getattr(shape, "has_text_frame", False):
                for paragraph in shape.text_frame.paragraphs:
                    text = "".join(run.text for run in paragraph.runs).strip() or paragraph.text.strip()
                    if text:
                        out.append(text)
                        out.append("")
            if getattr(shape, "has_table", False):
                rows = []
                for row in shape.table.rows:
                    rows.append([cell.text.strip().replace("|", "\\|") for cell in row.cells])
                if rows:
                    out.append("| " + " | ".join(rows[0]) + " |")
                    out.append("| " + " | ".join("---" for _ in rows[0]) + " |")
                    for row in rows[1:]:
                        out.append("| " + " | ".join(row) + " |")
                    out.append("")
        try:
            notes = slide.notes_slide.notes_text_frame.text.strip()
            if notes:
                out.extend(["**Notes:** " + notes, ""])
        except Exception:
            pass
    markdown = re.sub(r"\n{3,}", "\n\n", "\n".join(out)).strip()
    if not markdown:
        raise FileProcessingError("PPTX extraction found no text.")
    meta = {"slides": len(presentation.slides), "images": images}
    return {
        "markdown": markdown, "plain_text": _strip_markdown(markdown),
        "engine": "python-pptx", "engine_version": _engine_version("pptx"),
        "page_count": len(presentation.slides), "metadata": meta,
        "headings": headings, "warnings": [],
    }


def _table_markdown(rows: list[list[str]], max_rows: int = 5000) -> list[str]:
    if not rows:
        return []
    truncated = False
    if len(rows) > max_rows:
        rows = rows[:max_rows]
        truncated = True
    width = max(len(row) for row in rows)
    width = min(width, 100)
    fixed = []
    for row in rows:
        cells = [(str(cell) if cell is not None else "").replace("\n", " ").replace("|", "\\|").strip() for cell in row[:width]]
        fixed.append(cells + [""] * (width - len(cells)))
    lines = ["| " + " | ".join(fixed[0]) + " |", "| " + " | ".join("---" for _ in fixed[0]) + " |"]
    for row in fixed[1:]:
        lines.append("| " + " | ".join(row) + " |")
    if truncated:
        lines.append(f"_Table truncated to the first {max_rows} rows; see the original file for the rest._")
    return lines


def extract_xlsx(path: Path, config: dict) -> dict:
    warnings: list[str] = []
    try:
        from openpyxl import load_workbook
    except Exception as exc:
        try:
            markdown = _markitdown_convert(path, float(config.get("extraction_timeout", 120)))
            if markdown.strip():
                return {
                    "markdown": markdown, "plain_text": _strip_markdown(markdown),
                    "engine": "markitdown", "engine_version": _engine_version("markitdown"),
                    "page_count": None, "metadata": {}, "headings": [], "warnings": [],
                }
        except Exception:
            pass
        raise FileProcessingError(f"Spreadsheet extraction failed: {exc}")
    workbook = load_workbook(filename=str(path), read_only=True, data_only=True)
    out: list[str] = []
    headings: list[str] = []
    sheet_count = 0
    try:
        for sheet in workbook.worksheets:
            sheet_count += 1
            headings.append(sheet.title)
            out.extend(["", f"## Sheet: {sheet.title}", ""])
            rows = []
            for row in sheet.iter_rows(values_only=True):
                if row is None or all(cell is None or str(cell).strip() == "" for cell in row):
                    continue
                rows.append([str(cell) if cell is not None else "" for cell in row])
            if not rows:
                out.append("_(Empty sheet.)_")
                continue
            out.extend(_table_markdown(rows))
            out.append("")
    finally:
        with contextlib.suppress(Exception):
            workbook.close()
    markdown = "\n".join(out).strip()
    if not markdown:
        raise FileProcessingError("Spreadsheet contains no data.")
    meta = {"sheets": [sheet.title for sheet in workbook.worksheets], "sheet_count": sheet_count}
    return {
        "markdown": markdown, "plain_text": _strip_markdown(markdown),
        "engine": "openpyxl", "engine_version": _engine_version("openpyxl"),
        "page_count": sheet_count, "metadata": meta,
        "headings": headings, "warnings": warnings,
    }


def extract_image(path: Path, config: dict, original_name: str) -> dict:
    warnings: list[str] = []
    metadata: dict = {}
    try:
        from PIL import Image
        with Image.open(path) as image:
            metadata["width"], metadata["height"] = image.size
            metadata["format"] = image.format
    except Exception:
        pass
    text = ""
    engine = "image-metadata"
    if config.get("ocr_enabled", True):
        _ocr_progress()
        text = _ocr_image(path, float(config.get("extraction_timeout", 120)))
        if text:
            engine = "tesseract-ocr"
        else:
            warnings.append("OCR found no text in this image.")
    else:
        warnings.append("OCR is disabled; no text extracted from this image.")
    markdown = (
        f"# Image: {original_name}\n\n"
        f"<!-- original image retained for visual inspection: {path.name} -->\n\n"
        f"- Format: {metadata.get('format', 'unknown')}\n"
        f"- Dimensions: {metadata.get('width', '?')} x {metadata.get('height', '?')}\n\n"
    )
    if text:
        markdown += "## Extracted OCR text\n\n" + text + "\n"
    else:
        markdown += "_No text was extracted. Use file_page_image or open the original image to inspect it visually._\n"
    return {
        "markdown": markdown, "plain_text": text or "",
        "engine": engine,
        "engine_version": _engine_version("PIL") if engine == "image-metadata" else _engine_version("pytesseract") or "tesseract",
        "page_count": 1, "metadata": metadata, "headings": [f"Image: {original_name}"],
        "warnings": warnings,
    }


def extract_text(path: Path, config: dict, fmt: dict) -> dict:
    cap = int(config.get("max_extract_chars", MAX_EXTRACT_CHARS_DEFAULT))
    ext = fmt.get("extension") or ""
    text = _read_text_file(path, cap)
    warnings: list[str] = []
    metadata: dict = {"characters": len(text)}
    if ext == "csv":
        markdown, plain = _csv_to_markdown(text)
    elif ext == "tsv":
        markdown, plain = _csv_to_markdown(text, "\t")
    elif ext == "html":
        # Prefer MarkItDown for HTML when available; otherwise use the parser.
        markdown = ""
        try:
            candidate = _markitdown_convert(path, float(config.get("extraction_timeout", 120)))
            if candidate.strip():
                markdown = candidate
        except Exception:
            markdown = ""
        if not markdown:
            markdown, plain = _html_to_markdown(text)
        else:
            plain = _strip_markdown(markdown)
    elif ext in ("md", "markdown"):
        markdown, plain = text, _strip_markdown(text)
    elif ext == "json":
        try:
            parsed = json.loads(text)
            pretty = json.dumps(parsed, indent=2, ensure_ascii=False)
            metadata["json_valid"] = True
            markdown = "```json\n" + pretty + "\n```"
            plain = pretty
        except Exception:
            markdown = "```json\n" + text + "\n```"
            plain = text
            warnings.append("JSON is not valid; kept as raw text.")
    elif ext == "rtf":
        plain = re.sub(r"\\[a-zA-Z]+-?\d* ?|[{}]", " ", text)
        plain = re.sub(r"\s+", " ", plain).strip()
        markdown = plain
    elif ext == "svg":
        markdown = "# Image: SVG vector graphic\n\n```xml\n" + text + "\n```"
        plain = text
    elif ext in CODE_FORMATS:
        language = TEXT_FORMATS.get(ext, "")
        markdown = f"```{language}\n{text}\n```"
        plain = text
    else:
        markdown = re.sub(r"\n{3,}", "\n\n", text).strip()
        plain = markdown
        if not markdown:
            markdown = "_(Empty text file.)_"
    headings = re.findall(r"(?m)^#{1,6}\s+(.+)$", markdown)
    return {
        "markdown": markdown, "plain_text": plain,
        "engine": "native-text", "engine_version": "1",
        "page_count": None, "metadata": metadata, "headings": headings,
        "warnings": warnings,
    }


def extract_file(path: Path, original_name: str, config: dict) -> dict:
    """Dispatch extraction to the best engine for the detected format."""
    fmt = detect_format(path, original_name, config.get("supported_formats"))
    kind = fmt["kind"]
    if kind == "pdf":
        result = extract_pdf(path, config)
    elif kind == "docx":
        result = extract_docx(path, config)
    elif kind == "pptx":
        result = extract_pptx(path, config)
    elif kind == "xlsx":
        result = extract_xlsx(path, config)
    elif kind == "image":
        result = extract_image(path, config, original_name)
    elif kind == "html":
        result = extract_text(path, config, fmt)
        if result.get("engine") == "native-text":
            try:
                candidate = _markitdown_convert(path, float(config.get("extraction_timeout", 120)))
                if candidate.strip():
                    result["markdown"] = candidate
                    result["plain_text"] = _strip_markdown(candidate)
                    result["engine"] = "markitdown"
                    result["engine_version"] = _engine_version("markitdown")
            except Exception:
                pass
    elif kind == "text" or (kind == "image" and fmt["extension"] == "svg"):
        result = extract_text(path, config, fmt)
    else:
        raise FileProcessingError(f"Unsupported file type: {fmt['extension']}")
    cap = int(config.get("max_extract_chars", MAX_EXTRACT_CHARS_DEFAULT))
    markdown = result.get("markdown") or ""
    if len(markdown) > cap:
        markdown = markdown[:cap] + "\n\n[Extraction truncated at the configured character limit. The original file is preserved.]\n"
        result.setdefault("warnings", []).append("Extracted text was truncated at max_extract_chars.")
    metadata = result.get("metadata") or {}
    if metadata:
        meta_line = "<!-- metadata: " + json.dumps(metadata, ensure_ascii=False, default=str) + " -->"
        markdown = meta_line + "\n\n" + markdown
    result["markdown"] = markdown
    if not result.get("plain_text") and markdown:
        result["plain_text"] = _strip_markdown(markdown)
    result["format"] = fmt
    result["warnings"] = list(result.get("warnings") or [])
    return result


# ---------------------------------------------------------------------------
# Worker subprocess

def _worker_main(input_path: str, out_dir: str, config_path: str) -> int:
    output = Path(out_dir)
    output.mkdir(parents=True, exist_ok=True)
    result_path = output / "result.json"
    try:
        config = json.loads(Path(config_path).read_text(encoding="utf-8"))
        path = Path(input_path)
        original_name = str(config.get("original_name") or path.name)
        result = extract_file(path, original_name, config)
        (output / "extracted.md").write_text(result.get("markdown") or "", encoding="utf-8")
        (output / "extracted.txt").write_text(result.get("plain_text") or "", encoding="utf-8")
        summary = {key: value for key, value in result.items() if key != "markdown" and key != "plain_text"}
        result_path.write_text(json.dumps({"ok": True, "result": summary}, ensure_ascii=False), encoding="utf-8")
        return 0
    except Exception as exc:
        message = str(exc) or type(exc).__name__
        try:
            result_path.write_text(
                json.dumps({"ok": False, "error": message}, ensure_ascii=False), encoding="utf-8"
            )
        except Exception:
            pass
        return 1


# ---------------------------------------------------------------------------
# Chunking

def _split_long_block(text: str, target_tokens: int) -> list[str]:
    max_chars = max(200, target_tokens * 4)
    if len(text) <= max_chars:
        return [text]
    parts = []
    remaining = text
    while len(remaining) > max_chars:
        window = remaining[:max_chars]
        cut = window.rfind("\n\n")
        if cut < max_chars // 3:
            cut = window.rfind("\n")
        if cut < max_chars // 3:
            cut = window.rfind(". ")
        if cut < max_chars // 3:
            cut = max_chars
        parts.append(remaining[:cut].strip())
        remaining = remaining[cut:].lstrip()
    if remaining.strip():
        parts.append(remaining.strip())
    return parts


def chunk_markdown(markdown: str, config: dict) -> list[dict]:
    """Split Markdown into semantic chunks preserving headings and pages."""
    target = int(config.get("chunk_target_tokens", 800))
    overlap = int(config.get("chunk_overlap_tokens", 80))
    lines = (markdown or "").splitlines()
    blocks: list[dict] = []
    current_heading = ""
    current_page = None
    in_code = False
    buffer: list[str] = []

    def page_from(line: str):
        match = re.match(r"<!--\s*page:\s*(\d+)\s*-->", line.strip())
        if match:
            return int(match.group(1))
        match = re.match(r"##\s+Page\s+(\d+)\b", line.strip())
        if match:
            return int(match.group(1))
        match = re.match(r"===\s*Page\s+(\d+)\s*===", line.strip())
        if match:
            return int(match.group(1))
        match = re.match(r"##\s+Slide\s+(\d+)\b", line.strip())
        if match:
            return int(match.group(1))
        return None

    def flush():
        nonlocal buffer
        content = "\n".join(buffer).strip()
        buffer = []
        if content:
            blocks.append({"content": content, "heading": current_heading, "page": current_page})

    for line in lines:
        stripped = line.strip()
        if stripped.startswith("```"):
            in_code = not in_code
        page = page_from(stripped)
        if page is not None:
            flush()
            current_page = page
        heading_match = re.match(r"^(#{1,6})\s+(.+)$", stripped)
        if heading_match and not in_code:
            flush()
            current_heading = heading_match.group(2).strip()
            buffer.append(line)
            continue
        if not stripped and not in_code:
            flush()
            continue
        buffer.append(line)
    flush()

    chunks: list[dict] = []
    current = {"content": "", "heading": "", "page_start": None, "page_end": None}
    for block in blocks:
        for piece in _split_long_block(block["content"], target):
            piece_tokens = estimate_tokens(piece)
            current_tokens = estimate_tokens(current["content"])
            # Start a new chunk at a page boundary so page references stay exact.
            if (
                block.get("page") is not None
                and current["content"].strip()
                and current.get("page_end") is not None
                and block["page"] != current.get("page_end")
            ):
                chunks.append(current)
                current = {"content": "", "heading": "", "page_start": None, "page_end": None}
                current_tokens = 0
            if current["content"] and current_tokens + piece_tokens > target:
                chunks.append(current)
                overlap_text = ""
                if overlap > 0:
                    tail = current["content"][-overlap * 4:]
                    overlap_text = tail + "\n\n"
                current = {
                    "content": overlap_text,
                    "heading": current["heading"],
                    "page_start": current["page_end"],
                    "page_end": current["page_end"],
                }
            if not current["heading"] and block["heading"]:
                current["heading"] = block["heading"]
            if block["heading"] and current["heading"] != block["heading"]:
                current["heading"] = block["heading"]
            current["content"] += (("\n\n" if current["content"] else "") + piece).strip()
            if block["page"] is not None:
                if current["page_start"] is None:
                    current["page_start"] = block["page"]
                current["page_end"] = block["page"]
    if current["content"].strip():
        chunks.append(current)
    # Ensure chunk content does not start with an arbitrary overlap piece.
    results = []
    for index, chunk in enumerate(chunks):
        content = chunk["content"].strip()
        if not content:
            continue
        results.append({
            "chunk_index": len(results),
            "page_start": chunk.get("page_start"),
            "page_end": chunk.get("page_end"),
            "heading": chunk.get("heading") or "",
            "content": content,
            "token_estimate": estimate_tokens(content),
        })
    if not results and (markdown or "").strip():
        results.append({
            "chunk_index": 0, "page_start": None, "page_end": None, "heading": "",
            "content": markdown.strip(), "token_estimate": estimate_tokens(markdown),
        })
    return results


# ---------------------------------------------------------------------------
# Main processing entry point

def _status_callback(store, file_id, callback, status, detail=None):
    store.update_uploaded_file(file_id, status=status)
    if callback is not None:
        try:
            record = store.get_uploaded_file(file_id)
            callback(status, record, detail)
        except Exception:
            pass


def process_file(store, uploads_root: Path, file_id: str, config: dict | None = None,
                 status_callback=None, retries: int = 1) -> dict:
    """Extract one uploaded file in an isolated subprocess and store results."""
    config = load_config(store, config)
    record = store.get_uploaded_file(file_id)
    if record is None:
        raise FileProcessingError(f"Unknown uploaded file: {file_id}")
    original = Path(record.get("original_path") or "")
    if not original.is_file():
        store.update_uploaded_file(file_id, status="failed", error="Original upload was not found on disk.")
        return store.get_uploaded_file(file_id)

    timeout = max(1, int(config.get("extraction_timeout", 120)))
    last_error = ""
    for attempt in range(retries + 1):
        tmp_root = uploads_root / ".tmp"
        tmp_root.mkdir(parents=True, exist_ok=True)
        work_dir = Path(tempfile.mkdtemp(prefix=f"proc-{file_id[:8]}-", dir=str(tmp_root)))
        out_dir = work_dir / "out"
        out_dir.mkdir()
        config_path = work_dir / "config.json"
        config_for_worker = {k: v for k, v in config.items() if k not in ("max_upload_bytes",)}
        config_for_worker["original_name"] = record.get("original_name") or original.name
        config_path.write_text(json.dumps(config_for_worker), encoding="utf-8")
        _status_callback(store, file_id, status_callback, "processing")
        _status_callback(store, file_id, status_callback, "extracting")
        try:
            env = {
                "PATH": os.environ.get("PATH", ""),
                "HOME": str(work_dir),
                "TMPDIR": str(work_dir),
                "LANG": os.environ.get("LANG", "C.UTF-8"),
                "PYTHONIOENCODING": "utf-8",
                "PYTHONDONTWRITEBYTECODE": "1",
                "CAL_PROGRESS_PATH": str(work_dir / "progress"),
            }
            proc = subprocess.Popen(
                [sys.executable, str(Path(__file__).resolve()), "--worker",
                 str(original), str(out_dir), str(config_path)],
                stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True,
                stdin=subprocess.DEVNULL, cwd=str(work_dir), env=env,
            )
            deadline = time.time() + timeout
            timed_out = False
            ocr_seen = False
            while proc.poll() is None:
                if not ocr_seen and (work_dir / "progress").is_file():
                    ocr_seen = True
                    _status_callback(store, file_id, status_callback, "ocr")
                if time.time() >= deadline:
                    timed_out = True
                    proc.kill()
                    break
                time.sleep(0.03)
            try:
                _, stderr = proc.communicate(timeout=5)
            except Exception:
                proc.kill()
                _, stderr = proc.communicate(timeout=5)
            if timed_out:
                last_error = f"Extraction timed out after {timeout}s."
            else:
                result_file = out_dir / "result.json"
                if proc.returncode == 0 and result_file.is_file():
                    payload = json.loads(result_file.read_text(encoding="utf-8"))
                    if not payload.get("ok"):
                        last_error = payload.get("error") or "Extraction failed."
                    else:
                        result = payload["result"]
                        markdown = (out_dir / "extracted.md").read_text(encoding="utf-8")
                        plain = (out_dir / "extracted.txt").read_text(encoding="utf-8")
                        store_dir = original.parent
                        md_path = store_dir / "extracted.md"
                        txt_path = store_dir / "extracted.txt"
                        # Write atomically so partial extractions never replace old results.
                        for target, content in ((md_path, markdown), (txt_path, plain)):
                            temp = target.with_name("." + target.name + f".{uuid.uuid4().hex}.tmp")
                            temp.write_text(content, encoding="utf-8")
                            os.replace(temp, target)
                        token_estimate = estimate_tokens(markdown)
                        large = token_estimate > int(config.get("max_direct_context_tokens", 6000))
                        chunks = chunk_markdown(markdown, config)
                        store.replace_file_chunks(file_id, chunks)
                        meta = dict(record.get("meta") or {})
                        meta.update(result.get("metadata") or {})
                        meta.update({
                            "warnings": result.get("warnings") or [],
                            "headings": result.get("headings") or [],
                            "chunks": len(chunks),
                            "delivery": "chunked" if large else "direct",
                            "format": result.get("format") or meta.get("format"),
                            "extracted_at": time.time(),
                        })
                        updated = store.update_uploaded_file(
                            file_id,
                            status="ready",
                            extracted_md_path=str(md_path),
                            extracted_txt_path=str(txt_path),
                            engine=result.get("engine") or "unknown",
                            engine_version=str(result.get("engine_version") or "unknown"),
                            token_estimate=token_estimate,
                            page_count=result.get("page_count"),
                            error=None,
                            meta=meta,
                        )
                        _status_callback(store, file_id, status_callback, "ready")
                        return updated
                else:
                    last_error = (stderr or "").strip().splitlines()[-1] if (stderr or "").strip() else "Extraction failed."
        except Exception as exc:
            last_error = str(exc) or type(exc).__name__
        finally:
            with contextlib.suppress(Exception):
                shutil.rmtree(work_dir, ignore_errors=False)
        if attempt < retries:
            time.sleep(0.05)
    updated = store.update_uploaded_file(
        file_id, status="failed", error=last_error or "Extraction failed.",
        extracted_md_path=None, extracted_txt_path=None,
    )
    _status_callback(store, file_id, status_callback, "failed", last_error or "Extraction failed.")
    return updated


def decode_upload_base64(data_base64: str, max_bytes: int) -> bytes:
    if not isinstance(data_base64, str) or not data_base64:
        raise FileProcessingError("Upload data is missing.")
    if "," in data_base64 and data_base64.strip().startswith("data:"):
        data_base64 = data_base64.split(",", 1)[1]
    # Reject obviously oversized payloads before decoding.
    if len(data_base64) > (max_bytes * 4 // 3) + 1024 * 1024:
        raise FileProcessingError("File is too large.")
    try:
        data = base64.b64decode(data_base64, validate=True)
    except Exception as exc:
        raise FileProcessingError("Upload data is not valid base64.") from exc
    if len(data) > max_bytes:
        raise FileProcessingError(f"File is too large ({len(data)} bytes). Limit is {max_bytes} bytes.")
    return data


def render_page_image(store, uploads_root: Path, file_id: str, page: int = 1,
                      timeout: float = 60) -> dict:
    """Render a PDF page or return the original image for visual inspection."""
    record = store.get_uploaded_file(file_id)
    if record is None:
        raise FileProcessingError("Unknown uploaded file.")
    original = Path(record.get("original_path") or "")
    if not original.is_file():
        raise FileProcessingError("Original upload is not available.")
    meta = record.get("meta") or {}
    kind = meta.get("kind") or ""
    if kind == "image":
        return {
            "path": str(original), "mime": record.get("mime_type") or "image/*",
            "page": 1, "kind": "image", "note": "Original image retained for visual inspection.",
        }
    if kind != "pdf" and record.get("mime_type") != "application/pdf":
        raise FileProcessingError("Page images are only available for PDFs and images.")
    pages = record.get("page_count") or 0
    try:
        page = int(page)
    except (TypeError, ValueError):
        raise FileProcessingError("Invalid page number.")
    if page < 1 or (pages and page > int(pages)):
        raise FileProcessingError(f"Page {page} is out of range (document has {pages} pages).")
    cache_dir = uploads_root / record["sha256"] / "pages"
    cache_dir.mkdir(parents=True, exist_ok=True)
    target = cache_dir / f"page-{page:04d}.png"
    if not target.is_file():
        image = _render_pdf_page(original, page, cache_dir / f".page-{page:04d}-{uuid.uuid4().hex}", timeout)
        if image is None:
            raise FileProcessingError("Could not render the PDF page (is pdftoppm installed?).")
        os.replace(image, target)
    return {
        "path": str(target), "mime": "image/png", "page": page, "kind": "page_image",
        "note": "Rendered page image for visual inspection. Open the path or inspect OCR text with file_read.",
    }


def cleanup_temp_uploads(uploads_root: Path) -> None:
    """Remove stale temporary processing directories (best effort)."""
    tmp_root = uploads_root / ".tmp"
    if not tmp_root.is_dir():
        return
    cutoff = time.time() - 3600
    for item in tmp_root.iterdir():
        try:
            if item.stat().st_mtime < cutoff:
                shutil.rmtree(item, ignore_errors=True)
        except OSError:
            pass


if __name__ == "__main__":
    if len(sys.argv) >= 5 and sys.argv[1] == "--worker":
        sys.exit(_worker_main(sys.argv[2], sys.argv[3], sys.argv[4]))
    sys.exit(2)
