import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { Pricing } from "../plugin/cost.ts";
import type { Engine, EngineResult } from "../plugin/engines/engine.ts";
import { RulesEngine } from "../plugin/engines/rules.ts";
import { loadPolicy } from "../plugin/policy.ts";
import { firstUserText, Router } from "../plugin/router.ts";
import { checkTrace, TraceWriter } from "../plugin/trace.ts";

const policy = loadPolicy(new URL("../plugin/policy.yaml", import.meta.url).pathname);
const pricing: Pricing = JSON.parse(readFileSync(new URL("../plugin/pricing.json", import.meta.url), "utf8"));
const { cheap: CHEAP, mid: MID, strong: STRONG } = policy.allowed_models;

/** An engine that always gives the same advice. */
function fixedEngine(model: string, confidence = 0.9): Engine {
	return {
		id: "fixed",
		async suggest(): Promise<EngineResult> {
			return { advice: { model, effort: "medium", confidence, rationale: "test" }, status: "called", latencyMs: 0, inputs: {} };
		},
	};
}

function setup(engine: Engine, opts: { routingOff?: boolean } = {}) {
	const lines: string[] = [];
	const trace = new TraceWriter((l) => lines.push(l));
	trace.loaded({ type: "plugin_loaded", ts: "t", session: "s", task_id: "task", plugin_version: "0.1.0", policy_version: policy.version, pricing_version: pricing.version, engine: engine.id, pi_version: "1.8.0" });
	let clock = 1_000_000;
	const router = new Router({ policy, pricing, engine, trace, session: "s", taskId: "task", routingOff: opts.routingOff ?? false, now: () => clock });
	const tick = (ms: number) => (clock += ms);
	return { router, lines, tick };
}

const task = (text: string) => [{ role: "user", content: [{ type: "text", text }] }];
const usage = (input: number, cacheRead: number, output = 100) => ({ input, output, cacheRead, cacheWrite: 0, totalTokens: input + cacheRead + output });

test("first call takes the engine's advice and writes a complete trace line after the usage arrives", async () => {
	const { router, lines, tick } = setup(fixedEngine(CHEAP));
	const d = await router.route({ reason: "user", messages: task("Fix a typo in the README.") });
	assert.equal(d.model, CHEAP);
	assert.equal(d.rule, "engine.advice");
	tick(2_000);
	router.onAssistant({ model: CHEAP, usage: usage(5_000, 0), failed: false });
	assert.equal(lines.length, 2);
	const r = JSON.parse(lines[1]);
	assert.equal(r.decision.model, CHEAP);
	assert.deepEqual(r.usage_reported, { input: 5_000, cached: 0, output: 100 });
	assert.ok(router.totals.spendUsd > 0);
	assert.deepEqual(checkTrace(lines), []);
});

test("a payments task gets the strong model, whatever the engine says", async () => {
	const { router } = setup(fixedEngine(CHEAP));
	const d = await router.route({ reason: "user", messages: task("Fix the rounding bug in payments/refunds.py") });
	assert.equal(d.model, STRONG);
	assert.equal(d.rule, "floor.payments");
});

test("touching a sensitive path through a tool raises the floor on the next call", async () => {
	const { router } = setup(fixedEngine(CHEAP));
	await router.route({ reason: "user", messages: task("Fix the failing test.") });
	router.onAssistant({ model: CHEAP, usage: usage(5_000, 0), failed: false });
	router.onTool({ toolName: "read", args: { path: "auth/session_store.py" }, isError: false, text: "..." });
	const d = await router.route({ reason: "continuation", previous: { model: CHEAP, effort: "medium" }, messages: task("Fix the failing test.") });
	assert.equal(d.model, STRONG);
	assert.equal(d.rule, "floor.auth");
	assert.equal(d.switched, true);
});

