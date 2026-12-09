import assert from "node:assert/strict";
import { test } from "node:test";
import { createEngine } from "../plugin/engines/index.ts";
import { type Classify, JevEngine, type ClassifyResult } from "../plugin/engines/jev.ts";
import { RulesEngine, rulesScore, tierForScore } from "../plugin/engines/rules.ts";
import { buildFeatures, type FeatureInput } from "../plugin/features.ts";
import { loadPolicy } from "../plugin/policy.ts";

const policy = loadPolicy(new URL("../plugin/policy.yaml", import.meta.url).pathname);
const models = policy.allowed_models;

function features(over: Partial<FeatureInput> = {}) {
	return buildFeatures({
		reason: "user",
		callIndex: 1,
		prefixTokens: 8_000,
		compactions: 0,
		taskText: "Fix the date parser so it accepts ISO week dates.",
		sensitivePathsNamed: [],
		touchedPaths: 0,
		editsSoFar: 0,
		signalScore: 0,
		signalTypes: 0,
		spendUsd: 0,
		...over,
	});
}

const answer = (probabilities: Record<string, number>): ClassifyResult => ({ stopReason: "stop", answers: { tier: { type: "choice", probabilities } } });

// ---------------------------------------------------------------- rules

test("rules engine: small docs work goes cheap, subtle work goes strong", () => {
	const rules = new RulesEngine(models);
	assert.equal(rules.suggestSync(features({ taskText: "Fix a typo in the README." })).advice.model, models.cheap);
	const hard = features({ taskText: "Intermittent deadlock in the async job runner under concurrency; flaky in CI. ".repeat(25) });
	assert.equal(rules.suggestSync(hard).advice.model, models.strong);
});

test("rules engine: the score, tier and rationale are explainable", () => {
	const f = features({ taskText: "Refactor the cache layer", touchedPaths: 7, signalScore: 2.5 });
	const { score, reasons } = rulesScore(f);
	assert.equal(score, 3);
	assert.equal(tierForScore(score), "strong");
	assert.ok(reasons.some((r) => r.includes("files touched")));
	const advice = new RulesEngine(models).suggestSync(f).advice;
	assert.match(advice.rationale, /rules score 3 → strong/);
	assert.ok(advice.confidence >= 0.5 && advice.confidence <= 0.9);
});

test("rules engine needs no network and reports its inputs", async () => {
	const r = await new RulesEngine(models).suggest(features());
	assert.equal(r.status, "called");
	assert.equal(typeof r.inputs.score, "number");
});

// ---------------------------------------------------------------- jev

function fakeJev(results: (ClassifyResult | Error)[]) {
	const seen: Record<string, unknown>[] = [];
	const classify: Classify = async (context) => {
		seen.push(context.state);
		const next = results.shift();
		if (!next) throw new Error("no more fake answers");
		if (next instanceof Error) throw next;
		return next;
	};
	return { classify, seen };
}

test("jev: the most likely tier becomes the advice, with its probability as confidence", async () => {
	const { classify } = fakeJev([answer({ cheap: 0.1, mid: 0.2, strong: 0.7 })]);
	const r = await new JevEngine({ classify, models }).suggest(features());
	assert.equal(r.status, "called");
	assert.equal(r.advice.model, models.strong);
	assert.equal(r.advice.confidence, 0.7);
});

test("jev: the answer is reused until something it saw changes", async () => {
	const { classify, seen } = fakeJev([answer({ mid: 0.8 }), answer({ strong: 0.9 })]);
	const jev = new JevEngine({ classify, models });
	await jev.suggest(features());
	const reused = await jev.suggest(features({ reason: "continuation", callIndex: 2 }));
	assert.equal(reused.status, "reused");
	assert.equal(reused.advice.model, models.mid);
	const afterCompaction = await jev.suggest(features({ reason: "continuation", callIndex: 30, compactions: 1 }));
	assert.equal(afterCompaction.status, "called");
	assert.equal(afterCompaction.advice.model, models.strong);
	assert.equal(seen.length, 2);
});

test("jev: calls per task are capped", async () => {
	const { classify, seen } = fakeJev(Array.from({ length: 10 }, () => answer({ mid: 0.8 })));
	const jev = new JevEngine({ classify, models, maxCalls: 2 });
	for (let i = 1; i <= 5; i++) await jev.suggest(features({ callIndex: i, signalTypes: i }));
	assert.equal(seen.length, 2);
});

test("jev: an error or a missing answer falls back to the rules engine", async () => {
	const { classify } = fakeJev([new Error("401 unauthorized"), { stopReason: "error", errorMessage: "overloaded" }]);
	const jev = new JevEngine({ classify, models });
	const r1 = await jev.suggest(features({ taskText: "Fix a typo in the README." }));
	assert.equal(r1.status, "fallback");
	assert.equal(r1.error, "401 unauthorized");
	assert.equal(r1.advice.model, models.cheap);
	const r2 = await jev.suggest(features({ callIndex: 2 }));
	assert.equal(r2.status, "fallback");
	assert.equal(r2.error, "overloaded");
});

test("jev: a slow answer times out and falls back", async () => {
	const classify: Classify = (_ctx, signal) =>
		new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("timed out"))));
	const r = await new JevEngine({ classify, models, timeoutMs: 20 }).suggest(features());
	assert.equal(r.status, "fallback");
});

test("jev: the task text sent is bounded", async () => {
	const { classify, seen } = fakeJev([answer({ mid: 0.8 })]);
	await new JevEngine({ classify, models, maxTaskChars: 100 }).suggest(features({ taskText: "x".repeat(10_000) }));
	assert.equal((seen[0].task as string).length, 100);
});

// ---------------------------------------------------------------- selection

test("engines are chosen by id, outside the policy", () => {
	assert.equal(createEngine("rules", { models }).id, "rules");
	assert.equal(createEngine("jev", { models, classify: fakeJev([]).classify }).id, "jev");
	assert.throws(() => createEngine("jev", { models }), /needs a decision model/);
	assert.throws(() => createEngine("magic", { models }), /Unknown router engine/);
});
