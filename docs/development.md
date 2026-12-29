# Development

Install, run, and test:

```bash
python3 -m venv .venv
.venv/bin/pip install --upgrade pip
.venv/bin/pip install httpx keyring pytest "pywebview[qt]"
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
