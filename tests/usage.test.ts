import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { actualCost, modelPrice, type Pricing } from "../plugin/cost.ts";
import { cacheHitWarning, mapPiUsage } from "../plugin/usage.ts";

const pricing: Pricing = JSON.parse(readFileSync(new URL("../plugin/pricing.json", import.meta.url), "utf8"));
const fixture = JSON.parse(readFileSync(new URL("./fixtures/pi-usage-gemini.json", import.meta.url), "utf8"));
const records: { stopReason: string; usage: Record<string, number> }[] = fixture.records;
const [noCache, cacheHit] = records;
const failed = records.find((r) => r.stopReason === "error")!;

test("recorded Gemini usage: Pi's input excludes cached tokens, so cached tokens are added back", () => {
	const { usage, warnings } = mapPiUsage(cacheHit.usage); // input 3,433, cacheRead 4,051, output 68
	assert.deepEqual(usage, { input: 3_433 + 4_051, cached: 4_051, output: 68 });
	assert.deepEqual(warnings, []);
});

test("every recorded call maps to the total Pi reported, and cache hits stay non-zero", () => {
	for (const r of records) {
		const { usage, warnings } = mapPiUsage(r.usage);
		assert.equal(usage.input + usage.output, r.usage.totalTokens);
		assert.equal(usage.cached, r.usage.cacheRead);
		if (r.usage.cacheRead > 0) assert.ok(usage.cached > 0);
		assert.deepEqual(warnings, []);
	}
});

test("reasoning tokens are part of output and are not counted twice", () => {
	const { usage } = mapPiUsage(noCache.usage); // output 51 includes reasoning 25
	assert.equal(usage.output, 51);
	assert.equal(usage.input + usage.output, 2_045);
});

test("a failed call maps to zeros without warnings", () => {
	const { usage, warnings } = mapPiUsage(failed.usage);
	assert.deepEqual(usage, { input: 0, cached: 0, output: 0 });
	assert.deepEqual(warnings, []);
	assert.equal(cacheHitWarning(usage, true), undefined);
});

test("the cost of a cache hit uses the cached price for the cached part", () => {
	const { usage } = mapPiUsage(cacheHit.usage);
	const price = modelPrice(pricing, "google/gemini-3.5-flash-lite");
	const expected = (3_433 * 0.3 + 4_051 * 0.03 + 68 * 2.5) / 1e6;
	assert.ok(Math.abs(actualCost(price, usage) - expected) < 1e-12);
});

test("incident I1: reading Pi's input as the total would overcharge the cache hit", () => {
	const price = modelPrice(pricing, "google/gemini-3.5-flash-lite");
	const right = actualCost(price, mapPiUsage(cacheHit.usage).usage);
	const wrong = actualCost(price, { input: 3_433, cached: 0, output: 68 }); // cached tokens lost
	assert.notEqual(right, wrong);
	assert.equal(cacheHitWarning({ input: 3_433, cached: 0, output: 68 }, true), "no_cache_hit");
});

test("a warm call with no cached tokens is flagged; a cold one is not", () => {
	const { usage } = mapPiUsage(noCache.usage);
	assert.equal(cacheHitWarning(usage, true), "no_cache_hit");
	assert.equal(cacheHitWarning(usage, false), undefined);
});

test("a renamed or missing field is read as 0 and flagged, never silently", () => {
	const renamed = { input: 3_433, output: 68, cache_read_tokens: 4_051, cacheWrite: 0, totalTokens: 7_552 };
	const { usage, warnings } = mapPiUsage(renamed);
	assert.equal(usage.cached, 0);
	assert.ok(warnings.includes("usage_field_missing"));
	assert.ok(warnings.includes("usage_total_mismatch"));
});

test("cache-write tokens count as uncached input", () => {
	const { usage } = mapPiUsage({ input: 100, output: 10, cacheRead: 0, cacheWrite: 900, totalTokens: 1_010 });
	assert.deepEqual(usage, { input: 1_000, cached: 0, output: 10 });
});
