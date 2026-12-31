"""Multi-model subagents and orchestration.

The main agent delegates independent tasks to subagents that run on their own
model configuration (provider, model, reasoning effort), with their own
execution context and an explicitly granted tool set. Subagents reuse the
existing Agent loop and tool registry; they never share the main agent's
conversation history, and they cannot override the harness security policy.

Configuration (the model pool and delegation defaults) is persisted in the
application settings (never in the database) and never contains API keys.
"""

from __future__ import annotations

import threading
import time
import uuid
from typing import Callable

from agent import Agent, FILE_TOOL_NAMES, SKILL_TOOL_NAMES
from api import ApiClient, reasoning_parameter_for, REASONING_LEVELS
from context import ContextManager, READ_ONLY_CONTEXT_TOOLS
from store import Store

DEFAULT_MAX_CONCURRENT = 3
DEFAULT_MAX_STEPS = 20
DEFAULT_MAX_DURATION = 600  # seconds
DEFAULT_MAX_TOKENS = 100_000
DEFAULT_MAX_TOTAL_TOKENS = 500_000

READ_ONLY_NAMES = ("list_dir", "read_file", "search")
SAFE_TOOL_NAMES = ("list_dir", "read_file", "search", "write_file", "edit_file", "run_command")


class SubagentError(Exception):
    """A configuration or execution error from the subagent system."""


class Subagent:
    """A single subagent task and its execution record."""

    def __init__(
        self,
        subagent_id: str,
        task: str,
        context: str,
        model_config: dict,
        reasoning: str | None,
        tools: list[str],
        max_steps: int,
        requested_model: str | None,
        status: str = "pending",
        file_ids: list[str] | None = None,
    ):
        self.id = subagent_id
        self.task = task
        self.context = context
        self.model_config = model_config
        self.reasoning = reasoning
        self.tools = list(tools)
        self.max_steps = max_steps
        self.requested_model = requested_model
        self.file_ids = list(file_ids or [])
        self.status = status
        self.started_at = None
        self.finished_at = None
        self.step_count = 0
        self.usage = {}
        self.result = None
        self.summary = None
        self.findings = []
        self.recommendations = []
        self.files_changed = []
        self.limitations = []
        self.errors = []
        self.actual_model = None
        self.actual_reasoning = None
        self._thread = None
        self.agent = None
        self.transcript = []
        self.last_output = ""
        self.completed_work = []
        self.decisions = []
        self.remaining_work = []
        self.references = []

    def to_dict(self) -> dict:
        return {
            "subagent_id": self.id,
            "task": self.task,
            "context": self.context,
            "model_config": self.model_config,
            "reasoning": self.reasoning,
            "tools": self.tools,
            "max_steps": self.max_steps,
            "requested_model": self.requested_model,
            "status": self.status,
            "started_at": self.started_at,
            "finished_at": self.finished_at,
            "step_count": self.step_count,
            "usage": self.usage,
            "result": self.result,
            "summary": self.summary,
            "findings": self.findings,
            "recommendations": self.recommendations,
            "files_changed": self.files_changed,
            "limitations": self.limitations,
            "errors": self.errors,
            "actual_model": self.actual_model,
            "actual_reasoning": self.actual_reasoning,
            "last_output": self.last_output,
            "file_ids": self.file_ids,
        }

    def report(self) -> dict:
        return {
            "subagent_id": self.id,
            "task": self.task,
            "status": self.status,
            "model": self.actual_model or self.model_config.get("model") or "",
            "reasoning_effort": self.actual_reasoning or self.reasoning or "",
            "summary": self.summary or "",
            "findings": self.findings,
            "recommendations": self.recommendations,
            "files_changed": self.files_changed,
            "tool_calls": self.step_count,
            "usage": {
                "input_tokens": (self.usage or {}).get("prompt_tokens", 0),
                "output_tokens": (self.usage or {}).get("completion_tokens", 0),
            },
            "limitations": self.limitations,
            "errors": self.errors,
            "completed_work": list(self.completed_work),
            "decisions": list(self.decisions),
            "remaining_work": list(self.remaining_work),
            "references": list(self.references),
        }


