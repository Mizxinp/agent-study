"""Offline experiments using the public invoke and resume entry points."""

import json
import os
import platform
import socket
from collections import Counter
from collections.abc import Iterator
from importlib.metadata import version
from itertools import repeat
from pathlib import Path
from typing import TypedDict

import pytest
from langchain.agents import create_agent
from langchain.agents.middleware import (
    HumanInTheLoopMiddleware,
    ModelCallLimitMiddleware,
    ToolCallLimitMiddleware,
)
from langchain.agents.middleware.model_call_limit import ModelCallLimitExceededError
from langchain.tools import ToolRuntime, tool
from langchain_core.language_models import BaseChatModel
from langchain_core.messages import AIMessage, ToolMessage
from langchain_core.outputs import ChatGeneration, ChatResult
from langgraph._internal._config import ensure_config
from langgraph.checkpoint.memory import InMemorySaver
from langgraph.errors import GraphRecursionError
from langgraph.graph import START, StateGraph
from langgraph.types import Command
from langsmith import tracing_context

INPUT = {"messages": [{"role": "user", "content": "Run the local experiment."}]}
THREAD = {"configurable": {"thread_id": "review"}}


def tool_result(message):
    return {
        "name": message.name,
        "call_id": message.tool_call_id,
        "status": message.status,
        "content": message.content,
    }


class ScriptedModel(BaseChatModel):
    batches: Iterator[tuple[str, ...]]
    steps: list[int | None] = []
    last_tool_inputs: list[dict] = []

    @property
    def _llm_type(self):
        return "local-script"

    def bind_tools(self, tools, **kwargs):
        return self

    def _generate(self, messages, stop=None, run_manager=None, **kwargs):
        metadata = run_manager.metadata if run_manager else {}
        self.steps.append(metadata.get("langgraph_step"))
        self.last_tool_inputs = [
            tool_result(message) for message in messages if isinstance(message, ToolMessage)
        ]
        calls = [
            {"name": name, "args": {}, "id": f"call-{len(self.steps)}-{index}"}
            for index, name in enumerate(next(self.batches, ()), 1)
        ]
        message = AIMessage(content="" if calls else "Script exhausted.", tool_calls=calls)
        return ChatResult(generations=[ChatGeneration(message=message)])


class Experiment:
    def __init__(self, batches):
        self.model = ScriptedModel(batches=iter(batches), cache=False)
        self.counts = Counter()
        self.tick_steps = []
        self.limits = []

        @tool
        def tick(runtime: ToolRuntime) -> str:
            """Record one successful tick."""
            self.counts["tick"] += 1
            self.tick_steps.append(runtime.config["metadata"].get("langgraph_step"))
            self.limits.append(runtime.config["recursion_limit"])
            return "tick"

        @tool
        def book() -> str:
            """Record a simulated booking."""
            self.counts["book"] += 1
            return "booked"

        @tool
        def status() -> str:
            """Return a simulated status."""
            self.counts["status"] += 1
            return "ready"

        @tool(return_direct=True)
        def direct() -> str:
            """Return directly to the caller."""
            self.counts["direct"] += 1
            return "direct result"

        self.tools = {item.name: item for item in (tick, book, status, direct)}

    def agent(self, *names, **kwargs):
        return create_agent(self.model, [self.tools[name] for name in names], **kwargs)

    def snapshot(self, result=None, error=None):
        messages = result.value["messages"] if result else []
        interrupts = result.interrupts if result else ()
        last = messages[-1] if messages else None
        final_tool_results = [
            tool_result(message) for message in messages if isinstance(message, ToolMessage)
        ]
        return {
            "model_calls": len(self.model.steps),
            "tool_executions": {name: self.counts[name] for name in self.tools},
            "exception": type(error).__name__ if error else None,
            "exception_message": str(error) if error else None,
            "finish": "exception" if error else "interrupt" if interrupts else "return",
            "last_message_type": last.type if last else None,
            "last_ai_content": last.content if isinstance(last, AIMessage) else None,
            "last_ai_pending_calls": len(last.tool_calls) if isinstance(last, AIMessage) else None,
            "interrupts": [
                {
                    "type": type(item).__name__,
                    "payload": item.value,
                    "has_response_schema": getattr(item, "response_schema", None) is not None,
                } for item in interrupts
            ],
            "model_steps": list(self.model.steps),
            "tick_steps": list(self.tick_steps),
            "tool_results": final_tool_results,
            "last_model_tool_inputs": self.model.last_tool_inputs,
        }


@pytest.fixture(autouse=True)
def offline(monkeypatch):
    def blocked(*args, **kwargs):
        raise AssertionError("Network access is disabled for this experiment")

    monkeypatch.setattr(socket.socket, "connect", blocked)
    monkeypatch.setattr(socket.socket, "connect_ex", blocked)
    monkeypatch.setattr(socket, "getaddrinfo", blocked)
    with tracing_context(enabled=False):
        yield


