# Development

Install, run, and test:

```bash
python3 -m venv .venv
.venv/bin/pip install --upgrade pip
.venv/bin/pip install httpx keyring PyYAML pytest "pywebview[qt]"
.venv/bin/python src/app.py
.venv/bin/python -m pytest tests/
```

Run headless (Qt offscreen) for CI:

```bash
QT_QPA_PLATFORM=offscreen .venv/bin/python src/app.py
```

Before using agent mode against a new provider, verify streaming tool calls:

```bash
CAL_AI_HARNESS_API_KEY=<key> .venv/bin/python scripts/check_streaming_tools.py
```

Agent Skills are stored under the application data directory. Startup sync
runs in a background thread; set `auto_update_skills` to false in Settings to
skip automatic update checks while still installing missing built-in skills.
The installed skill directory is cacheable and remains available offline.