def _default_subagent_config() -> dict:
    return {
        "models": [],
        "default_model": "",
        "default_reasoning": "medium",
        "max_concurrent": DEFAULT_MAX_CONCURRENT,
        "max_steps": DEFAULT_MAX_STEPS,
        "max_duration": DEFAULT_MAX_DURATION,
        "fallback_model": "",
        "allow_auto_delegation": True,
        "allow_parallel": True,
        "allow_tool_execution": False,
        "allow_recursive": False,
        "max_tokens_per_subagent": DEFAULT_MAX_TOKENS,
        "max_total_tokens": DEFAULT_MAX_TOTAL_TOKENS,
    }


def _validate_model_entry(entry: dict) -> dict:
    if not isinstance(entry, dict):
        raise SubagentError("Each model pool entry must be an object.")
    display = entry.get("display_name")
    if not isinstance(display, str) or not display.strip():
        raise SubagentError("Model pool entries require a display name.")
    provider = entry.get("provider")
    if not isinstance(provider, str) or not provider.strip():
        raise SubagentError(f"Model pool entry {display!r} requires a provider.")
    model = entry.get("model")
    if not isinstance(model, str) or not model.strip():
        raise SubagentError(f"Model pool entry {display!r} requires a model identifier.")
    base_url = entry.get("base_url") or ""
    if not isinstance(base_url, str):
        raise SubagentError(f"Model pool entry {display!r} base_url must be a string.")
    context_window = entry.get("context_window")
    max_output = entry.get("max_output_tokens")
    if context_window is not None and (not isinstance(context_window, int) or context_window <= 0):
        raise SubagentError(f"Model pool entry {display!r} context_window must be a positive integer.")
    if max_output is not None and (not isinstance(max_output, int) or max_output <= 0):
        raise SubagentError(f"Model pool entry {display!r} max_output_tokens must be a positive integer.")
    reasoning_support = bool(entry.get("reasoning_support", False))
    reasoning_levels = entry.get("reasoning_levels")
    if reasoning_levels is None:
        reasoning_levels = list(REASONING_LEVELS) if reasoning_support else []
    if not isinstance(reasoning_levels, list):
        raise SubagentError(f"Model pool entry {display!r} reasoning_levels must be a list.")
    cleaned = {
        "display_name": display.strip(),
        "provider": provider.strip(),
        "model": model.strip(),
        "base_url": base_url.strip(),
        "api_key_source": entry.get("api_key_source") or "main",  # 'main' or 'custom'
        "api_key_ref": entry.get("api_key_ref") or "",
        "context_window": context_window,
        "max_output_tokens": max_output,
        "reasoning_support": reasoning_support,
        "reasoning_levels": [level for level in reasoning_levels if level in REASONING_LEVELS],
        "enabled": bool(entry.get("enabled", True)),
    }
    return cleaned


