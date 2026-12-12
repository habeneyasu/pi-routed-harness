/**
 * Routing policy (SPEC R1, R5, R6).
 *
 * The engine's answer is advice. decide() turns it into the final model and effort,
 * and names the rule that fired. Every rule id here is described in POLICY.md.
 * No Pi imports and no I/O besides loadPolicy().
 */

import { readFileSync } from "node:fs";
import { parse } from "yaml";
import type { SwitchEstimate } from "./cost.ts";
import { SIGNAL_KINDS, type SignalConfig } from "./signals.ts";

export const TIERS = ["cheap", "mid", "strong"] as const;
export type Tier = (typeof TIERS)[number];

/** Pi's thinking levels, lowest first; "default" leaves Pi's selected level unchanged. */
export const EFFORTS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number] | "default";

/** Tokens Pi keeps free in the context window before it compacts (Pi compaction docs). */
export const COMPACTION_RESERVE_TOKENS = 16_384;

export interface Floor {
	name: string;
	paths: string[];
	min_tier: Tier;
}

export interface Policy {
	version: string;
	allowed_models: Record<Tier, string>;
	off_model: string;
	floors: Floor[];
	/** Every task starts at this tier or above until it has made `until_edits` successful edits. */
	opening_floor?: { min_tier: Tier; until_edits: number };
	/** Free-tier spacing: most requests per model in any 60 s, by provider (SPEC §6.1). */
	rate_limits_per_minute?: Record<string, number>;
	/** Free-tier spacing: most input tokens per model in any 60 s, by provider (SPEC §6.1). */
	token_limits_per_minute?: Record<string, number>;
	cost_ceiling_usd_per_task: number;
	latency_target_s_per_call: number;
	step_up: { score_threshold: number; min_signal_types: number };
	step_down: { min_clean_calls: number };
	no_switch: { cooldown_calls: number; min_confidence: number };
	signals: SignalConfig;
	direct_tier: Tier;
	expected_calls_per_task: number;
}

export interface Advice {
	model: string;
	effort: Effort;
	confidence: number;
	rationale: string;
}

export interface Signals {
	/** Weighted score over the recent window. */
	score: number;
	/** How many different kinds of signal contributed. */
	types: number;
	/** Calls in a row with no warning signal. */
	cleanCalls: number;
}

export interface PolicyInput {
	reason: "user" | "continuation" | "retry" | "direct";
	/** Model and effort of the last successful call; undefined on the first call. */
	current?: { model: string; effort: Effort };
	advice: Advice;
	touchedPaths: string[];
	taskText: string;
	/** Successful edit/write tool calls so far in this task (for the opening floor). */
	editsSoFar: number;
	signals: Signals;
	callsSinceSwitch: number;
	spendUsd: number;
	recentLatenciesS: number[];
	prefixTokens: number;
	routingOff: boolean;
	/** Configs A and B: always this model, no routing (only spacing applies). */
	pinModel?: string;
	/** For reason "retry": the failed request's error message. */
	retryError?: string;
	/** Context window of a model, in tokens. */
	contextWindow: (model: string) => number;
	/** Switch-cost estimate from the current model to a candidate (cost.ts). */
	estimate: (candidate: string) => SwitchEstimate;
}

export interface Decision {
	model: string;
	effort: Effort;
	/** Rule that decided the outcome, e.g. "floor.payments" or "no_switch.payback". */
	rule: string;
	switched: boolean;
	floor?: { name: string; tier: Tier };
	estimate?: SwitchEstimate;
	notes: string[];
}

// ---------------------------------------------------------------- loading

export function loadPolicy(path: string): Policy {
	return validatePolicy(parse(readFileSync(path, "utf8")));
}

