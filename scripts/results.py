#!/usr/bin/env python3
"""Compute the RESULTS.md figures from Harbor run folders and router traces only (SPEC §6).

Layout: one Harbor job per configuration, named after it:
    harbor run ... -o runs/heldout --job-name A     (and B, Best)
gives runs/heldout/<config>/<task>__<suffix>/ for each trial.

For each configuration: tasks passed out of the total; reference cost per passed task split
into cached input, uncached input and output (pricing.json, $0 actually paid); cache hit rate;
median latency per LLM call (Pi's durationMs; the router's spacing wait comes before it);
wall-clock time per task (Harbor's agent_execution, waits included); switches; spacing
waits; Jev fallback share. Each Best trial also gets a receipt.json built from its trace.

    python3 scripts/results.py runs/heldout [--heldout HELDOUT.md] [--write-receipts]

--write-receipts also writes traces/heldout/<task>.jsonl: the Best trace with each decision's
`outcome` filled from the verifier (reward, passed, ended_by_429).

A number with no file behind it is not printed: a missing trace or usage shows as "n/a".
"""

from __future__ import annotations

import argparse
import json
import re
import statistics
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PRICING = json.loads((ROOT / "plugin" / "pricing.json").read_text())["models"]
TASK_ID = re.compile(r"\b[\w.-]+__[\w.-]+-\d+\b")


def read_jsonl(path: Path) -> list[dict]:
    out = []
    for line in path.read_text().splitlines():
        try:
            out.append(json.loads(line))
        except json.JSONDecodeError:
            continue  # Pi's log mixes JSON events with plain lines
    return out


def task_of(trial: Path, result: dict) -> str:
    name = result.get("task_name") or trial.name.rpartition("__")[0]
    return name.split("/")[-1]


def trial_figures(trial: Path) -> dict:
    result = json.loads((trial / "result.json").read_text())
    rewards = (result.get("verifier_result") or {}).get("rewards") or {}
    reward = rewards.get("reward")
    ex = result.get("exception_info") or {}
    agent = result.get("agent_execution") or {}

    decisions = []
    for f in sorted((trial / "agent" / "pi" / "sessions").glob("router-trace*.jsonl")):
        decisions += [r for r in read_jsonl(f) if r.get("type") == "decision"]

    cost = {"cached": 0.0, "uncached": 0.0, "output": 0.0}
    tokens = {"input": 0, "cached": 0, "output": 0}
    by_model: dict[str, dict] = {}
    for d in decisions:
        u = d.get("usage_reported")
        model = d["decision"]["model"]
        if not u or model not in PRICING:
            continue
        p = PRICING[model]
        uncached = u["input"] - u["cached"]
        c = {
            "cached": u["cached"] * p["cached_read"] / 1e6,
            "uncached": uncached * p["input"] / 1e6,
            "output": u["output"] * p["output"] / 1e6,
        }
        for k in cost:
            cost[k] += c[k]
        for k in tokens:
            tokens[k] += u[k]
        m = by_model.setdefault(model, {"calls": 0, "input": 0, "cached": 0, "output": 0, "cost_usd": 0.0})
        m["calls"] += 1
        for k in ("input", "cached", "output"):
            m[k] += u[k]
        m["cost_usd"] += sum(c.values())

    latencies, errors = [], []
    log = trial / "agent" / "pi.txt"
    if log.exists():
        for e in read_jsonl(log):
            m = e.get("message") or {}
            if e.get("type") != "message_end" or m.get("role") != "assistant":
                continue
            if m.get("stopReason") in ("toolUse", "stop", "length") and m.get("durationMs"):
                latencies.append(m["durationMs"] / 1000)
            if m.get("stopReason") == "error":
                errors.append(m.get("errorMessage") or "")

    wall = None
    if agent.get("started_at") and agent.get("finished_at"):
        from datetime import datetime

        t0 = datetime.fromisoformat(agent["started_at"].replace("Z", "+00:00"))
        t1 = datetime.fromisoformat(agent["finished_at"].replace("Z", "+00:00"))
        wall = (t1 - t0).total_seconds()

    rate_limited = any(re.search(r"\b429\b", e) for e in errors[-1:])  # the error that ended the run
    return {
        "task": task_of(trial, result),
        "trial": str(trial.relative_to(ROOT)) if trial.is_relative_to(ROOT) else str(trial),
        "reward": reward,
        "passed": reward is not None and reward >= 1,
        "exception": ex.get("exception_type"),
        "rate_limited": rate_limited,
        "has_trace": bool(decisions),
        "calls": len(decisions),
        "switches": sum(1 for d in decisions if d["decision"].get("switched") and d.get("level") == "call"),
        "wait_s": sum(d.get("wait_ms", 0) for d in decisions) / 1000,
        "jev_fallbacks": sum(1 for d in decisions if d["engine"]["id"] == "jev" and d["engine"]["status"] == "fallback"),
        "jev_calls": sum(1 for d in decisions if d["engine"]["id"] == "jev"),
        "rules": sorted({d["policy"]["rule"] for d in decisions}),
        "cost": cost,
        "tokens": tokens,
        "by_model": by_model,
        "latencies": latencies,
        "wall_s": wall,
    }


