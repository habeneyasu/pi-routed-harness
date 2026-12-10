import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { SwitchEstimate } from "../plugin/cost.ts";
import type { EngineResult } from "../plugin/engines/engine.ts";
import type { Decision } from "../plugin/policy.ts";
import { checkTrace, decisionRecord, fileSink, type PluginLoadedRecord, TRACE_FILE, TraceWriter } from "../plugin/trace.ts";

const loaded: PluginLoadedRecord = {
	type: "plugin_loaded",
	ts: "2026-12-10T12:00:00.000Z",
	session: "s1",
	task_id: "BerriAI__litellm-14715",
	plugin_version: "0.1.0",
	policy_version: "1.1",
	pricing_version: "2026-12-10",
	engine: "rules",
	pi_version: "1.8.0",
};

const engine: EngineResult = {
	advice: { model: "google/gemini-2.5-flash-lite", effort: "low", confidence: 0.8, rationale: "small edit" },
	status: "called",
	latencyMs: 3,
	inputs: { files: 1 },
};

const estimate: SwitchEstimate = {
	stayNext: 0.0045,
	switchNext: 0.006,
	savingPerCall: 0.0039,
	remaining: 20,
	paybackCalls: 0.38,
	warm: { current: true, candidate: false },
	ttlUsedS: { current: 600, candidate: 600 },
};

function decision(over: Partial<Decision> = {}): Decision {
	return { model: "google/gemini-2.5-flash-lite", effort: "low", rule: "step_down.clean_calls", switched: true, estimate, notes: [], ...over };
}

function record(call: number, d: Decision = decision()) {
	return decisionRecord({
		ts: "2026-12-10T12:00:01.000Z",
		session: "s1",
		taskId: "BerriAI__litellm-14715",
		call,
		level: "call",
		reason: "continuation",
		engineId: "rules",
		engine,
		policyVersion: "1.1",
		decision: d,
		lost: ["thinking", "cache"],
	});
}

function collect() {
	const lines: string[] = [];
	return { lines, writer: new TraceWriter((l) => lines.push(l)) };
}

test("the first line is plugin_loaded, and a decision cannot come before it", () => {
	const { lines, writer } = collect();
	assert.throws(() => writer.begin(record(1)), /plugin_loaded before/);
	writer.loaded(loaded);
	assert.throws(() => writer.loaded(loaded), /first trace line/);
	assert.equal(JSON.parse(lines[0]).type, "plugin_loaded");
});

test("a decision is written once, with the usage its call reported", () => {
	const { lines, writer } = collect();
	writer.loaded(loaded);
	writer.begin(record(1));
	assert.equal(lines.length, 1, "held until the usage is known");
	writer.complete(1, { input: 7_484, cached: 4_051, output: 68 }, []);
	const r = JSON.parse(lines[1]);
	assert.deepEqual(r.usage_reported, { input: 7_484, cached: 4_051, output: 68 });
	assert.equal(r.policy.rule, "step_down.clean_calls");
	assert.equal(r.cost.stay_usd, 0.0045);
	assert.deepEqual(r.lost, ["thinking", "cache"]);
	assert.deepEqual(checkTrace(lines), []);
});

test("usage warnings are kept on the line", () => {
	const { lines, writer } = collect();
	writer.loaded(loaded);
	writer.begin(record(1));
	writer.complete(1, { input: 7_484, cached: 0, output: 68 }, ["no_cache_hit"]);
	assert.deepEqual(JSON.parse(lines[1]).usage_warnings, ["no_cache_hit"]);
});

test("a decision whose call never reported usage is still written, without usage", () => {
	const { lines, writer } = collect();
	writer.loaded(loaded);
	writer.begin(record(1));
	writer.begin(record(2)); // call 1 was aborted: its line is written before call 2 is held
	assert.equal(JSON.parse(lines[1]).call, 1);
	assert.equal(JSON.parse(lines[1]).usage_reported, null);
	writer.flush(); // session end
	assert.equal(JSON.parse(lines[2]).call, 2);
	assert.deepEqual(checkTrace(lines), []);
});

test("a switch that never pays back is written as null, not lost", () => {
	const never = record(1, decision({ estimate: { ...estimate, paybackCalls: Number.POSITIVE_INFINITY } }));
	assert.equal(JSON.parse(JSON.stringify(never)).cost.payback_calls, null);
	const stay = record(2, decision({ estimate: undefined, switched: false, rule: "stay.same_tier" }));
	assert.equal(stay.cost, null);
});

test("the floor that fired is named", () => {
	const r = record(1, decision({ floor: { name: "payments", tier: "strong" }, rule: "floor.payments" }));
	assert.equal(r.policy.floor, "payments");
});

test("the schema check catches a missing first line, a missing field and bad JSON", () => {
	const ok = JSON.stringify(record(1));
	assert.ok(checkTrace([ok]).includes("first line is not plugin_loaded"));
	const missing = JSON.parse(ok);
	delete missing.usage_reported;
	assert.ok(checkTrace([JSON.stringify(loaded), JSON.stringify(missing)]).includes("line 2: missing usage_reported"));
	assert.ok(checkTrace([JSON.stringify(loaded), "{oops"]).includes("line 2: not JSON"));
});

test("fileSink appends JSONL to the trace file", () => {
	const path = join(mkdtempSync(join(tmpdir(), "trace-")), "session", TRACE_FILE);
	const writer = new TraceWriter(fileSink(path));
	writer.loaded(loaded);
	writer.begin(record(1));
	writer.flush();
	const lines = readFileSync(path, "utf8").trim().split("\n");
	assert.equal(lines.length, 2);
	assert.deepEqual(checkTrace(lines), []);
});