export function validatePolicy(raw: unknown): Policy {
	const p = raw as Policy;
	const fail = (msg: string): never => {
		throw new Error(`policy.yaml: ${msg}`);
	};
	if (!p || typeof p !== "object") fail("not a mapping");
	if (typeof p.version !== "string") fail("version must be a quoted string");
	for (const tier of TIERS) if (typeof p.allowed_models?.[tier] !== "string") fail(`allowed_models.${tier} is missing`);
	if (typeof p.off_model !== "string") fail("off_model is missing");
	if (!Array.isArray(p.floors)) fail("floors must be a list");
	for (const f of p.floors) {
		if (!f.name || !Array.isArray(f.paths) || !TIERS.includes(f.min_tier)) fail(`floor ${f.name ?? "?"} needs name, paths and a valid min_tier`);
	}
	if (p.opening_floor !== undefined) {
		const o = p.opening_floor;
		if (!o || !TIERS.includes(o.min_tier) || !Number.isInteger(o.until_edits) || o.until_edits < 1)
			fail("opening_floor needs a valid min_tier and until_edits >= 1");
	}
	for (const key of ["rate_limits_per_minute", "token_limits_per_minute"] as const) {
		const r = p[key];
		if (r === undefined) continue;
		if (!r || typeof r !== "object" || Object.values(r).some((v) => !Number.isInteger(v) || v < 1))
			fail(`${key} must map providers to whole numbers >= 1`);
	}
	if (!TIERS.includes(p.direct_tier)) fail("direct_tier must be cheap, mid or strong");
	const positive: [string, unknown][] = [
		["cost_ceiling_usd_per_task", p.cost_ceiling_usd_per_task],
		["latency_target_s_per_call", p.latency_target_s_per_call],
		["step_up.score_threshold", p.step_up?.score_threshold],
		["step_up.min_signal_types", p.step_up?.min_signal_types],
		["step_down.min_clean_calls", p.step_down?.min_clean_calls],
		["expected_calls_per_task", p.expected_calls_per_task],
		["signals.window_calls", p.signals?.window_calls],
		["signals.thrash_edits", p.signals?.thrash_edits],
		["signals.thrash_window_calls", p.signals?.thrash_window_calls],
		["signals.no_progress_calls", p.signals?.no_progress_calls],
	];
	for (const [key, value] of positive) if (typeof value !== "number" || value <= 0) fail(`${key} must be a positive number`);
	if (typeof p.no_switch?.cooldown_calls !== "number" || p.no_switch.cooldown_calls < 0) fail("no_switch.cooldown_calls must be >= 0");
	const conf = p.no_switch?.min_confidence;
	if (typeof conf !== "number" || conf < 0 || conf > 1) fail("no_switch.min_confidence must be between 0 and 1");
	for (const kind of SIGNAL_KINDS) {
		const w = p.signals?.weights?.[kind];
		if (typeof w !== "number" || w < 0) fail(`signals.weights.${kind} must be a number >= 0`);
	}
	return p;
}

// ---------------------------------------------------------------- helpers

export function tierOf(policy: Policy, model: string): Tier | undefined {
	return TIERS.find((t) => policy.allowed_models[t] === model);
}

const rank = (t: Tier) => TIERS.indexOf(t);
const maxTier = (a: Tier, b: Tier): Tier => (rank(a) >= rank(b) ? a : b);

/** Minimal glob: "**" matches any path, "*" matches within one path segment. */
export function globToRegExp(glob: string): RegExp {
	let re = "";
	for (let i = 0; i < glob.length; i++) {
		const c = glob[i];
		if (c === "*" && glob[i + 1] === "*") {
			re += ".*";
			i++;
		} else if (c === "*") re += "[^/]*";
		else re += c.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
	}
	return new RegExp(`^${re}$`);
}

