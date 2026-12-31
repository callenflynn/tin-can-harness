import sqlite3
from pathlib import Path

from agent import Agent
from store import Store


class FakeApi:
    def __init__(self):
        self.calls = []

    def cancel(self):
        pass

    def stream(self, messages, tools, model, on_event, should_cancel=None):
        self.calls.append(messages)
        on_event({"type": "thinking", "delta": "first think "})
        on_event({"type": "thinking", "delta": "second think"})
        on_event({"type": "content", "delta": "Final answer"})
        return "Final answer", {"total_tokens": 12}


def _agent(tmp_path: Path):
    project = tmp_path / "project"
    project.mkdir()
    store = Store(tmp_path / "data")
    sid = store.create_session("Test", str(project), "model", "Plan")
    events = []
    api = FakeApi()
    agent = Agent(
        api=api,
        project_folder=str(project),
        mode="Plan",
        model="model",
        store=store,
        session_id=sid,
        emit=events.append,
    )
    return agent, api, store, sid, events


def test_agent_streams_and_stores_thinking(tmp_path: Path):
    agent, api, store, sid, events = _agent(tmp_path)
    agent.run("Hello")

    types = [event["type"] for event in events]
    assert types.index("thinking_start") < types.index("thinking")
    assert [e["delta"] for e in events if e["type"] == "thinking"] == [
        "first think ",
        "second think",
    ]
    final = next(event for event in events if event["type"] == "assistant_message")
    assert final["content"] == "Final answer"
    assert final["thinking"] == "first think second think"

    rows = store.get_messages(sid)
    assistant = [row for row in rows if row["role"] == "assistant"]
    assert assistant[-1]["thinking"] == "first think second think"

    # Old thinking text is not sent back to the API as conversation input.
    history = agent._load_history_messages()
    assert all("thinking" not in message for message in history)
    store.close()


def test_store_migrates_old_messages_table(tmp_path: Path):
    data = tmp_path / "data"
    data.mkdir()
    conn = sqlite3.connect(data / "sessions.db")
    conn.execute(
        "CREATE TABLE sessions (id TEXT PRIMARY KEY, name TEXT NOT NULL, "
        "project_folder TEXT, model TEXT, mode TEXT, created_at REAL NOT NULL, updated_at REAL NOT NULL)"
    )
    conn.execute(
        "CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, "
        "role TEXT NOT NULL, content TEXT, tool_calls TEXT, tool_call_id TEXT, usage TEXT, created_at REAL NOT NULL)"
    )
    conn.commit()
    conn.close()

    store = Store(data)
    cols = {row["name"] for row in store.conn.execute("PRAGMA table_info(messages)")}
    assert "thinking" in cols
    store.close()