@pytest.fixture(scope="session")
def observations():
    cases = {}
    yield cases
    packages = ("langchain", "langgraph", "langchain-core", "langgraph-prebuilt",
                "langgraph-checkpoint", "pytest")
    payload = {
        "python": platform.python_version(),
        "versions": {name: version(name) for name in packages},
        "hypotheses": cases,
    }
    path = Path(__file__).parent / "results" / "observations.json"
    path.parent.mkdir(exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2, sort_keys=True) + "\n",
                    encoding="utf-8")


def test_agent_recursion_config(observations):
    experiment = Experiment([("tick",), (), ("tick",)])
    agent = experiment.agent("tick")
    default = agent.invoke(INPUT, version="v2")
    first = experiment.snapshot(default)
    override = agent.invoke(INPUT, {"recursion_limit": 7}, version="v2")
    observations["H1"] = {
        "compiled_limit": agent.config["recursion_limit"],
        "runtime_limits": experiment.limits,
        "default": first,
        "override_cumulative": experiment.snapshot(override),
    }
    assert experiment.limits == [9999, 7]
    assert not default.interrupts and not override.interrupts
    assert len(experiment.model.steps) == 4 and experiment.counts["tick"] == 2


def test_bare_graph_config(observations):
    class State(TypedDict):
        count: int

    graph = StateGraph(State)
    graph.add_node("increment", lambda state: {"count": state["count"] + 1})
    graph.add_edge(START, "increment")
    graph.add_edge("increment", "increment")
    compiled = graph.compile()
    setting = os.getenv("LANGGRAPH_DEFAULT_RECURSION_LIMIT")
    limit = ensure_config(compiled.config)["recursion_limit"]
    observations["H2"] = dict(
        model_calls=0, tool_executions={}, exception=None, finish="config_only",
        environment=setting, recursion_limit=limit,
    )
    assert limit == (10007 if setting is None else int(setting))


def test_long_loop(observations):
    experiment = Experiment(repeat(("tick",), 41))
    result = experiment.agent("tick").invoke(INPUT, {"recursion_limit": 90}, version="v2")
    observations["H3"] = experiment.snapshot(result) | {"recursion_limit": 90}
    assert len(experiment.model.steps) == 42 and experiment.counts["tick"] == 41
    assert not result.interrupts and not result.value["messages"][-1].tool_calls


def test_low_recursion_limit(observations):
    experiment = Experiment(repeat(("tick",)))
    with pytest.raises(GraphRecursionError) as caught:
        experiment.agent("tick").invoke(INPUT, {"recursion_limit": 8}, version="v2")
    observations["H4"] = experiment.snapshot(error=caught.value) | {"recursion_limit": 8}
    assert experiment.model.steps == [1, 3, 5, 7]
    assert experiment.tick_steps == [2, 4, 6, 8]


@pytest.mark.parametrize("behavior,key", [("end", "H5a"), ("error", "H5b")])
def test_model_limit(observations, behavior, key):
    experiment = Experiment(repeat(("tick",)))
    middleware = ModelCallLimitMiddleware(run_limit=5, exit_behavior=behavior)
    agent = experiment.agent("tick", middleware=[middleware])
    if behavior == "error":
        with pytest.raises(ModelCallLimitExceededError) as caught:
            agent.invoke(INPUT, {"recursion_limit": 32}, version="v2")
        observed = experiment.snapshot(error=caught.value)
    else:
        result = agent.invoke(INPUT, {"recursion_limit": 32}, version="v2")
        observed = experiment.snapshot(result)
        assert isinstance(result.value["messages"][-1], AIMessage)
        assert "exceeded" in observed["last_ai_content"].lower()
    default = ModelCallLimitMiddleware(run_limit=5).exit_behavior
    observations[key] = observed | {"default_behavior": default}
    assert default == "end"
    assert observed["model_calls"] == observed["tool_executions"]["tick"] == 5


def test_tool_limit_constructor(observations):
    with pytest.raises(ValueError) as caught:
        ToolCallLimitMiddleware()
    default = ToolCallLimitMiddleware(run_limit=3).exit_behavior
    observations["H6"] = Experiment([]).snapshot(error=caught.value) | {
        "default_behavior": default, "finish": "constructor_exception",
    }
    assert default == "continue"


def test_tool_limit_continue(observations):
    experiment = Experiment(repeat(("tick",), 4))
    limiter = ToolCallLimitMiddleware(run_limit=3, exit_behavior="continue")
    result = experiment.agent("tick", middleware=[limiter]).invoke(INPUT, version="v2")
    observed = experiment.snapshot(result)
    observations["H6a"] = observed
    blocked = observed["last_model_tool_inputs"][-1]
    assert observed["model_calls"] == 5 and experiment.counts["tick"] == 3
    assert blocked["call_id"] == "call-4-1" and blocked["status"] == "error"
    assert "exceeded" in blocked["content"].lower()
    assert not result.interrupts and not result.value["messages"][-1].tool_calls


