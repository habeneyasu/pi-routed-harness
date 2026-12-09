/**
 * Features the engines read (SPEC R2). A plain snapshot, built fresh for every request.
 * No Pi imports and no I/O.
 */

import type { Effort, Tier } from "./policy.ts";

export interface Features {
	// Request
	reason: "user" | "continuation" | "retry" | "direct";
	callIndex: number;
	prefixTokens: number;
	current?: { model: string; tier?: Tier; effort: Effort };
	// Cache
	compactions: number;
	lastCacheReset?: "compaction" | "effort_change" | "ttl";
	// Task
	taskText: string;
	taskChars: number;
	hardKeywords: string[];
	easyKeywords: string[];
	sensitivePathsNamed: string[];
	// Session
	touchedPaths: number;
	editsSoFar: number;
	signalScore: number;
	signalTypes: number;
	spendUsd: number;
}

/** Words that tend to mean subtle or wide work. */
const HARD = ["race", "deadlock", "concurren", "thread", "async", "refactor", "migrat", "security", "vulnerab", "leak", "performance", "regression", "intermittent", "flaky", "architecture", "cache invalidation", "corrupt"];
/** Words that tend to mean small, local work. */
const EASY = ["typo", "rename", "docstring", "readme", "documentation", "comment", "spelling", "bump version", "lint", "formatting", "deprecat"];

export function keywordHits(text: string, words: readonly string[]): string[] {
	const lower = text.toLowerCase();
	return words.filter((w) => lower.includes(w));
}

export interface FeatureInput {
	reason: Features["reason"];
	callIndex: number;
	prefixTokens: number;
	current?: Features["current"];
	compactions: number;
	lastCacheReset?: Features["lastCacheReset"];
	taskText: string;
	sensitivePathsNamed: string[];
	touchedPaths: number;
	editsSoFar: number;
	signalScore: number;
	signalTypes: number;
	spendUsd: number;
}

export function buildFeatures(i: FeatureInput): Features {
	return {
		...i,
		taskChars: i.taskText.length,
		hardKeywords: keywordHits(i.taskText, HARD),
		easyKeywords: keywordHits(i.taskText, EASY),
	};
}
