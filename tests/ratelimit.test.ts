import assert from "node:assert/strict";
import { test } from "node:test";
import { RateLimiter } from "../plugin/ratelimit.ts";

function limiter(requests: Record<string, number>, tokens?: Record<string, number>) {
	let clock = 0;
	const slept: number[] = [];
	const rl = new RateLimiter({ requests, tokens }, () => clock, async (ms) => {
		slept.push(ms);
		clock += ms;
	});
	return { rl, slept, tick: (ms: number) => (clock += ms) };
}

test("under the limit nothing waits; the next request waits until the oldest leaves the 60 s window", async () => {
	const { rl, slept, tick } = limiter({ google: 3 });
	for (let i = 0; i < 3; i++) {
		assert.equal(await rl.acquire("google/gemini-2.5-flash-lite"), 0);
		tick(1_000);
	}
	const waited = await rl.acquire("google/gemini-2.5-flash-lite");
	assert.equal(slept.length, 1);
	assert.equal(waited, 60_000 - 3_000 + 1);
});

test("limits count per model, and a provider with no limit is never spaced", async () => {
	const { rl, slept } = limiter({ google: 1 });
	await rl.acquire("google/gemini-2.5-flash-lite");
	assert.equal(await rl.acquire("google/gemini-3.5-flash-lite"), 0);
	for (let i = 0; i < 50; i++) assert.equal(await rl.acquire("openrouter/x"), 0);
	assert.equal(slept.length, 0);
});

test("an aborted request stops waiting", async () => {
	const rl = new RateLimiter({ requests: { google: 1 } }, () => 0);
	await rl.acquire("google/m");
	const ac = new AbortController();
	const pending = rl.acquire("google/m", 0, ac.signal);
	ac.abort(new Error("stop"));
	await assert.rejects(pending, /stop/);
});

test("token limit: a request that would pass the minute's token budget waits; an oversized one goes once the window is empty", async () => {
	const { rl, slept, tick } = limiter({ google: 100 }, { google: 100_000 });
	assert.equal(await rl.acquire("google/m", 40_000), 0);
	tick(10_000);
	assert.equal(await rl.acquire("google/m", 40_000), 0);
	tick(10_000);
	// 80K used; 30K more would make 110K > 100K: wait until the first leaves the window.
	assert.equal(await rl.acquire("google/m", 30_000), 60_000 - 20_000 + 1);
	assert.equal(slept.length, 1);
	// A request bigger than the whole budget waits for an empty window, then goes.
	const waited = await rl.acquire("google/m", 150_000);
	assert.ok(waited > 0);
	assert.equal(slept.length, 3);
});
