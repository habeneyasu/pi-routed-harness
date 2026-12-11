/**
 * Decision traces (SPEC R8): one JSONL line per route() decision, after a first
 * `plugin_loaded` line that proves the plugin ran (R9).
 *
 * A decision line is written once the call's usage is known, so each decision is one
 * complete line. Lines still waiting when the session ends are written with
 * `usage_reported: null`.
 *
 * No Pi imports. The only I/O is fileSink(); tests pass their own sink.
 */

import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { ReportedUsage, SwitchEstimate } from "./cost.ts";
import type { EngineResult } from "./engines/engine.ts";
import type { Decision, PolicyInput } from "./policy.ts";
import type { UsageWarning } from "./usage.ts";

export const TRACE_FILE = "router-trace.jsonl";

export interface PluginLoadedRecord {
	type: "plugin_loaded";
	ts: string;
	session: string;
	task_id: string | null;
	plugin_version: string;
	policy_version: string;
	pricing_version: string;
	engine: string;
	pi_version: string;
}

export interface DecisionRecord {
	type: "decision";
	ts: string;
	session: string;
	task_id: string | null;
	/** 1-based call number within the session. */
	call: number;
	/** "call": between LLM calls in one session; "subtask": a delegated sub-task (slice 6). */
	level: "call" | "subtask";
	reason: PolicyInput["reason"];
	engine: {
		id: string;
		status: EngineResult["status"];
		inputs: Record<string, unknown>;
		output: EngineResult["advice"];
		latency_ms: number;
		error: string | null;
	};
	policy: { version: string; rule: string; floor: string | null; notes: string[] };
	/** Null when the decision did not price a model change. */
	cost: {
		stay_usd: number;
		switch_usd: number;
		/** Later calls to recover the switch; null means it never pays back. */
		payback_calls: number | null;
		remaining_calls: number;
		warm: { current: boolean; candidate: boolean };
		ttl_used_s: { current: number; candidate: number };
	} | null;
	decision: { model: string; effort: string; switched: boolean };
	/** What a switch gives up (R5), e.g. ["thinking", "cache"]. */
	lost: string[];
	/** Why every cache counts as cold before this call, e.g. "compaction"; null otherwise. */
	cache_reset: string | null;
	/** Milliseconds waited before sending, to stay under free-tier limits (§6.1); 0 when none. */
	wait_ms: number;
	usage_reported: ReportedUsage | null;
	usage_warnings: UsageWarning[];
	/** Joined after the trial from Harbor's verifier result (scripts/join_outcomes.py). */
	outcome: null;
}

export type TraceRecord = PluginLoadedRecord | DecisionRecord;

export interface DecisionContext {
	ts: string;
	session: string;
	taskId: string | null;
	call: number;
	level: DecisionRecord["level"];
	reason: PolicyInput["reason"];
	engineId: string;
	engine: EngineResult;
	policyVersion: string;
	decision: Decision;
	lost?: string[];
	cacheReset?: string | null;
	waitMs?: number;
}

function costFields(e: SwitchEstimate): NonNullable<DecisionRecord["cost"]> {
	return {
		stay_usd: e.stayNext,
		switch_usd: e.switchNext,
		payback_calls: Number.isFinite(e.paybackCalls) ? e.paybackCalls : null,
		remaining_calls: e.remaining,
		warm: e.warm,
		ttl_used_s: e.ttlUsedS,
	};
}

/** Build a decision line from the router's internal results; usage is filled in later. */
export function decisionRecord(c: DecisionContext): DecisionRecord {
	return {
		type: "decision",
		ts: c.ts,
		session: c.session,
		task_id: c.taskId,
		call: c.call,
		level: c.level,
		reason: c.reason,
		engine: {
			id: c.engineId,
			status: c.engine.status,
			inputs: c.engine.inputs,
			output: c.engine.advice,
			latency_ms: c.engine.latencyMs,
			error: c.engine.error ?? null,
		},
		policy: { version: c.policyVersion, rule: c.decision.rule, floor: c.decision.floor?.name ?? null, notes: c.decision.notes },
		cost: c.decision.estimate ? costFields(c.decision.estimate) : null,
		decision: { model: c.decision.model, effort: c.decision.effort, switched: c.decision.switched },
		lost: c.lost ?? [],
		cache_reset: c.cacheReset ?? null,
		wait_ms: c.waitMs ?? 0,
		usage_reported: null,
		usage_warnings: [],
		outcome: null,
	};
}

export type Sink = (line: string) => void;

/** Appends lines to a file, creating its directory. */
export function fileSink(path: string): Sink {
	mkdirSync(dirname(path), { recursive: true });
	return (line) => appendFileSync(path, line);
}

export class TraceWriter {
	private readonly pending = new Map<number, DecisionRecord>();
	private started = false;
	private readonly sink: Sink;

	constructor(sink: Sink) {
		this.sink = sink;
	}

	private write(record: TraceRecord): void {
		this.sink(`${JSON.stringify(record)}\n`);
	}

	/** Must be the first line of the session. */
	loaded(record: PluginLoadedRecord): void {
		if (this.started) throw new Error("plugin_loaded must be the first trace line");
		this.started = true;
		this.write(record);
	}

	/** Hold a decision until its call's usage is known. */
	begin(record: DecisionRecord): void {
		if (!this.started) throw new Error("write plugin_loaded before any decision");
		this.flushBefore(record.call);
		this.pending.set(record.call, record);
	}

	/** Write a held decision with the usage the call reported. */
	complete(call: number, usage: ReportedUsage, warnings: UsageWarning[] = []): void {
		const record = this.pending.get(call);
		if (!record) return;
		this.pending.delete(call);
		this.write({ ...record, usage_reported: usage, usage_warnings: warnings });
	}

	/** Write every held decision without usage, e.g. at session end or after an aborted call. */
	flush(): void {
		this.flushBefore(Number.POSITIVE_INFINITY);
	}

	private flushBefore(call: number): void {
		for (const [n, record] of [...this.pending].sort(([a], [b]) => a - b)) {
			if (n >= call) continue;
			this.pending.delete(n);
			this.write(record);
		}
	}
}

// ---------------------------------------------------------------- schema check

const DECISION_KEYS = [
	"ts", "session", "task_id", "call", "level", "reason", "engine", "policy",
	"cost", "decision", "lost", "cache_reset", "usage_reported", "usage_warnings", "outcome",
] as const;
const LOADED_KEYS = ["ts", "session", "task_id", "plugin_version", "policy_version", "pricing_version", "engine", "pi_version"] as const;

/** Problems with one session's trace lines; an empty list means the trace is valid. */
export function checkTrace(lines: string[]): string[] {
	const problems: string[] = [];
	const records: Record<string, unknown>[] = [];
	lines.forEach((line, i) => {
		if (!line.trim()) return;
		try {
			records.push(JSON.parse(line));
		} catch {
			problems.push(`line ${i + 1}: not JSON`);
		}
	});
	if (records[0]?.type !== "plugin_loaded") problems.push("first line is not plugin_loaded");
	records.forEach((r, i) => {
		const keys = r.type === "plugin_loaded" ? LOADED_KEYS : r.type === "decision" ? DECISION_KEYS : undefined;
		if (!keys) return problems.push(`line ${i + 1}: unknown type ${String(r.type)}`);
		if (r.type === "plugin_loaded" && i > 0) problems.push(`line ${i + 1}: plugin_loaded is not first`);
		for (const k of keys) if (!(k in r)) problems.push(`line ${i + 1}: missing ${k}`);
	});
	return problems;
}
