"""Classify the recorded experiments without invoking LangChain or LangGraph."""

import json
from collections import Counter
from pathlib import Path


def counts(case, model_calls, **tools):
    actual = {name: count for name, count in case["tool_executions"].items() if count}
    return case["model_calls"] == model_calls and actual == tools


def returned(case, message_type="ai"):
    return case["finish"] == "return" and case["last_message_type"] == message_type


def has_tool(messages, call_id, status, text=""):
    return any(
        message["call_id"] == call_id and message["status"] == status
        and text in message["content"].lower()
        for message in messages
    )


def classify(cases):
    h1 = cases.get("H1")
    h2 = cases.get("H2")
    h4 = cases.get("H4")
    h7a = cases.get("H7a")
    h7d = cases.get("H7d")
    h7e = cases.get("H7e")
    h8 = cases.get("H8")
    checks = {
        "H1": h1 and h1["compiled_limit"] == 9999 and h1["runtime_limits"] == [9999, 7]
        and returned(h1["default"]) and returned(h1["override_cumulative"])
        and counts(h1["default"], 2, tick=1) and counts(h1["override_cumulative"], 4, tick=2),
        "H2": h2 and h2["finish"] == "config_only"
        and h2["recursion_limit"] == int(h2["environment"] or 10007),
        "H3": (case := cases.get("H3")) and returned(case) and counts(case, 42, tick=41),
        "H4": h4 and h4["exception"] == "GraphRecursionError" and counts(h4, 4, tick=4),
        "H5a": (case := cases.get("H5a")) and returned(case) and counts(case, 5, tick=5)
        and case["default_behavior"] == "end" and "exceeded" in case["last_ai_content"].lower(),
        "H5b": (case := cases.get("H5b")) and counts(case, 5, tick=5)
        and case["exception"] == "ModelCallLimitExceededError",
        "H6": (case := cases.get("H6")) and case["exception"] == "ValueError"
        and case["default_behavior"] == "continue",
        "H6a": (case := cases.get("H6a")) and returned(case) and counts(case, 5, tick=3)
        and has_tool(case["last_model_tool_inputs"], "call-4-1", "error", "exceeded"),
        "H6b": (case := cases.get("H6b")) and returned(case) and counts(case, 4, tick=3)
        and "exceeded" in case["last_ai_content"].lower()
        and has_tool(case["tool_results"], "call-4-1", "error", "exceeded")
        and has_tool(case["tool_results"], "call-4-2", "error", "before this tool call could run"),
        "H7a": h7a and (
            "checkpointer" in (h7a["initial"]["exception_message"] or "").lower()
            or (h7a["initial"]["finish"] == "interrupt"
                and "checkpointer" in (h7a.get("resume", {}).get("exception_message") or "").lower())
        ),
        "H7b": (case := cases.get("H7b")) and counts(case, 1) and case["finish"] == "interrupt"
        and len(case["interrupts"]) == 1
        and [request["name"] for request in case["interrupts"][0]["payload"]["action_requests"]]
        == ["book"],
        "H7c": (case := cases.get("H7c")) and returned(case) and counts(case, 2, book=1, status=1),
        "H7d": h7d and returned(h7d["resume"]) and counts(h7d["resume"], 2, status=1)
        and has_tool(h7d["resume"]["last_model_tool_inputs"], "call-1-1", "error", "rejected"),
        "H7e": h7e and h7e["initial"]["finish"] == "interrupt"
        and counts(h7e["initial"], 1, status=1) and returned(h7e["resume"])
        and counts(h7e["resume"], 2, book=1, status=1),
        "H8": h8 and returned(h8["single"], "tool") and counts(h8["single"], 1, direct=1)
        and returned(h8["mixed"]) and counts(h8["mixed"], 2, direct=1, status=1)
        and {item["name"] for item in h8["mixed"]["last_model_tool_inputs"]} == {"direct", "status"},
    }
    return {
        name: "无法运行" if name not in cases else
        "不支持" if not supported else "记录" if name == "H7d" else "支持"
        for name, supported in checks.items()
    }


def main():
    results = Path(__file__).resolve().parents[1] / "results"
    observations = json.loads((results / "observations.json").read_text(encoding="utf-8"))
    cases = observations["hypotheses"]
    verdicts = classify(cases)
    summary = {
        "python": observations["python"],
        "versions": observations["versions"],
        "observations_file": "observations.json",
        "hypotheses": verdicts,
    }
    (results / "summary.json").write_text(
        json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    totals = Counter(verdicts.values())
    print("  ".join(f"{label} {totals[label]}" for label in ("支持", "不支持", "记录", "无法运行")))


if __name__ == "__main__":
    main()
