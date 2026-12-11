import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { estimateSwitch, type Pricing } from "../plugin/cost.ts";
import { activeFloor, decide, globToRegExp, loadPolicy, type PolicyInput, validatePolicy } from "../plugin/policy.ts";

const pricing: Pricing = JSON.parse(readFileSync(new URL("../plugin/pricing.json", import.meta.url), "utf8"));
const policy = loadPolicy(new URL("../plugin/policy.yaml", import.meta.url).pathname);

const STRONG = "openrouter/nvidia/nemotron-3-ultra-550b-a55b:free";
const MID = "google/gemini-3.5-flash-lite";
const CHEAP = "google/gemini-2.5-flash-lite";
/** All pool models hold 1M tokens; window tests pretend the strong model holds 272K, as a smaller model would. */
const smallStrongWindow = (m: string) => (m === STRONG ? 272_000 : 1_048_576);
const NOW = 1_000_000_000;

/** Defaults: a calm continuation on a warm mid session, engine agreeing with the current model. */
function input(over: Partial<PolicyInput> = {}): PolicyInput {
	const base: PolicyInput = {
		reason: "continuation",
		current: { model: MID, effort: "medium" },
		advice: { model: MID, effort: "medium", confidence: 0.9, rationale: "test" },
		touchedPaths: [],
		taskText: "Fix the failing date parser test.",
		editsSoFar: 5,
		signals: { score: 0, types: 0, cleanCalls: 0 },
		callsSinceSwitch: 10,
		spendUsd: 0.5,
		recentLatenciesS: [5, 6, 7],
		prefixTokens: 60_000,
		routingOff: false,
		contextWindow: (m) => pricing.models[m].context_window,
		estimate: () => {
			throw new Error("estimate not expected");
		},
	};
	const merged = { ...base, ...over };
	merged.estimate =
		over.estimate ??
		((candidate) =>
			estimateSwitch(pricing, {
				prefixTokens: merged.prefixTokens,
				current: merged.current!.model,
				candidate,
				cache: { [merged.current!.model]: { lastCallAtMs: NOW - 1_000 } },
				nowMs: NOW,
				expectedOutputTokens: 500,
				callsSoFar: 10,
				expectedCallsPerTask: policy.expected_calls_per_task,
			}));
	return merged;
}

const adversarialCheap = { model: CHEAP, effort: "low" as const, confidence: 0.99, rationale: "always cheap" };

test("the repository's policy.yaml loads and validates", () => {
	assert.equal(policy.version, "1.5");
	assert.equal(policy.allowed_models.strong, STRONG);
});

test("validation rejects a broken policy", () => {
	const broken = structuredClone(policy) as any;
	delete broken.allowed_models.mid;
	assert.throws(() => validatePolicy(broken), /allowed_models.mid/);
	const badConf = structuredClone(policy) as any;
	badConf.no_switch.min_confidence = 2;
	assert.throws(() => validatePolicy(badConf), /min_confidence/);
});

test("routing off pins the single off_model", () => {
	const d = decide(policy, input({ routingOff: true, advice: adversarialCheap }));
	assert.equal(d.model, STRONG);
	assert.equal(d.rule, "no_switch.off");
});

test("floor invariant: an engine that always says cheap still ends on strong for payments/", () => {
	const d = decide(policy, input({ advice: adversarialCheap, touchedPaths: ["payments/ledger.py"], callsSinceSwitch: 0 }));
	assert.equal(d.model, STRONG);
	assert.equal(d.rule, "floor.payments");
	assert.equal(d.switched, true);
});

test("a sensitive path named in the task text raises the floor; a look-alike does not", () => {
	assert.equal(activeFloor(policy, [], "Users get logged out: see auth/session_store.py")?.name, "auth");
	assert.equal(activeFloor(policy, [], "Update the oauth/ provider list"), undefined);
	assert.equal(activeFloor(policy, ["/workspace/payments/fees.py"], "")?.name, "payments");
});

test("a floor overrides the cooldown and the window rule, and notes the forced compaction", () => {
	const d = decide(policy, input({ touchedPaths: ["auth/session_store.py"], callsSinceSwitch: 0, prefixTokens: 305_000, contextWindow: smallStrongWindow }));
	assert.equal(d.model, STRONG);
	assert.equal(d.rule, "floor.auth");
	assert.ok(d.notes.some((n) => n.includes("forced compaction")));
});