def receipt(t: dict) -> dict:
    """What the engineer sees after a Best task (R7): models used, spend, switches, waits."""
    return {
        "task": t["task"],
        "reward": t["reward"],
        "calls": t["calls"],
        "switches": t["switches"],
        "rules_used": t["rules"],
        "reference_cost_usd": round(sum(t["cost"].values()), 6),
        "actual_cost_usd": 0,
        "cost_split_usd": {k: round(v, 6) for k, v in t["cost"].items()},
        "tokens": t["tokens"],
        "by_model": {m: {**v, "cost_usd": round(v["cost_usd"], 6)} for m, v in t["by_model"].items()},
        "spacing_wait_s": round(t["wait_s"], 1),
        "note": "Reference prices from plugin/pricing.json; all calls ran on free keys ($0 paid). Built by scripts/results.py from the router trace.",
    }


def fmt(x, spec=".4f", na="n/a"):
    return na if x is None else format(x, spec)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("runs", type=Path, help="folder holding one Harbor job per config (A, B, Best)")
    ap.add_argument("--heldout", type=Path, help="HELDOUT.md: only these task ids are reported")
    ap.add_argument("--write-receipts", action="store_true", help="write receipt.json into each Best trial")
    args = ap.parse_args()

    heldout = sorted(set(TASK_ID.findall(args.heldout.read_text()))) if args.heldout else None
    configs = [c for c in ("A", "B", "Best") if (args.runs / c).is_dir()]
    if not configs:
        print(f"No A, B or Best job folders under {args.runs}", file=sys.stderr)
        return 1

    rows, per_task, notes = [], {}, []
    for config in configs:
        # A trial folder holds agent/ next to result.json; jobs may nest one level (A runs one job per day).
        trials = [trial_figures(p.parent) for p in sorted((args.runs / config).rglob("result.json")) if (p.parent / "agent").is_dir()]
        if heldout is not None:
            outside = sorted({t["task"] for t in trials} - set(heldout))
            if outside:
                notes.append(f"{config}: ignored {len(outside)} trial(s) not in HELDOUT.md: {', '.join(outside)}")
            trials = [t for t in trials if t["task"] in heldout]
        if config == "Best" and args.write_receipts:
            out_dir = ROOT / "traces" / "heldout"
            out_dir.mkdir(parents=True, exist_ok=True)
            for t in trials:
                (ROOT / t["trial"] / "receipt.json").write_text(json.dumps(receipt(t), indent=2) + "\n")
                # traces/: one record per Best decision, with the task outcome joined from the verifier.
                outcome = {"reward": t["reward"], "passed": t["passed"], "ended_by_429": t["rate_limited"]}
                lines = []
                for f in sorted((ROOT / t["trial"] / "agent" / "pi" / "sessions").glob("router-trace*.jsonl")):
                    for r in read_jsonl(f):
                        if r.get("type") == "decision":
                            r["outcome"] = outcome
                        lines.append(json.dumps(r))
                (out_dir / f"{t['task']}.jsonl").write_text("\n".join(lines) + "\n")
        missing = sorted(set(heldout) - {t["task"] for t in trials}) if heldout else []
        if missing:
            notes.append(f"{config}: not run on {len(missing)} held-out id(s): {', '.join(missing)}")
        if any(not t["has_trace"] for t in trials):
            notes.append(f"{config}: {sum(not t['has_trace'] for t in trials)} trial(s) without a router trace; their cost is n/a")
        for t in trials:
            per_task.setdefault(t["task"], {})[config] = t

        passed = [t for t in trials if t["passed"]]
        total_cost = {k: sum(t["cost"][k] for t in trials) for k in ("cached", "uncached", "output")}
        inp = sum(t["tokens"]["input"] for t in trials)
        lat = [x for t in trials for x in t["latencies"]]
        walls = [t["wall_s"] for t in trials if t["wall_s"] is not None]
        jev = sum(t["jev_calls"] for t in trials)
        per_pass = (lambda k: total_cost[k] / len(passed)) if passed else (lambda k: None)
        rows.append({
            "config": config,
            "passed": f"{len(passed)} / {len(heldout) if heldout else len(trials)}",
            "run": len(trials),
            "cost_total": sum(total_cost.values()) if any(t["has_trace"] for t in trials) else None,
            "cpp": {k: per_pass(k) for k in total_cost},
            "cpp_total": (sum(total_cost.values()) / len(passed)) if passed else None,
            "cache_hit": (sum(t["tokens"]["cached"] for t in trials) / inp) if inp else None,
            "lat_med": statistics.median(lat) if lat else None,
            "wall_med": statistics.median(walls) if walls else None,
            "switches": sum(t["switches"] for t in trials),
            "wait_s": sum(t["wait_s"] for t in trials),
            "rate_limited": sum(t["rate_limited"] for t in trials),
            "jev_fallback": (sum(t["jev_fallbacks"] for t in trials) / jev) if jev else None,
        })

    print(f"Source: {args.runs} (Harbor result.json, agent/pi.txt, router traces); prices plugin/pricing.json, reference only ($0 paid).\n")
    print("| Config | Passed | Ref. cost per passed task (cached / uncached / output = total, USD) | Ref. cost, all tasks | Cache hit rate | Median latency per call (s) | Median wall-clock per task (s) | Switches | Spacing wait (s) | Ended by 429 |")
    print("|---|---|---|---|---|---|---|---|---|---|")
    for r in rows:
        c = r["cpp"]
        cpp = "n/a (no trace)" if r["cost_total"] is None else "no task passed" if r["cpp_total"] is None else f"{fmt(c['cached'])} / {fmt(c['uncached'])} / {fmt(c['output'])} = **{fmt(r['cpp_total'])}**"
        print(f"| {r['config']} | {r['passed']} | {cpp} | {fmt(r['cost_total'])} | {fmt(r['cache_hit'], '.1%')} | {fmt(r['lat_med'], '.1f')} | {fmt(r['wall_med'], '.0f')} | {r['switches']} | {r['wait_s']:.0f} | {r['rate_limited']} |")

    print("\n| Task | " + " | ".join(configs) + " |")
    print("|---|" + "---|" * len(configs))
    for task in sorted(per_task):
        cells = []
        for config in configs:
            t = per_task[task].get(config)
            if not t:
                cells.append("not run")
                continue
            status = "pass" if t["passed"] else ("fail (429)" if t["rate_limited"] else ("error" if t["exception"] else "fail"))
            spent = f"${sum(t['cost'].values()):.4f}" if t["has_trace"] else "cost n/a (no trace)"
            cells.append(f"{status}, {t['calls']} calls, {spent}")
        print(f"| {task} | " + " | ".join(cells) + " |")

    jev_rows = [r for r in rows if r["jev_fallback"] is not None]
    for r in jev_rows:
        notes.append(f"{r['config']}: Jev fell back to rules on {r['jev_fallback']:.0%} of calls")
    if notes:
        print("\nNotes:\n" + "\n".join(f"- {n}" for n in notes))
    return 0


if __name__ == "__main__":
    sys.exit(main())
