/**
 * Switch-cost estimator (SPEC R3).
 *
 * Pure functions: no Pi imports, no I/O. Prices come from pricing.json, passed in.
 * All costs are in USD.
 */

export interface ProviderInfo {
	ttl_s: number;
	min_cacheable_tokens: number;
}

export interface ModelPrice {
	provider: string;
	/** USD per 1M tokens. */
	input: number;
	cached_read: number;
	/** Cold prefix cost as a multiple of the input price (1.0 = no write premium). */
	cache_write_multiplier: number;
	output: number;
	context_window: number;
}

export interface Pricing {
	version: string;
	providers: Record<string, ProviderInfo>;
	models: Record<string, ModelPrice>;
}

/** What the router knows about one model's prompt cache. */
export interface CacheState {
	/** Time of the last call to this model, in ms; undefined if never called. */
	lastCallAtMs?: number;
	/** Set by a compaction or an effort change since the last call. */
	invalidated?: boolean;
}

export interface SwitchQuery {
	prefixTokens: number;
	current: string;
	candidate: string;
	cache: Record<string, CacheState>;
	nowMs: number;
	expectedOutputTokens: number;
	callsSoFar: number;
	expectedCallsPerTask: number;
}

export interface SwitchEstimate {
	stayNext: number;
	switchNext: number;
	/** Saving on each later call once the candidate's cache is warm; can be negative. */
	savingPerCall: number;
	remaining: number;
	/** Later calls needed to recover the extra cost of switching now; 0 if switching is not dearer. */
	paybackCalls: number;
	warm: { current: boolean; candidate: boolean };
	ttlUsedS: { current: number; candidate: number };
}

export interface ReportedUsage {
	/** Total input tokens, cached included. */
	input: number;
	cached: number;
	output: number;
}

const PER_TOKEN = 1 / 1_000_000;

export function modelPrice(pricing: Pricing, model: string): ModelPrice {
	const price = pricing.models[model];
	if (!price) throw new Error(`No price for model ${model} in pricing.json`);
	return price;
}

function providerInfo(pricing: Pricing, price: ModelPrice): ProviderInfo {
	const info = pricing.providers[price.provider];
	if (!info) throw new Error(`No provider entry for ${price.provider} in pricing.json`);
	return info;
}

/** A model's cache counts as warm only if it was called within the TTL, nothing reset it, and the prefix is cacheable. */
export function isWarm(pricing: Pricing, model: string, state: CacheState | undefined, prefixTokens: number, nowMs: number): boolean {
	const info = providerInfo(pricing, modelPrice(pricing, model));
	if (!state || state.lastCallAtMs === undefined || state.invalidated) return false;
	if (prefixTokens < info.min_cacheable_tokens) return false;
	return nowMs - state.lastCallAtMs < info.ttl_s * 1000;
}

/** Input cost of the next call for a given prefix, warm or cold. */
export function prefixCost(price: ModelPrice, prefixTokens: number, warm: boolean): number {
	const perToken = warm ? price.cached_read : price.input * price.cache_write_multiplier;
	return prefixTokens * perToken * PER_TOKEN;
}

export function estimateSwitch(pricing: Pricing, q: SwitchQuery): SwitchEstimate {
	const cur = modelPrice(pricing, q.current);
	const cand = modelPrice(pricing, q.candidate);
	const warmCur = isWarm(pricing, q.current, q.cache[q.current], q.prefixTokens, q.nowMs);
	const warmCand = isWarm(pricing, q.candidate, q.cache[q.candidate], q.prefixTokens, q.nowMs);

	const output = (price: ModelPrice) => q.expectedOutputTokens * price.output * PER_TOKEN;
	const stayNext = prefixCost(cur, q.prefixTokens, warmCur) + output(cur);
	const switchNext = prefixCost(cand, q.prefixTokens, warmCand) + output(cand);

	// Later calls: both caches warm, so compare read prices and output prices.
	const savingPerCall =
		q.prefixTokens * (cur.cached_read - cand.cached_read) * PER_TOKEN +
		q.expectedOutputTokens * (cur.output - cand.output) * PER_TOKEN;

	const extra = switchNext - stayNext;
	const paybackCalls = extra <= 0 ? 0 : savingPerCall > 0 ? extra / savingPerCall : Number.POSITIVE_INFINITY;

	return {
		stayNext,
		switchNext,
		savingPerCall,
		remaining: Math.max(1, q.expectedCallsPerTask - q.callsSoFar),
		paybackCalls,
		warm: { current: warmCur, candidate: warmCand },
		ttlUsedS: {
			current: providerInfo(pricing, cur).ttl_s,
			candidate: providerInfo(pricing, cand).ttl_s,
		},
	};
}

/** What a call actually cost, from the usage the provider reported. */
export function actualCost(price: ModelPrice, usage: ReportedUsage): number {
	const uncached = Math.max(0, usage.input - usage.cached);
	return (
		(uncached * price.input * price.cache_write_multiplier + usage.cached * price.cached_read + usage.output * price.output) *
		PER_TOKEN
	);
}