test("step up needs both the score and at least two kinds of signal", () => {
	const up = decide(policy, input({ signals: { score: 3, types: 2, cleanCalls: 0 } }));
	assert.equal(up.model, STRONG);
	assert.equal(up.rule, "step_up.signals");
	const oneKind = decide(policy, input({ signals: { score: 5, types: 1, cleanCalls: 0 } }));
	assert.equal(oneKind.model, MID);
});

test("step up respects the cooldown", () => {
	const d = decide(policy, input({ signals: { score: 4, types: 2, cleanCalls: 0 }, callsSinceSwitch: 1 }));
	assert.equal(d.model, MID);
	assert.equal(d.rule, "no_switch.cooldown");
});

test("step up is refused when the target window is too small", () => {
	const d = decide(policy, input({ signals: { score: 4, types: 2, cleanCalls: 0 }, prefixTokens: 300_000, contextWindow: smallStrongWindow }));
	assert.equal(d.model, MID);
	assert.equal(d.rule, "no_switch.window");
});

test("step down needs enough clean calls, and moves one tier at a time", () => {
	const notClean = decide(policy, input({ current: { model: STRONG, effort: "medium" }, advice: adversarialCheap }));
	assert.equal(notClean.model, STRONG);
	assert.equal(notClean.rule, "no_switch.not_clean");
	const clean = decide(
		policy,
		input({ current: { model: STRONG, effort: "medium" }, advice: { ...adversarialCheap, effort: "medium" }, signals: { score: 0, types: 0, cleanCalls: 6 } }),
	);
	assert.equal(clean.model, MID);
	assert.equal(clean.rule, "step_down.clean_calls");
	assert.ok(clean.estimate, "a switch carries its cost estimate");
});

test("a cost-driven switch that cannot pay back in the calls left is refused", () => {
	const d = decide(
		policy,
		input({
			current: { model: STRONG, effort: "medium" },
			advice: { ...adversarialCheap, effort: "medium" },
			signals: { score: 0, types: 0, cleanCalls: 6 },
			estimate: () => ({ stayNext: 0.01, switchNext: 0.05, savingPerCall: 0.001, remaining: 2, paybackCalls: 40, warm: { current: true, candidate: false }, ttlUsedS: { current: 600, candidate: 600 } }),
		}),
	);
	assert.equal(d.model, STRONG);
	assert.equal(d.rule, "no_switch.payback");
});

test("low-confidence advice does not cause a switch", () => {
	const d = decide(policy, input({ current: { model: CHEAP, effort: "medium" }, advice: { model: MID, effort: "medium", confidence: 0.3, rationale: "" } }));
	assert.equal(d.model, CHEAP);
});

test("at the cost ceiling: no step up, and the tier drops to the cheapest the floor allows", () => {
	const noFloor = decide(policy, input({ spendUsd: 3.5, signals: { score: 9, types: 3, cleanCalls: 0 } }));
	assert.equal(noFloor.model, CHEAP);
	assert.equal(noFloor.rule, "ceiling.reached");
	const withFloor = decide(policy, input({ current: { model: STRONG, effort: "medium" }, spendUsd: 3.5, touchedPaths: ["payments/x.py"] }));
	assert.equal(withFloor.model, STRONG);
});

test("slow calls lower the effort one level; effort-only advice is otherwise ignored", () => {
	const slow = decide(policy, input({ recentLatenciesS: [30, 31, 40] }));
	assert.equal(slow.model, MID);
	assert.equal(slow.effort, "low");
	assert.equal(slow.rule, "latency.reduce_effort");
	const effortOnly = decide(policy, input({ advice: { model: MID, effort: "high", confidence: 0.9, rationale: "" } }));
	assert.equal(effortOnly.effort, "medium");
	assert.equal(effortOnly.switched, false);
});

test("slow calls never lower the effort while a floor is active", () => {
	const onFloor = decide(
		policy,
		input({
			current: { model: STRONG, effort: "medium" },
			advice: { model: STRONG, effort: "medium", confidence: 0.9, rationale: "" },
			touchedPaths: ["payments/ledger.py"],
			recentLatenciesS: [30, 31, 40],
		}),
	);
	assert.equal(onFloor.model, STRONG);
	assert.equal(onFloor.effort, "medium");
	assert.equal(onFloor.switched, false);
	assert.notEqual(onFloor.rule, "latency.reduce_effort");
});

test("retries stay on the failed model unless it overflowed or was overloaded", () => {
	const sticky = decide(policy, input({ reason: "retry", retryError: "500 internal error", advice: adversarialCheap }));
	assert.equal(sticky.model, MID);
	assert.equal(sticky.rule, "no_switch.sticky_retry");
	const overflow = decide(policy, input({ reason: "retry", retryError: "context length exceeded", signals: { score: 4, types: 2, cleanCalls: 0 } }));
	assert.notEqual(overflow.rule, "no_switch.sticky_retry");
});