function normalizePath(p: string): string {
	return p.replace(/^\/(workspace|testbed|app|repo)\//, "").replace(/^\.?\//, "");
}

/** True if the text names the literal directory, not as part of a longer name ("auth/" but not "oauth/"). */
function namesPath(text: string, literal: string): boolean {
	const escaped = literal.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
	return new RegExp(`(^|[^\\w-])${escaped}`).test(text);
}

/** The highest floor triggered by paths the session touched or by sensitive paths named in the task text. */
export function activeFloor(policy: Policy, touchedPaths: string[], taskText: string): { name: string; tier: Tier } | undefined {
	let best: { name: string; tier: Tier } | undefined;
	for (const floor of policy.floors) {
		const hit = floor.paths.some((glob) => {
			const re = globToRegExp(glob);
			if (touchedPaths.some((p) => re.test(normalizePath(p)) || re.test(p))) return true;
			const literal = glob.split("*")[0];
			return literal.length > 0 && namesPath(taskText, literal);
		});
		if (hit && (!best || rank(floor.min_tier) > rank(best.tier))) best = { name: floor.name, tier: floor.min_tier };
	}
	return best;
}

/** Raise a path floor to the opening floor while the task has made fewer edits than it asks for. */
export function withOpeningFloor(
	policy: Policy,
	floor: { name: string; tier: Tier } | undefined,
	editsSoFar: number,
): { name: string; tier: Tier } | undefined {
	const o = policy.opening_floor;
	if (!o || editsSoFar >= o.until_edits) return floor;
	if (floor && rank(floor.tier) >= rank(o.min_tier)) return floor;
	return { name: "opening", tier: o.min_tier };
}

function median(values: number[]): number | undefined {
	if (values.length === 0) return undefined;
	const s = [...values].sort((a, b) => a - b);
	const mid = Math.floor(s.length / 2);
	return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function lowerEffort(effort: Effort): Effort {
	if (effort === "default") return "low";
	const i = EFFORTS.indexOf(effort);
	return EFFORTS[Math.max(0, i - 1)];
}

const RETRY_SWITCH_ERRORS = /context.{0,20}(overflow|length|too long|window)|overloaded|\b529\b|\b503\b/i;

// ---------------------------------------------------------------- decide

export function decide(policy: Policy, input: PolicyInput): Decision {
	const notes: string[] = [];

	// Pinned (configs A and B): one model for the whole task; never a model change.
	if (input.pinModel) {
		return { model: input.pinModel, effort: "default", rule: "no_switch.pinned", switched: !!input.current && input.current.model !== input.pinModel, notes };
	}

	// Routing off: always the single pinned model.
	if (input.routingOff) {
		return { model: policy.off_model, effort: "default", rule: "no_switch.off", switched: input.current?.model !== policy.off_model, notes };
	}

	const floor = withOpeningFloor(policy, activeFloor(policy, input.touchedPaths, input.taskText), input.editsSoFar);

	// Compaction summaries and other requests outside the agent loop.
	if (input.reason === "direct") {
		const wanted = floor ? maxTier(policy.direct_tier, floor.tier) : policy.direct_tier;
		const fits = (t: Tier) => input.contextWindow(policy.allowed_models[t]) >= input.prefixTokens + COMPACTION_RESERVE_TOKENS;
		if (fits(wanted)) return { model: policy.allowed_models[wanted], effort: "default", rule: "direct.tier", switched: false, floor, notes };
		const fitting = TIERS.find(fits) ?? "cheap";
		notes.push(`${wanted} window too small for ${input.prefixTokens} tokens`);
		return { model: policy.allowed_models[fitting], effort: "default", rule: "direct.window_fit", switched: false, floor, notes };
	}

	const current = input.current;
	const currentTier = current ? tierOf(policy, current.model) : undefined;

	// Retries stay on the failed model unless the error says that model cannot serve the request.
	if (input.reason === "retry" && current && !(input.retryError && RETRY_SWITCH_ERRORS.test(input.retryError))) {
		return { model: current.model, effort: current.effort, rule: "no_switch.sticky_retry", switched: false, floor, notes };
	}

	// 1. Start from the engine's advice.
	let adviceTier = tierOf(policy, input.advice.model);
	if (!adviceTier) {
		notes.push(`advice ${input.advice.model} is not an allowed model; ignored`);
		adviceTier = currentTier ?? "mid";
	}
	let target: Tier = adviceTier;
	let rule = "engine.advice";
	let effort: Effort = input.advice.effort;

	// First call: nothing is warm yet, so take the advice, raised to any floor.
	if (!current || !currentTier) {
		if (floor && rank(floor.tier) > rank(target)) {
			target = floor.tier;
			rule = `floor.${floor.name}`;
		}
		return { model: policy.allowed_models[target], effort, rule, switched: false, floor, notes };
	}

	// 2. Run signals: step up on trouble; step down only after enough clean calls.
	const stepUp = input.signals.score >= policy.step_up.score_threshold && input.signals.types >= policy.step_up.min_signal_types;
	if (stepUp) {
		const up = TIERS[Math.min(TIERS.length - 1, rank(currentTier) + 1)];
		if (rank(up) > rank(target)) {
			target = up;
			rule = "step_up.signals";
		}
	} else if (rank(target) < rank(currentTier)) {
		if (input.signals.cleanCalls >= policy.step_down.min_clean_calls) {
			target = TIERS[rank(currentTier) - 1]; // one tier at a time
			rule = "step_down.clean_calls";
		} else {
			target = currentTier;
			rule = "no_switch.not_clean";
		}
	}

	// 3. Cost ceiling: no more steps up; go to the cheapest tier the floor allows.
	const ceilingReached = input.spendUsd >= policy.cost_ceiling_usd_per_task;
	if (ceilingReached) {
		target = floor ? floor.tier : "cheap";
		rule = "ceiling.reached";
	}

	// 4. Floors win over everything above.
	let floorForced = false;
	if (floor && rank(floor.tier) > rank(target)) {
		target = floor.tier;
		rule = `floor.${floor.name}`;
		floorForced = rank(floor.tier) > rank(currentTier);
	}

	// 5. Latency: lower the effort when calls run slow and nothing demands strength (no step-up, no active floor).
	const med = median(input.recentLatenciesS.slice(-5));
	if (med !== undefined && med > policy.latency_target_s_per_call && !stepUp && !floor) {
		effort = lowerEffort(current.effort === "default" ? effort : current.effort);
		notes.push(`median latency ${med.toFixed(1)}s > target ${policy.latency_target_s_per_call}s`);
		if (target === currentTier) rule = "latency.reduce_effort";
	}

	const targetModel = policy.allowed_models[target];
	const modelChanges = targetModel !== current.model;
	// Effort-only changes break the cache for no price saving: only the latency rule may make one.
	if (!modelChanges && effort !== current.effort && rule !== "latency.reduce_effort") effort = current.effort;
	const effortChanges = effort !== current.effort;

	if (!modelChanges && !effortChanges) {
		const stayRule = rule === "engine.advice" || rule === "step_up.signals" ? "stay.same_tier" : rule;
		return { model: current.model, effort: current.effort, rule: stayRule, switched: false, floor, notes };
	}

	const stay = (why: string): Decision => ({ model: current.model, effort: current.effort, rule: why, switched: false, floor, notes });

	// 6. No-switch rules. A floor that raises the tier overrides all of them.
	const estimate = modelChanges ? input.estimate(targetModel) : undefined;
	if (!floorForced) {
		if (input.callsSinceSwitch < policy.no_switch.cooldown_calls) return { ...stay("no_switch.cooldown"), estimate };
		if (modelChanges && input.contextWindow(targetModel) < input.prefixTokens + COMPACTION_RESERVE_TOKENS) {
			return { ...stay("no_switch.window"), estimate };
		}
		if (rule === "engine.advice" && input.advice.confidence < policy.no_switch.min_confidence) {
			return { ...stay("no_switch.low_confidence"), estimate };
		}
		const costDriven = rule === "engine.advice" || rule === "step_down.clean_calls" || rule === "ceiling.reached";
		if (costDriven && estimate && estimate.paybackCalls > estimate.remaining) return { ...stay("no_switch.payback"), estimate };
	} else if (modelChanges && input.contextWindow(targetModel) < input.prefixTokens + COMPACTION_RESERVE_TOKENS) {
		notes.push("forced compaction: floor overrides no_switch.window");
	}

	return { model: targetModel, effort, rule, switched: true, floor, estimate, notes };
}
