/**
 * Rules engine: no LLM (SPEC R2). A scored checklist over the features.
 * Runs on every request; it costs nothing and takes microseconds.
 */

import type { Features } from "../features.ts";
import type { Tier } from "../policy.ts";
import { type Engine, type EngineResult, TIER_EFFORT } from "./engine.ts";

export function rulesScore(f: Features): { score: number; reasons: string[] } {
	const reasons: string[] = [];
	let score = 0;
	const add = (points: number, why: string) => {
		score += points;
		reasons.push(`${points > 0 ? "+" : ""}${points} ${why}`);
	};
	if (f.taskChars > 4000) add(2, "long task description");
	else if (f.taskChars > 1500) add(1, "medium task description");
	if (f.hardKeywords.length) add(Math.min(2, f.hardKeywords.length), `hard words: ${f.hardKeywords.slice(0, 3).join(", ")}`);
	if (f.easyKeywords.length) add(-1, `easy words: ${f.easyKeywords.slice(0, 3).join(", ")}`);
	if (f.touchedPaths > 5) add(1, `${f.touchedPaths} files touched`);
	if (f.signalScore >= 2) add(1, `warning signals (score ${f.signalScore})`);
	if (f.compactions > 0) add(1, "long session (compacted)");
	return { score, reasons };
}

export function tierForScore(score: number): Tier {
	return score <= 0 ? "cheap" : score <= 2 ? "mid" : "strong";
}

/** Distance from the nearest tier boundary, mapped to 0.6–0.9. */
function confidenceFor(score: number): number {
	const boundaries = [0.5, 2.5];
	const distance = Math.min(...boundaries.map((b) => Math.abs(score - b)));
	return Math.min(0.9, 0.5 + 0.2 * distance);
}

export class RulesEngine implements Engine {
	readonly id = "rules";
	private readonly models: Record<Tier, string>;

	constructor(models: Record<Tier, string>) {
		this.models = models;
	}

	async suggest(f: Features): Promise<EngineResult> {
		return this.suggestSync(f);
	}

	suggestSync(f: Features): EngineResult {
		const start = performance.now();
		const { score, reasons } = rulesScore(f);
		const tier = tierForScore(score);
		return {
			advice: {
				model: this.models[tier],
				effort: TIER_EFFORT[tier],
				confidence: confidenceFor(score),
				rationale: `rules score ${score} → ${tier}${reasons.length ? ` (${reasons.join("; ")})` : ""}`,
			},
			status: "called",
			latencyMs: performance.now() - start,
			inputs: { score, taskChars: f.taskChars, hardKeywords: f.hardKeywords, easyKeywords: f.easyKeywords, touchedPaths: f.touchedPaths, signalScore: f.signalScore, compactions: f.compactions },
		};
	}
}