test("compaction summaries go to direct_tier, or the cheapest model whose window fits", () => {
	assert.equal(decide(policy, input({ reason: "direct" })).model, MID);
	const withFloor = decide(policy, input({ reason: "direct", touchedPaths: ["auth/a.py"], prefixTokens: 290_000, contextWindow: smallStrongWindow }));
	assert.equal(withFloor.rule, "direct.window_fit");
	assert.equal(withFloor.model, CHEAP);
});

test("the first call takes the advice, raised to any floor", () => {
	assert.equal(decide(policy, input({ current: undefined, advice: adversarialCheap })).model, CHEAP);
	const floored = decide(policy, input({ current: undefined, advice: adversarialCheap, taskText: "Fix payments/refunds.py" }));
	assert.equal(floored.model, STRONG);
	assert.equal(floored.rule, "floor.payments");
});

test("advice naming a model outside the pool is ignored", () => {
	const d = decide(policy, input({ advice: { model: "openrouter/auto", effort: "medium", confidence: 1, rationale: "" } }));
	assert.equal(d.model, MID);
	assert.ok(d.notes.some((n) => n.includes("not an allowed model")));
});

test("glob matching", () => {
	assert.ok(globToRegExp("payments/**").test("payments/a/b.py"));
	assert.ok(!globToRegExp("payments/**").test("src/payments/a.py"));
	assert.ok(globToRegExp("src/*.ts").test("src/a.ts"));
	assert.ok(!globToRegExp("src/*.ts").test("src/x/a.ts"));
});

test("POLICY.md and the code name exactly the same rule ids (SPEC R1)", () => {
	const ids = /\b(?:no_switch|direct|engine|step_up|step_down|ceiling|latency|stay)\.[a-z_]+\b/g;
	// Rule ids: every "x.y" string literal in policy.ts, except policy settings such as "step_up.score_threshold".
	const source = readFileSync(new URL("../plugin/policy.ts", import.meta.url), "utf8");
	const settings = new Set(
		(["step_up", "step_down", "no_switch", "signals"] as const).flatMap((section) => Object.keys(policy[section]).map((k) => `${section}.${k}`)),
	);
	const code = new Set([...source.matchAll(/"([a-z_]+\.[a-z_]+)"/g)].map((m) => m[1]).filter((id) => !settings.has(id)));
	assert.ok(code.size >= 12, `found only ${code.size} rule ids in policy.ts`);
	const doc = readFileSync(new URL("../POLICY.md", import.meta.url), "utf8");
	const documented = new Set(doc.match(ids));
	for (const f of policy.floors) {
		code.add(`floor.${f.name}`);
		assert.ok(doc.includes(`floor.${f.name}`), `POLICY.md is missing floor.${f.name}`);
	}
	for (const id of code) if (!id.startsWith("floor.")) assert.ok(documented.has(id), `POLICY.md is missing ${id}`);
	for (const id of documented) assert.ok(code.has(id), `POLICY.md names ${id}, which the code does not have`);
});

test("opening floor: a task starts on mid, not cheap, until its first successful edit", () => {
	const cheapAdvice = { model: CHEAP, effort: "low" as const, confidence: 0.9, rationale: "test" };
	const first = decide(policy, input({ current: undefined, reason: "user", advice: cheapAdvice, editsSoFar: 0 }));
	assert.equal(first.model, MID);
	assert.equal(first.rule, "floor.opening");
	// After an edit the floor lifts: the engine's cheap advice is taken on a fresh task.
	const afterEdit = decide(policy, input({ current: undefined, reason: "user", advice: cheapAdvice, editsSoFar: 1 }));
	assert.equal(afterEdit.model, CHEAP);
	// A path floor above it still wins.
	const pay = decide(policy, input({ current: undefined, reason: "user", advice: cheapAdvice, editsSoFar: 0, touchedPaths: ["payments/x.py"] }));
	assert.equal(pay.model, STRONG);
});

test("validation rejects a broken opening_floor", () => {
	const raw = { ...structuredClone(policy), opening_floor: { min_tier: "huge", until_edits: 1 } };
	assert.throws(() => validatePolicy(raw), /opening_floor/);
});

test("validation rejects broken rate limits", () => {
	const raw = { ...structuredClone(policy), rate_limits_per_minute: { google: 0 } };
	assert.throws(() => validatePolicy(raw), /rate_limits_per_minute/);
});