test("failing tests and failed commands step up after enough calls, and the switch records what it loses", async () => {
	const { router, lines } = setup(fixedEngine(MID));
	const msgs = task("Fix the date parser.");
	let previous = undefined as { model: string; effort: "medium" } | undefined;
	let d;
	for (let i = 0; i < 6; i++) {
		d = await router.route({ reason: i ? "continuation" : "user", previous, messages: msgs });
		router.onAssistant({ model: d.model, usage: usage(20_000, i ? 15_000 : 0), failed: false });
		previous = { model: d.model, effort: "medium" };
		router.onTool({ toolName: "bash", args: { command: "pytest tests/test_dates.py" }, isError: true, text: "2 failed, 3 passed\nCommand exited with code 1" });
		router.onTool({ toolName: "bash", args: { command: "python setup.py build" }, isError: true, text: "error\nCommand exited with code 2" });
	}
	router.finish();
	const records = lines.slice(1).map((l) => JSON.parse(l));
	const up = records.find((r) => r.policy.rule === "step_up.signals");
	assert.ok(up, "a step up happened");
	assert.equal(up.decision.model, STRONG);
	assert.deepEqual(up.lost, ["thinking", "cache"]);
	assert.ok(records.filter((r) => r.call < up.call).every((r) => r.decision.model === MID), "stayed on mid until then");
	assert.equal(d!.model, STRONG, "and stays up while the trouble lasts");
	assert.equal(router.totals.switches, 1);
});

test("a compaction marks the next decision as a cache reset", async () => {
	const { router, lines } = setup(fixedEngine(MID));
	await router.route({ reason: "user", messages: task("Refactor the parser.") });
	router.onAssistant({ model: MID, usage: usage(30_000, 0), failed: false });
	router.onCompaction();
	await router.route({ reason: "continuation", previous: { model: MID, effort: "medium" }, messages: task("Refactor the parser.") });
	router.finish();
	assert.equal(JSON.parse(lines.at(-1)!).cache_reset, "compaction");
});

test("a warm call that reports no cached tokens is flagged in the trace", async () => {
	const { router, lines, tick } = setup(fixedEngine(MID));
	const msgs = task("Fix the date parser.");
	await router.route({ reason: "user", messages: msgs });
	router.onAssistant({ model: MID, usage: usage(20_000, 0), failed: false });
	tick(1_000);
	await router.route({ reason: "continuation", previous: { model: MID, effort: "medium" }, messages: msgs });
	router.onAssistant({ model: MID, usage: usage(21_000, 0), failed: false });
	assert.deepEqual(JSON.parse(lines.at(-1)!).usage_warnings, ["no_cache_hit"]);
});

test("a failed call is traced but not counted as spend", async () => {
	const { router, lines } = setup(fixedEngine(MID));
	await router.route({ reason: "user", messages: task("Fix it.") });
	router.onAssistant({ model: MID, usage: usage(0, 0, 0), failed: true });
	assert.equal(router.totals.spendUsd, 0);
	assert.equal(router.totals.calls, 0);
	assert.equal(lines.length, 2);
});

test("routing off pins the off model without asking the engine", async () => {
	const { router } = setup(fixedEngine(CHEAP), { routingOff: true });
	const d = await router.route({ reason: "user", messages: task("Fix a typo.") });
	assert.equal(d.model, policy.off_model);
	assert.equal(d.rule, "no_switch.off");
});

test("the real rules engine drives the router end to end", async () => {
	const { router, lines } = setup(new RulesEngine(policy.allowed_models));
	const d = await router.route({ reason: "user", messages: task("Fix a typo in the docstring of utils.py") });
	assert.equal(d.model, CHEAP);
	router.finish();
	assert.equal(JSON.parse(lines[1]).engine.id, "rules");
});

test("the task text is the first user message, whatever its shape", () => {
	assert.equal(firstUserText([{ role: "system", content: "sys" }, { role: "user", content: "plain" }]), "plain");
	assert.equal(firstUserText(task("blocks")), "blocks");
	assert.equal(firstUserText([]), "");
});
