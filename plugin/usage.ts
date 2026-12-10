/**
 * Reading the usage Pi reports after each LLM call (SPEC R3, lesson of incident I1).
 *
 * Pi reports `input` WITHOUT cached tokens: input + output + cacheRead + cacheWrite = totalTokens
 * (observed in the 2026-12-10 smoke test). cost.ts expects `input` WITH cached tokens.
 * Reasoning tokens are already part of `output`, so they are not added again.
 *
 * Pure functions: no Pi imports, no I/O.
 */

import type { ReportedUsage } from "./cost.ts";

/** The usage object on a Pi assistant message (the `cost` field is ignored). */
export interface PiUsage {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	reasoning?: number;
	totalTokens?: number;
}

export type UsageWarning =
	/** A warm call with a cacheable prefix reported no cached tokens: the cache or the mapping is wrong. */
	| "no_cache_hit"
	/** Pi's parts do not add up to its total: Pi's usage convention may have changed. */
	| "usage_total_mismatch"
	/** A count was missing or not a number and was read as 0. */
	| "usage_field_missing";

export interface MappedUsage {
	usage: ReportedUsage;
	warnings: UsageWarning[];
}

const COUNT_FIELDS = ["input", "output", "cacheRead", "cacheWrite"] as const;

/** Map Pi's usage to ReportedUsage: input = input + cacheRead + cacheWrite, cached = cacheRead. */
export function mapPiUsage(raw: unknown): MappedUsage {
	const u = (raw ?? {}) as Record<string, unknown>;
	const warnings: UsageWarning[] = [];
	const count = (key: string): number => {
		const v = u[key];
		if (typeof v === "number" && Number.isFinite(v) && v >= 0) return v;
		if (!warnings.includes("usage_field_missing")) warnings.push("usage_field_missing");
		return 0;
	};
	const [input, output, cacheRead, cacheWrite] = COUNT_FIELDS.map(count);
	if (typeof u.totalTokens === "number" && u.totalTokens !== input + output + cacheRead + cacheWrite) {
		warnings.push("usage_total_mismatch");
	}
	return { usage: { input: input + cacheRead + cacheWrite, cached: cacheRead, output }, warnings };
}

/**
 * The warning that turns a silent cost error into a visible one: the router expected a cache hit
 * (the model was warm and the prefix long enough) but the call reported 0 cached tokens.
 */
export function cacheHitWarning(usage: ReportedUsage, expectedWarm: boolean): UsageWarning | undefined {
	return expectedWarm && usage.input > 0 && usage.cached === 0 ? "no_cache_hit" : undefined;
}
