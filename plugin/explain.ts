/**
 * What the engineer sees (SPEC R7): `/route` explanations and the end-of-task receipt.
 * Pi-free, so it is tested offline; index.ts only prints what these functions return.
 */

import type { Pricing, ReportedUsage } from "./cost.ts";
import type { Policy } from "./policy.ts";
import type { DecisionRecord } from "./trace.ts";

/** One plain sentence per rule id in POLICY.md. */
const RULE_TEXT: Record<string, string> = {
	"engine.advice": "first call of the task, so the engine's advice was taken as given",
	"floor.opening": "no successful edit yet, so the task stays on at least the mid model (the cheap model tends to chat instead of working)",
	"stay.same_tier": "the engine agreed with the model already in use",
	"step_up.signals": "warning signals (failed commands, failing tests, thrashing or no progress) added up, so the router moved to a stronger model",
	"step_down.clean_calls": "enough calm calls in a row and the switch pays back in the calls left, so the router moved to a cheaper model",
	"no_switch.not_clean": "the engine suggested a cheaper model, but there have not been enough calm calls in a row yet",
	"no_switch.payback": "the engine suggested another model, but losing the warm cache would not pay back in the calls left",
	"no_switch.cooldown": "a switch happened recently, so the router waits before switching again",
	"no_switch.low_confidence": "the engine was not confident enough to justify a switch",
	"no_switch.window": "the other model's context window is too small for this conversation",
	"no_switch.sticky_retry": "this is a retry after an error, so it stays on the same model",
	"no_switch.pinned": "routing is pinned to one model",
	"no_switch.off": "routing is switched off, so one fixed model answers",
	"ceiling.reached": "the task reached its spending limit, so the router moved to the cheapest model allowed",
	"latency.reduce_effort": "recent calls were slow, so the reasoning effort was lowered",
	"direct.tier": "this is a summary call (compaction), which goes to the summary model",
	"direct.window_fit": "this summary call needs a model whose window holds the conversation",
};

export function ruleText(rule: string): string {
	if (RULE_TEXT[rule]) return RULE_TEXT[rule];
	if (rule.startsWith("floor.")) return `sensitive code (${rule.slice(6)}) requires at least this model`;
	return "see POLICY.md";
}

const usd = (x: number) => `$${x.toFixed(5)}`;
const short = (model: string) => model.split("/").pop() ?? model;

/** Reference cost of one call: cached × cached price + uncached × input price + output × output price. */
export function callCostUsd(pricing: Pricing, model: string, u: ReportedUsage): number {
	const p = pricing.models[model];
	if (!p) return 0;
	return (u.cached * p.cached_read + (u.input - u.cached) * p.input + u.output * p.output) / 1e6;
}

/** `/route`: one decision in plain words: which model, why, and what staying would have cost. */
export function explainDecision(r: DecisionRecord, pricing: Pricing): string {
	const lines = [
		`Call ${r.call}: ${short(r.decision.model)} (effort ${r.decision.effort})${r.decision.switched ? `, SWITCHED, lost ${r.lost.join(" and ")}` : ""}.`,
		`  Why: ${ruleText(r.policy.rule)} [${r.policy.rule}]. Engine suggested ${short(r.engine.output.model)}: ${r.engine.output.rationale}.`,
	];
	if (r.cost) {
		const payback = r.cost.payback_calls === null ? "never" : `${r.cost.payback_calls.toFixed(1)} calls`;
		lines.push(`  Priced: staying ${usd(r.cost.stay_usd)} vs switching ${usd(r.cost.switch_usd)}; pays back in ${payback}, ${r.cost.remaining_calls} calls expected to remain.`);
	}
	if (r.usage_reported) lines.push(`  Cost of this call: ${usd(callCostUsd(pricing, r.decision.model, r.usage_reported))} (${r.usage_reported.cached} of ${r.usage_reported.input} input tokens cached).`);
	if (r.wait_ms > 0) lines.push(`  Waited ${(r.wait_ms / 1000).toFixed(1)} s first, to stay under the free-tier limit.`);
	return lines.join("\n");
}

export interface Receipt {
	task_id: string | null;
	calls: number;
	switches: number;
	rules_used: Record<string, number>;
	by_model: Record<string, { calls: number; cost_usd: number }>;
	reference_cost_usd: number;
	actual_cost_usd: 0;
	/** The same reported tokens priced at configuration A's model (the policy's off_model). */
	pinned_a_estimate_usd: number;
	saving_vs_pinned_a_usd: number;
	spacing_wait_s: number;
	note: string;
}

/** End-of-task receipt, from the decisions whose usage has arrived. */
export function buildReceipt(decisions: DecisionRecord[], pricing: Pricing, policy: Policy): Receipt {
	const done = decisions.filter((d) => d.usage_reported);
	const byModel: Receipt["by_model"] = {};
	const rules: Record<string, number> = {};
	let cost = 0;
	let pinnedA = 0;
	for (const d of done) {
		const u = d.usage_reported!;
		const c = callCostUsd(pricing, d.decision.model, u);
		cost += c;
		pinnedA += callCostUsd(pricing, policy.off_model, u);
		const m = (byModel[d.decision.model] ??= { calls: 0, cost_usd: 0 });
		m.calls++;
		m.cost_usd += c;
	}
	for (const d of decisions) rules[d.policy.rule] = (rules[d.policy.rule] ?? 0) + 1;
	return {
		task_id: decisions[0]?.task_id ?? null,
		calls: done.length,
		switches: decisions.filter((d) => d.decision.switched).length,
		rules_used: rules,
		by_model: byModel,
		reference_cost_usd: cost,
		actual_cost_usd: 0,
		pinned_a_estimate_usd: pinnedA,
		saving_vs_pinned_a_usd: pinnedA - cost,
		spacing_wait_s: decisions.reduce((s, d) => s + d.wait_ms, 0) / 1000,
		note: `Reference prices from pricing.json; $0 paid on free keys. The pinned-A estimate prices the same reported tokens at ${policy.off_model}; a real A run would differ in tokenizer and number of calls (see RESULTS.md for measured A runs).`,
	};
}

export function formatReceipt(r: Receipt): string {
	const models = Object.entries(r.by_model)
		.map(([m, v]) => `${short(m)} ${v.calls} calls ${usd(v.cost_usd)}`)
		.join("; ");
	return [
		`Routing receipt${r.task_id ? ` for ${r.task_id}` : ""}: ${r.calls} calls, ${r.switches} switch${r.switches === 1 ? "" : "es"}.`,
		`  Models: ${models || "none yet"}.`,
		`  Cost: ${usd(r.reference_cost_usd)} at reference prices ($0 paid). Same tokens pinned to A: ${usd(r.pinned_a_estimate_usd)}, so routing saved ${usd(r.saving_vs_pinned_a_usd)}.`,
		`  Spacing waits: ${r.spacing_wait_s.toFixed(0)} s. Rules: ${Object.entries(r.rules_used).map(([k, v]) => `${k} ×${v}`).join(", ")}.`,
	].join("\n");
}
