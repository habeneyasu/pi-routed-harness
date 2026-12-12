import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { Pricing } from "../plugin/cost.ts";
import type { Engine, EngineResult } from "../plugin/engines/engine.ts";
import { buildReceipt, callCostUsd, explainDecision, formatReceipt, ruleText } from "../plugin/explain.ts";
import { loadPolicy } from "../plugin/policy.ts";
import { Router } from "../plugin/router.ts";
import { TraceWriter } from "../plugin/trace.ts";

const policy = loadPolicy(new URL("../plugin/policy.yaml", import.meta.url).pathname);
const pricing: Pricing = JSON.parse(readFileSync(new URL("../plugin/pricing.json", import.meta.url), "utf8"));
const { mid: MID, strong: STRONG } = policy.allowed_models;
const engine: Engine = {
	id: "fixed",
	async suggest(): Promise<EngineResult> {
		return { advice: { model: MID, effort: "medium", confidence: 0.9, rationale: "test" }, status: "called", latencyMs: 0, inputs: {} };
	},
};
const task = [{ role: "user", content: [{ type: "text", text: "Fix it." }] }];
const usage = { input: 10_000, output: 100, cacheRead: 8_000, cacheWrite: 0, totalTokens: 18_100 };

function run() {
	let clock = 1_000_000;
	const trace = new TraceWriter(() => {});
	trace.loaded({ type: "plugin_loaded", ts: "t", session: "s", task_id: "t", plugin_version: "0.1.0", policy_version: policy.version, pricing_version: pricing.version, engine: "fixed", pi_version: "1.8.0" });
	const router = new Router({ policy, pricing, engine, trace, session: "s", taskId: "t", routingOff: false, now: () => clock, sleep: async (ms) => void (clock += ms) });
	return router;
}

test("every rule id in POLICY.md has a plain-language explanation", () => {
	const doc = readFileSync(new URL("../POLICY.md", import.meta.url), "utf8");
	const ids = new Set(doc.match(/`((?:engine|floor|stay|step_up|step_down|no_switch|ceiling|latency|direct)\.[a-z_]+)`/g)?.map((s) => s.slice(1, -1)));
	for (const id of ids) assert.notEqual(ruleText(id), "see POLICY.md", id);
});

test("/route explains which model ran, why, and what the call cost", async () => {
	const router = run();
	await router.route({ reason: "user", messages: task });
	router.onAssistant({ model: MID, usage, failed: false });
	const text = explainDecision(router.decisions[0], pricing);
	assert.match(text, /Call 1: gemini-3\.5-flash-lite/);
	assert.match(text, /Why: .*\[(engine\.advice|floor\.opening)\]/);
	assert.match(text, /Cost of this call: \$/);
});

test("receipt prices the same tokens at A's model and reports the saving", async () => {
	const router = run();
	await router.route({ reason: "user", messages: task });
	router.onAssistant({ model: MID, usage, failed: false });
	const r = buildReceipt(router.decisions, pricing, policy);
	const u = router.decisions[0].usage_reported!;
	assert.equal(r.calls, 1);
	assert.ok(Math.abs(r.reference_cost_usd - callCostUsd(pricing, MID, u)) < 1e-12);
	assert.ok(Math.abs(r.pinned_a_estimate_usd - callCostUsd(pricing, policy.off_model, u)) < 1e-12);
	assert.ok(r.saving_vs_pinned_a_usd > 0);
	assert.match(formatReceipt(r), /Same tokens pinned to A/);
});

test("/route pin switches every later call to one model, and /route on resumes routing", async () => {
	const router = run();
	await router.route({ reason: "user", messages: task });
	router.onAssistant({ model: MID, usage, failed: false });
	router.setPin(STRONG);
	const pinned = await router.route({ reason: "continuation", previous: { model: MID, effort: "medium" }, messages: task });
	assert.equal(pinned.model, STRONG);
	assert.equal(pinned.rule, "no_switch.pinned");
	assert.equal(pinned.switched, true);
	assert.match(router.mode, /pinned/);
	router.setPin(undefined);
	assert.match(router.mode, /routing/);
});
