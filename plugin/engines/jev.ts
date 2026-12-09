/**
 * Jev engine: a hosted decision model, reached through OpenRouter (SPEC R2).
 *
 * Jev is called only at a few moments (first request, after a compaction, at a sub-task
 * start, when the warning signals change) and at most maxCalls times per task. In between,
 * its last answer is reused. If Jev fails or times out, the rules engine answers instead.
 *
 * The classify call is injected, so this file has no Pi import and can be tested offline.
 */

import type { Features } from "../features.ts";
import type { Tier } from "../policy.ts";
import { TIERS } from "../policy.ts";
import { type Engine, type EngineResult, TIER_EFFORT } from "./engine.ts";
import { RulesEngine } from "./rules.ts";

/** The parts of Pi's ClassifierResult this engine reads (see Pi's jev-router example). */
export interface ClassifyResult {
	stopReason: string;
	answers?: Record<string, { type: string; probabilities?: Record<string, number> }>;
	errorMessage?: string;
}

export type Classify = (
	context: { state: Record<string, unknown>; questions: Record<string, unknown> },
	signal: AbortSignal,
) => Promise<ClassifyResult>;

export interface JevOptions {
	classify: Classify;
	models: Record<Tier, string>;
	/** Jev calls allowed per task. */
	maxCalls?: number;
	timeoutMs?: number;
	/** Characters of task text sent to Jev. */
	maxTaskChars?: number;
}

/** The question Jev answers: which tier this work needs. */
export const TIER_QUESTION = {
	tier: {
		type: "choice",
		instructions: "Which model tier does the software engineering work in `task` need next, given the session so far in `session`?",
		criteria: {
			cheap: "Small, local work: a typo, config or docs change, or a one-file fix with an obvious cause",
			mid: "Ordinary bug fix or feature across a few files",
			strong: "Subtle debugging, concurrency, cross-cutting design, or work that has already failed repeatedly",
		},
	},
} as const;

export class JevEngine implements Engine {
	readonly id = "jev";
	private readonly opts: Required<JevOptions>;
	private readonly rules: RulesEngine;
	private calls = 0;
	private last?: { advice: EngineResult["advice"]; atCall: number; compactions: number; signalTypes: number };

	constructor(opts: JevOptions) {
		this.opts = { maxCalls: 6, timeoutMs: 8_000, maxTaskChars: 4_000, ...opts };
		this.rules = new RulesEngine(opts.models);
	}

	/** Jev is asked again only when something it saw has changed, and within the per-task cap. */
	private shouldCall(f: Features): boolean {
		if (!this.last) return true;
		if (this.calls >= this.opts.maxCalls) return false;
		return f.compactions > this.last.compactions || f.signalTypes !== this.last.signalTypes || f.reason === "user";
	}

	async suggest(f: Features, signal?: AbortSignal): Promise<EngineResult> {
		const state = {
			task: f.taskText.slice(0, this.opts.maxTaskChars),
			session: {
				calls_so_far: f.callIndex,
				current_tier: f.current?.tier ?? "none",
				files_touched: f.touchedPaths,
				edits_so_far: f.editsSoFar,
				warning_signal_score: f.signalScore,
				compactions: f.compactions,
			},
		};
		const inputs = { state_chars: JSON.stringify(state).length, calls_used: this.calls, max_calls: this.opts.maxCalls };

		if (!this.shouldCall(f) && this.last) {
			return { advice: this.last.advice, status: "reused", latencyMs: 0, inputs: { ...inputs, from_call: this.last.atCall } };
		}

		const start = performance.now();
		const timeout = AbortSignal.timeout(this.opts.timeoutMs);
		const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
		try {
			this.calls++;
			const result = await this.opts.classify({ state, questions: TIER_QUESTION }, combined);
			const answer = result.stopReason === "stop" ? result.answers?.tier : undefined;
			const probs = answer?.type === "choice" ? answer.probabilities : undefined;
			if (!probs) throw new Error(result.errorMessage ?? `Jev returned no tier (stopReason ${result.stopReason})`);
			const [tier, p] = TIERS.map((t) => [t, probs[t] ?? 0] as const).reduce((a, b) => (b[1] > a[1] ? b : a));
			const advice = {
				model: this.opts.models[tier],
				effort: TIER_EFFORT[tier],
				confidence: p,
				rationale: `jev → ${tier} (${TIERS.map((t) => `${t} ${(probs[t] ?? 0).toFixed(2)}`).join(", ")})`,
			};
			this.last = { advice, atCall: f.callIndex, compactions: f.compactions, signalTypes: f.signalTypes };
			return { advice, status: "called", latencyMs: performance.now() - start, inputs };
		} catch (err) {
			const fallback = this.rules.suggestSync(f);
			return {
				...fallback,
				status: "fallback",
				latencyMs: performance.now() - start,
				inputs,
				error: err instanceof Error ? err.message : String(err),
			};
		}
	}
}