class SubagentManager:
    """Creates, configures, executes, and monitors subagents."""

    def __init__(
        self,
        store: Store,
        main_api: ApiClient,
        project_folder: str = "",
        emit: Callable[[dict], None] | None = None,
        api_factory: Callable[..., ApiClient] | None = None,
        skill_manager=None,
    ):
        self.store = store
        self.main_api = main_api
        self.project_folder = project_folder
        self.emit = emit or (lambda event: None)
        self.api_factory = api_factory
        self.skill_manager = skill_manager
        self._subagents: dict[str, Subagent] = {}
        self._lock = threading.Lock()
        self._config = self._load_config()

    # ---------- configuration ----------

    def _load_config(self) -> dict:
        raw = self.store.get("subagents") if self.store else None
        base = _default_subagent_config()
        if not isinstance(raw, dict):
            return base
        models = raw.get("models")
        if isinstance(models, list):
            cleaned = []
            for entry in models:
                try:
                    cleaned.append(_validate_model_entry(entry))
                except SubagentError:
                    continue
            base["models"] = cleaned
        for key in ("default_model", "default_reasoning", "fallback_model"):
            if isinstance(raw.get(key), str):
                base[key] = raw[key]
        for key in ("max_concurrent", "max_steps", "max_duration", "max_tokens_per_subagent", "max_total_tokens"):
            if isinstance(raw.get(key), int) and raw[key] > 0:
                base[key] = raw[key]
        for key in ("allow_auto_delegation", "allow_parallel", "allow_tool_execution", "allow_recursive"):
            if isinstance(raw.get(key), bool):
                base[key] = raw[key]
        return base

    def _save_config(self) -> None:
        if self.store:
            self.store.set("subagents", self._config)

    def get_config(self) -> dict:
        return dict(self._config)

    def update_config(self, patch: dict) -> dict:
        if not isinstance(patch, dict):
            raise SubagentError("Configuration patch must be an object.")
        if "models" in patch:
            models = patch["models"]
            if not isinstance(models, list):
                raise SubagentError("models must be a list.")
            self._config["models"] = [_validate_model_entry(entry) for entry in models]
        for key in ("default_model", "default_reasoning", "fallback_model"):
            if key in patch and isinstance(patch[key], str):
                if key == "default_reasoning" and patch[key] not in REASONING_LEVELS:
                    raise SubagentError(f"Invalid reasoning level: {patch[key]!r}")
                self._config[key] = patch[key]
        for key in ("max_concurrent", "max_steps", "max_duration", "max_tokens_per_subagent", "max_total_tokens"):
            if key in patch:
                value = patch[key]
                if not isinstance(value, int) or value <= 0:
                    raise SubagentError(f"{key} must be a positive integer.")
                self._config[key] = value
        for key in ("allow_auto_delegation", "allow_parallel", "allow_tool_execution", "allow_recursive"):
            if key in patch and isinstance(patch[key], bool):
                self._config[key] = patch[key]
        self._save_config()
        return dict(self._config)

    def add_model(self, entry: dict) -> dict:
        cleaned = _validate_model_entry(entry)
        self._config["models"] = [
            model for model in self._config["models"]
            if model.get("display_name") != cleaned["display_name"]
        ]
        self._config["models"].append(cleaned)
        self._save_config()
        return cleaned

    def update_model(self, display_name: str, patch: dict) -> dict:
        for index, model in enumerate(self._config["models"]):
            if model.get("display_name") == display_name:
                merged = dict(model)
                merged.update(patch)
                cleaned = _validate_model_entry(merged)
                self._config["models"][index] = cleaned
                self._save_config()
                return cleaned
        raise SubagentError(f"No model pool entry named {display_name!r}.")

    def remove_model(self, display_name: str) -> dict:
        before = len(self._config["models"])
        self._config["models"] = [
            model for model in self._config["models"]
            if model.get("display_name") != display_name
        ]
        if len(self._config["models"]) == before:
            raise SubagentError(f"No model pool entry named {display_name!r}.")
        self._save_config()
        return {"removed": display_name}

    # ---------- model selection ----------

    def enabled_models(self) -> list[dict]:
        return [model for model in self._config["models"] if model.get("enabled")]

    def available_models(self, main_model: str, main_provider: str) -> list[dict]:
        """Compact model descriptors (no secrets) for the agent to choose from."""
        out = []
        for model in self.enabled_models():
            out.append({
                "display_name": model["display_name"],
                "model": model["model"],
                "provider": model["provider"],
                "context_window": model.get("context_window"),
                "max_output_tokens": model.get("max_output_tokens"),
                "reasoning_support": bool(model.get("reasoning_support")),
                "reasoning_levels": model.get("reasoning_levels") or [],
            })
        if not out:
            out.append({
                "display_name": "Main agent model",
                "model": main_model,
                "provider": main_provider,
                "context_window": None,
                "max_output_tokens": None,
                "reasoning_support": True,
                "reasoning_levels": list(REASONING_LEVELS),
            })
        return out

    def select_model(self, requested_model: str | None, main_model: str, main_base_url: str, main_api_key: str | None) -> tuple[dict, str]:
        """Resolve the model configuration for a subagent.

        Returns (model_config, actual_model_identifier). Raises SubagentError when
        no usable model is available.
        """
        pool = self.enabled_models()
        if not pool:
            # Default to the main agent's configuration.
            return (
                {
                    "display_name": "Main agent model",
                    "provider": "main",
                    "model": main_model,
                    "base_url": main_base_url,
                    "api_key_source": "main",
                    "api_key_ref": "",
                    "context_window": None,
                    "max_output_tokens": None,
                    "reasoning_support": True,
                    "reasoning_levels": list(REASONING_LEVELS),
                    "enabled": True,
                },
                main_model,
            )
        if requested_model:
            for model in pool:
                if model["model"] == requested_model or model["display_name"] == requested_model:
                    return model, model["model"]
            # Requested model is not in the enabled pool: try the configured fallback.
            fallback = self._config.get("fallback_model")
            if fallback:
                for model in pool:
                    if model["model"] == fallback or model["display_name"] == fallback:
                        return model, model["model"]
        default = self._config.get("default_model")
        if default:
            for model in pool:
                if model["model"] == default or model["display_name"] == default:
                    return model, model["model"]
        return pool[0], pool[0]["model"]

    def resolve_api_key(self, model_config: dict) -> str | None:
        """Return the API key for a model config, resolving from keyring if needed.

        Only a reference is stored in the model pool; the actual key comes from the
        main agent's keyring entry or a named custom keyring reference. The key is
        never returned to the frontend.
        """
        source = model_config.get("api_key_source") or "main"
        if source == "main":
            return self.main_api.api_key
        ref = model_config.get("api_key_ref") or ""
        if ref:
            try:
                import keyring
                return keyring.get_password("cal-ai-harness", ref)
            except Exception:
                return None
        return None

    # ---------- lifecycle ----------

    def create_subagent(
        self,
        task: str,
        context: str,
        model: str | None,
        reasoning: str | None,
        tools: list[str] | None,
        max_steps: int | None,
        main_model: str,
        main_base_url: str,
        main_api_key: str | None,
        output_format: str = "report",
        file_ids: list[str] | None = None,
    ) -> Subagent:
        if not isinstance(task, str) or not task.strip():
            raise SubagentError("A subagent task is required.")
        if reasoning and reasoning not in REASONING_LEVELS:
            raise SubagentError(f"Invalid reasoning effort: {reasoning!r}")
        model_config, actual_model = self.select_model(model, main_model, main_base_url, main_api_key)
        reasoning = reasoning or self._config.get("default_reasoning") or "medium"
        steps = max_steps or self._config.get("max_steps") or DEFAULT_MAX_STEPS
        tool_names = self._granted_tools(tools)
        subagent = Subagent(
            subagent_id=uuid.uuid4().hex,
            task=task.strip(),
            context=context or "",
            model_config=model_config,
            reasoning=reasoning,
            tools=tool_names,
            max_steps=steps,
            requested_model=model,
            file_ids=list(file_ids or []),
        )
        with self._lock:
            self._subagents[subagent.id] = subagent
        return subagent

    def _granted_tools(self, tools: list[str] | None) -> list[str]:
        """Resolve the tool allowlist for a subagent under the safety policy."""
        allowed = set(READ_ONLY_NAMES)
        if self._config.get("allow_tool_execution"):
            if tools:
                requested = [tool for tool in tools if tool in SAFE_TOOL_NAMES]
                allowed.update(requested)
            else:
                allowed.update(SAFE_TOOL_NAMES)
        else:
            # Even when tool execution is disabled, the main agent may narrow the
            # read-only set, but never grant write tools.
            if tools:
                allowed = {tool for tool in tools if tool in READ_ONLY_NAMES} or set(READ_ONLY_NAMES)
        return sorted(allowed)

    def running_count(self) -> int:
        with self._lock:
            return sum(1 for sub in self._subagents.values() if sub.status == "running")

    def start(self, subagent: Subagent) -> Subagent:
        if subagent.status in ("running", "completed", "failed", "cancelled"):
            raise SubagentError(f"Subagent {subagent.id} has already started.")
        limit = self._config.get("max_concurrent", DEFAULT_MAX_CONCURRENT)
        if self.running_count() >= limit:
            raise SubagentError(
                f"Concurrency limit of {limit} subagents reached; wait for one to finish."
            )
        subagent.status = "running"
        subagent.started_at = time.time()
        subagent._thread = threading.Thread(
            target=self._run_subagent,
            args=(subagent,),
            daemon=True,
        )
        subagent._thread.start()
        return subagent

    def run(self, subagent: Subagent) -> dict:
        """Start a subagent and wait for it to finish; returns its report."""
        self.start(subagent)
        self._wait(subagent)
        return subagent.report()

    def _wait(self, subagent: Subagent, timeout: float | None = None) -> bool:
        if subagent._thread is None or not subagent._thread.is_alive():
            return True
        subagent._thread.join(timeout=timeout)
        return not subagent._thread.is_alive()

    def _run_subagent(self, subagent: Subagent) -> None:
        model_config = subagent.model_config
        emit_events = []

        def _one_line(text: str, limit: int = 110) -> str:
            line = str(text or "").strip().splitlines()[0] if str(text or "").strip() else ""
            return line[:limit]

        def on_event(event: dict) -> None:
            emit_events.append(event)
            kind = event.get("type")
            if kind == "assistant_message":
                content = event.get("content") or ""
                thinking = event.get("thinking") or ""
                calls = [
                    ((c.get("name") or "tool") + " " + _one_line(c.get("arguments") or "", 80)).strip()
                    for c in (event.get("tool_calls") or []) if isinstance(c, dict)
                ]
                if content.strip() or thinking.strip() or calls:
                    subagent.transcript.append({
                        "role": "assistant",
                        "text": content,
                        "thinking": thinking,
                        "tool_calls": calls,
                    })
                if content.strip():
                    subagent.last_output = _one_line(content)
            elif kind == "tool_call_line":
                call = event.get("call") or {}
                subagent.last_output = _one_line((call.get("name") or "tool") + " " + (call.get("arguments") or ""), 110)
            elif kind == "tool_result":
                result = str(event.get("result") or "")
                subagent.last_output = _one_line((event.get("name") or "tool") + ": " + result, 110)
                subagent.transcript.append({
                    "role": "tool",
                    "name": event.get("name") or "tool",
                    "text": result,
                })
            elif kind == "error":
                message = event.get("message") or "Error"
                subagent.last_output = _one_line(message, 110)
                subagent.transcript.append({"role": "error", "text": message})
            self.emit({"type": "subagent_event", "subagent_id": subagent.id, "event": event})

        # Each subagent gets its own compact context index, never the main
        # agent's conversation. It can activate skills and references itself.
        data_dir = getattr(self.skill_manager, "data_dir", None) or getattr(self.store, "directory", None)
        context = ContextManager(
            self.project_folder,
            data_dir=data_dir,
            skill_manager=self.skill_manager,
        )
        delegated_tools = list(subagent.tools) + sorted(READ_ONLY_CONTEXT_TOOLS) + sorted(FILE_TOOL_NAMES)
        if self.skill_manager is not None:
            delegated_tools += sorted(SKILL_TOOL_NAMES)
        system_prompt = context.subagent_prompt(subagent.task, delegated_tools)
        system_prompt += (
            "\n\nWhen you finish, return a concise report with: findings, completed work, "
            "important decisions, relevant file paths, remaining work, and needed references."
        )
        user_prompt = subagent.task
        if subagent.context:
            user_prompt += "\n\nRelevant context:\n" + subagent.context
        subagent.transcript.append({"role": "user", "text": user_prompt})

        # Build the ordered model chain: requested/default first, then the
        # configured fallback, so a failed model can be retried on a fallback.
        chain = [model_config]
        fallback = self._config.get("fallback_model")
        if fallback:
            for candidate in self.enabled_models():
                if (
                    candidate["model"] == fallback
                    or candidate["display_name"] == fallback
                ) and candidate["model"] != model_config["model"]:
                    chain.append(candidate)
                    break

        start = time.time()
        clients: list = []
        active_model_config = model_config
        last_agent = None
        try:
            for model_cfg in chain:
                active_model_config = model_cfg
                client, wrapped = self._make_wrapped_api(model_cfg, subagent)
                clients.append(client)
                agent = Agent(
                    api=client,
                    project_folder=self.project_folder,
                    mode="Act",
                    model=model_cfg["model"],
                    store=None,
                    session_id=None,
                    emit=on_event,
                    approval="Auto",
                    persistent=False,
                    skill_manager=self.skill_manager,
                    allowed_tools=delegated_tools,
                    max_steps=subagent.max_steps,
                    system_prompt=system_prompt,
                    subagent=True,
                    file_ids=subagent.file_ids,
                    file_store=self.store,
                )
                last_agent = agent
                subagent.agent = agent
                try:
                    agent.run(user_prompt)
                    if not agent.errors and agent.final_content:
                        break
                    # The model failed (recorded in agent.errors); try fallback.
                    subagent.limitations.append(
                        "Model " + model_cfg["model"] + " failed: "
                        + "; ".join(agent.errors or ["no response"])
                    )
                except Exception as exc:
                    subagent.errors.append(f"{type(exc).__name__}: {exc}")
        finally:
            elapsed = time.time() - start
            subagent.finished_at = time.time()
            if last_agent is not None:
                subagent.step_count = last_agent.tool_call_count
                subagent.usage = last_agent.final_usage or {}
                subagent.actual_reasoning = subagent.reasoning
                subagent.result = last_agent.final_content
                subagent.summary = (last_agent.final_content or "")[:500]
                subagent.errors.extend(last_agent.errors)
                tool_names = []
                for entry in getattr(last_agent, "_completed_tools", []):
                    name = entry.get("name")
                    if name in ("write_file", "edit_file") and name not in tool_names:
                        tool_names.append(name)
                subagent.completed_work = tool_names
                subagent.references = last_agent.context.active_ids()[:20]
                changes = []
                for entry in getattr(last_agent, "_completed_tools", []):
                    result_text = str(entry.get("result") or "")
                    if entry.get("name") in ("write_file", "edit_file"):
                        first_line = result_text.splitlines()[0] if result_text else ""
                        if first_line and first_line not in changes:
                            changes.append(first_line)
                subagent.decisions = changes[:10]
                if last_agent.status == "failed" or not last_agent.final_content:
                    subagent.remaining_work = ["Task did not reach a final answer."]
            subagent.actual_model = active_model_config["model"]
            if subagent.errors:
                subagent.status = "failed"
            elif last_agent is not None and last_agent.final_content:
                subagent.status = "completed"
            else:
                subagent.status = "failed"
                if not subagent.errors:
                    subagent.errors.append("Subagent produced no final response.")
            if elapsed > self._config.get("max_duration", DEFAULT_MAX_DURATION):
                subagent.status = "failed"
                subagent.errors.append(
                    f"Subagent exceeded the {self._config.get('max_duration')}s duration limit."
                )
                subagent.limitations.append("duration limit")
            for client in clients:
                try:
                    client.close()
                except Exception:
                    pass
            self._persist_run(subagent)
            self.emit({"type": "subagent_done", "subagent_id": subagent.id, "status": subagent.status})

    def _make_wrapped_api(self, model_config: dict, subagent: Subagent):
        """Create an ApiClient for a model and wrap stream to add reasoning/max_tokens."""
        base_url = model_config.get("base_url") or self.main_api.base_url
        api_key = self.resolve_api_key(model_config)
        if self.api_factory is not None:
            client = self.api_factory(base_url=base_url, api_key=api_key)
        else:
            client = ApiClient(base_url=base_url, api_key=api_key)
        fields = reasoning_parameter_for(base_url, subagent.reasoning) if subagent.reasoning else None
        effort = None
        extra_fields = {}
        if fields:
            if "reasoning_effort" in fields:
                effort = subagent.reasoning
            elif "thinking" in fields:
                extra_fields["thinking"] = fields["thinking"]
        original = client.stream

        def stream_with_options(messages, tools, model, on_event, should_cancel=None, **_):
            return original(
                messages, tools, model, on_event,
                should_cancel=should_cancel,
                reasoning_effort=effort,
                max_tokens=model_config.get("max_output_tokens"),
                extra=extra_fields or None,
            )

        client.stream = stream_with_options  # type: ignore[method-assign]
        return client, original

    # ---------- monitoring ----------

    def list_subagents(self) -> list[dict]:
        with self._lock:
            return [sub.to_dict() for sub in self._subagents.values()]

    def get_subagent(self, subagent_id: str) -> Subagent | None:
        with self._lock:
            return self._subagents.get(subagent_id)

    def get_result(self, subagent_id: str) -> dict:
        subagent = self.get_subagent(subagent_id)
        if subagent is None:
            raise SubagentError(f"Unknown subagent: {subagent_id}")
        if subagent.status in ("running", "pending"):
            raise SubagentError(f"Subagent {subagent_id} has not finished yet.")
        return subagent.report()

    def wait_for(self, subagent_id: str, timeout: float | None = None) -> dict:
        subagent = self.get_subagent(subagent_id)
        if subagent is None:
            raise SubagentError(f"Unknown subagent: {subagent_id}")
        self._wait(subagent, timeout=timeout)
        return subagent.report()

    def cancel(self, subagent_id: str) -> dict:
        subagent = self.get_subagent(subagent_id)
        if subagent is None:
            raise SubagentError(f"Unknown subagent: {subagent_id}")
        if subagent.status in ("completed", "failed", "cancelled"):
            return {"subagent_id": subagent_id, "status": subagent.status}
        subagent.status = "cancelled"
        subagent.finished_at = time.time()
        if subagent.agent is not None:
            try:
                subagent.agent.stop()
            except Exception:
                pass
        if subagent._thread is not None and subagent._thread.is_alive():
            subagent._thread = None
        return {"subagent_id": subagent_id, "status": "cancelled"}

    def usage_summary(self) -> dict:
        total_in = 0
        total_out = 0
        running = 0
        completed = 0
        failed = 0
        for sub in self._subagents.values():
            usage = sub.usage or {}
            total_in += int(usage.get("prompt_tokens", 0) or 0)
            total_out += int(usage.get("completion_tokens", 0) or 0)
            if sub.status == "running":
                running += 1
            elif sub.status == "completed":
                completed += 1
            elif sub.status == "failed":
                failed += 1
        return {
            "input_tokens": total_in,
            "output_tokens": total_out,
            "running": running,
            "completed": completed,
            "failed": failed,
        }

    def _persist_run(self, subagent: Subagent) -> None:
        if not self.store:
            return
        try:
            self.store.save_subagent_run(
                subagent.id,
                subagent.task,
                subagent.status,
                subagent.actual_model or subagent.model_config.get("model", ""),
                subagent.actual_reasoning or subagent.reasoning or "",
                subagent.report(),
            )
        except Exception:
            pass

    def recover_after_restart(self) -> dict:
        """Mark any subagent left 'running' or 'pending' as interrupted after a restart."""
        recovered = []
        with self._lock:
            for sub in self._subagents.values():
                if sub.status in ("running", "pending"):
                    sub.status = "failed"
                    sub.finished_at = time.time()
                    sub.errors.append("Interrupted by application restart.")
                    sub.limitations.append("interrupted")
                    recovered.append(sub.id)
        if self.store:
            try:
                self.store.recover_subagent_runs()
            except Exception:
                pass
        return {"recovered": recovered}

    def load_persisted_runs(self) -> list[dict]:
        """Load finished subagent reports from the persistent store (best effort)."""
        if not self.store:
            return []
        try:
            return self.store.list_subagent_runs()
        except Exception:
            return []