def test_tool_limit_end(observations):
    experiment = Experiment([("tick",)] * 3 + [("tick", "status")])
    # Filter to tick so status would be eligible without the end policy.
    limiter = ToolCallLimitMiddleware(run_limit=3, exit_behavior="end", tool_name="tick")
    result = experiment.agent("tick", "status", middleware=[limiter]).invoke(INPUT, version="v2")
    observed = experiment.snapshot(result)
    observations["H6b"] = observed
    assert observed["model_calls"] == 4 and experiment.counts == {"tick": 3}
    blocked = {item["name"]: item for item in observed["tool_results"][-2:]}
    assert blocked["tick"]["call_id"] == "call-4-1" and "exceeded" in blocked["tick"]["content"]
    assert blocked["status"]["call_id"] == "call-4-2"
    assert blocked["status"]["status"] == "error"
    assert "before this tool call could run" in blocked["status"]["content"]
    assert "exceeded" in observed["last_ai_content"].lower()
    assert not result.interrupts


def review_agent(experiment, *, saver=None, **kwargs):
    middleware = HumanInTheLoopMiddleware(interrupt_on={"book": True}, **kwargs)
    return experiment.agent("book", "status", middleware=[middleware], checkpointer=saver)


def test_hitl_without_saver(observations):
    experiment = Experiment([("book", "status")])
    agent = review_agent(experiment)
    try:
        result = agent.invoke(INPUT, THREAD, version="v2")
    except (RuntimeError, ValueError) as error:
        observations["H7a"] = {"initial": experiment.snapshot(error=error)}
        assert "checkpointer" in str(error).lower()
    else:
        initial = experiment.snapshot(result)
        with pytest.raises((RuntimeError, ValueError), match="(?i)checkpointer") as caught:
            agent.invoke(Command(resume={"decisions": [{"type": "approve"}]}), THREAD,
                         version="v2")
        observations["H7a"] = {
            "initial": initial, "resume": experiment.snapshot(error=caught.value),
        }
        assert len(result.interrupts) == 1
    assert len(experiment.model.steps) == 1 and not experiment.counts


@pytest.mark.parametrize("decision", ["approve", "reject"])
def test_hitl_batched(observations, decision):
    experiment = Experiment([("book", "status")])
    agent = review_agent(experiment, saver=InMemorySaver())
    paused = agent.invoke(INPUT, THREAD, version="v2")
    initial = experiment.snapshot(paused)
    assert len(paused.interrupts) == 1 and not experiment.counts
    assert [item["name"] for item in paused.interrupts[0].value["action_requests"]] == ["book"]
    review = {"type": decision}
    if decision == "reject":
        review["message"] = "Booking denied by reviewer."
    resumed = agent.invoke(Command(resume={"decisions": [review]}), THREAD, version="v2")
    observed = experiment.snapshot(resumed)
    assert not resumed.interrupts and observed["model_calls"] == 2
    assert experiment.counts["status"] == 1
    if decision == "approve":
        observations["H7b"] = initial
        observations["H7c"] = observed
        assert experiment.counts["book"] == 1
    else:
        observations["H7d"] = {"initial": initial, "resume": observed}
        assert experiment.counts["book"] == 0
        assert any(item["call_id"] == "call-1-1" and review["message"] in item["content"]
                   for item in observed["last_model_tool_inputs"])


def test_hitl_per_call(observations):
    experiment = Experiment([("book", "status")])
    agent = review_agent(experiment, saver=InMemorySaver(), interrupt_mode="per_call")
    paused = agent.invoke(INPUT, THREAD, version="v2")
    initial = experiment.snapshot(paused)
    assert len(paused.interrupts) == 1 and experiment.counts["book"] == 0
    interrupt = paused.interrupts[0]
    resumed = agent.invoke(Command(resume={interrupt.id: {"type": "approve"}}), THREAD,
                           version="v2")
    observations["H7e"] = {"initial": initial, "resume": experiment.snapshot(resumed)}
    assert not resumed.interrupts and experiment.counts["book"] == 1


def test_return_direct(observations):
    cases = {}
    for label, batch in (("single", ("direct",)), ("mixed", ("direct", "status"))):
        experiment = Experiment([batch])
        result = experiment.agent("direct", "status").invoke(INPUT, version="v2")
        cases[label] = experiment.snapshot(result)
        assert not result.interrupts and experiment.counts["direct"] == 1
    observations["H8"] = cases
    assert cases["mixed"]["tool_executions"]["status"] == 1
