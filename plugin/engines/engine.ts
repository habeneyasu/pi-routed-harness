/**
 * The engine interface (SPEC R2). An engine gives advice; the policy decides.
 * Engines are chosen by --router-engine / ROUTER_ENGINE, never by the policy file.
 */

import type { Features } from "../features.ts";
import type { Advice, Effort, Tier } from "../policy.ts";

export interface EngineResult {
	advice: Advice;
	/** "called": computed now; "reused": an earlier answer; "fallback": this engine failed and the rules engine answered. */
	status: "called" | "reused" | "fallback";
	latencyMs: number;
	/** What the engine looked at, for the trace. */
	inputs: Record<string, unknown>;
	error?: string;
}

export interface Engine {
	id: string;
	suggest(f: Features, signal?: AbortSignal): Promise<EngineResult>;
}

/** Effort that goes with each tier when an engine has no better idea. */
export const TIER_EFFORT: Record<Tier, Effort> = { cheap: "low", mid: "medium", strong: "medium" };
