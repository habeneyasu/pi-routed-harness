import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { actualCost, estimateSwitch, isWarm, modelPrice, type Pricing, type SwitchQuery } from "../plugin/cost.ts";

const pricing: Pricing = JSON.parse(readFileSync(new URL("../plugin/pricing.json", import.meta.url), "utf8"));

const STRONG = "google/gemini-3.8-flash";
const MID = "google/gemini-3.5-flash-lite";
const CHEAP = "google/gemini-2.5-flash-lite";
const NOW = 1_000_000_000;
const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);

function query(over: Partial<SwitchQuery>): SwitchQuery {
	return {
		prefixTokens: 60_000,
		current: STRONG,
		candidate: CHEAP,
		cache: {},
		nowMs: NOW,
		expectedOutputTokens: 0,
		callsSoFar: 10,
		expectedCallsPerTask: 30,
		...over,
	};
}

test("SPEC §3 worked example: warm strong, step down to cold cheap", () => {
	const e = estimateSwitch(pricing, query({ cache: { [STRONG]: { lastCallAtMs: NOW - 5_000 } } }));
	close(e.stayNext, 0.0045); // 60k x $0.075/M
	close(e.switchNext, 0.006); // 60k x $0.10/M
	assert.deepEqual(e.warm, { current: true, candidate: false });
	assert.ok(e.paybackCalls > 0 && e.paybackCalls < 1, `pays back within one later call, got ${e.paybackCalls}`);
	assert.equal(e.remaining, 20);
});

test("SPEC §3 worked example: stepping up from warm cheap to strong is the dear direction", () => {
	const e = estimateSwitch(
		pricing,
		query({ current: CHEAP, candidate: STRONG, cache: { [CHEAP]: { lastCallAtMs: NOW - 5_000 } } }),
	);
	close(e.stayNext, 0.0006); // 60k x $0.01/M
	close(e.switchNext, 0.045); // 60k x $0.75/M
	assert.equal(e.paybackCalls, Number.POSITIVE_INFINITY); // strong never saves money per call
});

test("a cache past its TTL is cold, so staying costs the full input price", () => {
	const ttlMs = pricing.providers.google.ttl_s * 1000;
	const e = estimateSwitch(pricing, query({ cache: { [STRONG]: { lastCallAtMs: NOW - ttlMs - 1 } } }));
	assert.equal(e.warm.current, false);
	close(e.stayNext, 0.045);
	assert.equal(e.paybackCalls, 0); // switching is cheaper right now
});

test("compaction or an effort change invalidates the cache", () => {
	const state = { lastCallAtMs: NOW - 1_000, invalidated: true };
	assert.equal(isWarm(pricing, STRONG, state, 60_000, NOW), false);
});

test("prefixes below the provider minimum never count as cached", () => {
	const state = { lastCallAtMs: NOW - 1_000 };
	assert.equal(isWarm(pricing, MID, state, 4_000, NOW), false); // Gemini minimum 4,096
	assert.equal(isWarm(pricing, MID, state, 5_000, NOW), true);
	assert.equal(isWarm(pricing, STRONG, state, 1_100, NOW), false); // the same Gemini minimum for every model
});

test("output tokens count in both the next call and the per-call saving", () => {
	const e = estimateSwitch(
		pricing,
		query({ expectedOutputTokens: 1_000, cache: { [STRONG]: { lastCallAtMs: NOW }, [CHEAP]: { lastCallAtMs: NOW } } }),
	);
	close(e.stayNext, 0.0045 + 0.00375); // 1k x $3.75/M
	close(e.switchNext, 0.0006 + 0.0004); // both warm: 60k x $0.01/M + 1k x $0.40/M
	close(e.savingPerCall, 60_000 * (0.075 - 0.01) / 1e6 + 1_000 * (3.75 - 0.4) / 1e6);
	assert.equal(e.paybackCalls, 0);
});

test("remaining calls never drop below one", () => {
	assert.equal(estimateSwitch(pricing, query({ callsSoFar: 99 })).remaining, 1);
});

test("actual cost from reported usage splits cached and uncached input", () => {
	close(actualCost(modelPrice(pricing, STRONG), { input: 80_213, cached: 0, output: 640 }), 80_213 * 0.75e-6 + 640 * 3.75e-6);
	close(actualCost(modelPrice(pricing, STRONG), { input: 60_000, cached: 59_904, output: 0 }), 96 * 0.75e-6 + 59_904 * 0.075e-6);
});

test("unknown models fail loudly", () => {
	assert.throws(() => estimateSwitch(pricing, query({ candidate: "openrouter/auto" })), /No price for model openrouter\/auto/);
});

test("pricing.json keeps the SPEC price-ratio rule (strong >= 3x cheap per token)", () => {
	assert.ok(pricing.models[STRONG].input / pricing.models[CHEAP].input >= 3);
	assert.ok(pricing.models[STRONG].output / pricing.models[CHEAP].output >= 3);
});
