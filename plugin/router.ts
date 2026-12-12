/**
 * The router (SPEC R1, R2, R3, R6, R8): the per-session state that turns each Pi request
 * into a decision, and Pi's events into signals, cache state, spend and traces.
 *
 * Pi-free, so it can be tested offline: index.ts translates Pi's types into these calls.
 */

import { actualCost, type CacheState, estimateSwitch, isWarm, modelPrice, type Pricing, type ReportedUsage } from "./cost.ts";
import type { Engine, EngineResult } from "./engines/engine.ts";
import { buildFeatures } from "./features.ts";
import { activeFloor, type Decision, decide, type Effort, type Policy, type PolicyInput, tierOf } from "./policy.ts";
import { RateLimiter, realSleep, type Sleep } from "./ratelimit.ts";
import { SignalTracker } from "./signals.ts";
import { type DecisionRecord, decisionRecord, type TraceWriter } from "./trace.ts";
import { cacheHitWarning, mapPiUsage } from "./usage.ts";

/** One request, as index.ts reads it from Pi's ModelRouteRequest. */
export interface RouteCall {
	reason: PolicyInput["reason"];
	/** Physical model ("provider/id") and effort of the latest successful response. */
	previous?: { model: string; effort: Effort };
	/** For reason "retry": the failed request's error message. */
	retryError?: string;
	/** The conversation Pi is about to send (used for the task text and the prefix size). */
	messages: readonly unknown[];
	signal?: AbortSignal;
}

export interface RouterDeps {
	policy: Policy;
	pricing: Pricing;
	engine: Engine;
	trace: TraceWriter;
	session: string;
	taskId: string | null;
	routingOff: boolean;
	/** Configs A and B: send every request to this model ("provider/id"); spacing still applies. */
	pinModel?: string;
	now?: () => number;
	sleep?: Sleep;
}

/** Output tokens assumed for the next call before any call has reported usage. */
const DEFAULT_OUTPUT_TOKENS = 500;
const CHARS_PER_TOKEN = 4;

interface CallInfo {
	call: number;
	model: string;
	startedAtMs: number;
	expectedWarm: boolean;
}

export class Router {
	private readonly d: Required<Omit<RouterDeps, "pinModel">> & Pick<RouterDeps, "pinModel">;
	private readonly limiter: RateLimiter;
	private readonly signals: SignalTracker;
	private readonly cache: Record<string, CacheState> = {};
	private readonly touched = new Set<string>();
	private call = 0;
	private signalsEndedFor = 0;
	private callsSinceSwitch = Number.POSITIVE_INFINITY;
	private compactions = 0;
	private pendingReset: "compaction" | null = null;
	private lastUsage?: ReportedUsage;
	private outputTokens: number[] = [];
	private latenciesS: number[] = [];
	private edits = 0;
	private inFlight?: CallInfo;
	/** Totals for the receipt (R7, slice 5e). */
	readonly totals = { spendUsd: 0, switches: 0, calls: 0, byModel: {} as Record<string, { calls: number; usage: ReportedUsage; costUsd: number }> };
	readonly decisions: DecisionRecord[] = [];

	constructor(deps: RouterDeps) {
		this.d = { now: () => Date.now(), sleep: realSleep, ...deps };
		this.signals = new SignalTracker(deps.policy.signals);
		this.limiter = new RateLimiter(
			{ requests: deps.policy.rate_limits_per_minute ?? {}, tokens: deps.policy.token_limits_per_minute },
			this.d.now,
			this.d.sleep,
		);
	}

	/** `/route pin <model>` (undefined to unpin): every later call goes to that model. */
	setPin(model: string | undefined): void {
		this.d.pinModel = model;
	}

	/** `/route off` (true) and `/route on` (false). Off pins the policy's off_model (configuration A). */
	setRoutingOff(off: boolean): void {
		this.d.routingOff = off;
	}

	get mode(): string {
		return this.d.pinModel ? `pinned to ${this.d.pinModel}` : this.d.routingOff ? `off (${this.d.policy.off_model})` : `routing (${this.d.engine.id})`;
	}

	/** Decide the model and effort for the next request, and hold its trace line. */
	async route(c: RouteCall): Promise<Decision> {
		const { policy, pricing } = this.d;
		const now = this.d.now();
		if (c.reason !== "direct" && this.call > this.signalsEndedFor) {
			this.signals.endCall(this.call);
			this.signalsEndedFor = this.call;
		}
		this.call++;

		const taskText = firstUserText(c.messages);
		const prefixTokens = Math.max(
			Math.ceil(JSON.stringify(c.messages).length / CHARS_PER_TOKEN),
			this.lastUsage ? this.lastUsage.input + this.lastUsage.output : 0,
		);
		const summary = this.signals.summary(this.call);
		const current = c.previous && tierOf(policy, c.previous.model) ? c.previous : undefined;
		const touchedPaths = [...this.touched];
		const floorNamed = activeFloor(policy, [], taskText);

		const fixed = this.d.pinModel ?? (this.d.routingOff ? policy.off_model : undefined);
		const engine: EngineResult = fixed
			? { advice: { model: fixed, effort: "default", confidence: 1, rationale: this.d.pinModel ? "pinned" : "routing off" }, status: "reused", latencyMs: 0, inputs: {} }
			: await this.d.engine.suggest(
					buildFeatures({
						reason: c.reason,
						callIndex: this.call,
						prefixTokens,
						current: current ? { ...current, tier: tierOf(policy, current.model) } : undefined,
						compactions: this.compactions,
						lastCacheReset: this.pendingReset ?? undefined,
						taskText,
						sensitivePathsNamed: floorNamed ? [floorNamed.name] : [],
						touchedPaths: touchedPaths.length,
						editsSoFar: this.edits,
						signalScore: summary.score,
						signalTypes: summary.types,
						spendUsd: this.totals.spendUsd,
					}),
					c.signal,
				);

		const expectedOutputTokens = this.outputTokens.length ? median(this.outputTokens) : DEFAULT_OUTPUT_TOKENS;
		const decision = decide(policy, {
			reason: c.reason,
			current,
			advice: engine.advice,
			touchedPaths,
			taskText,
			editsSoFar: this.edits,
			signals: summary,
			callsSinceSwitch: this.callsSinceSwitch,
			spendUsd: this.totals.spendUsd,
			recentLatenciesS: this.latenciesS,
			prefixTokens,
			routingOff: this.d.routingOff,
			pinModel: this.d.pinModel,
			retryError: c.retryError,
			contextWindow: (m) => modelPrice(pricing, m).context_window,
			estimate: (candidate) =>
				estimateSwitch(pricing, {
					prefixTokens,
					current: current!.model,
					candidate,
					cache: this.cache,
					nowMs: now,
					expectedOutputTokens,
					callsSoFar: this.call - 1,
					expectedCallsPerTask: policy.expected_calls_per_task,
				}),
		});

		// What the decision gives up, and the cache state it leaves.
		const lost: string[] = [];
		if (current && decision.model !== current.model) lost.push("thinking", "cache");
		else if (current && decision.effort !== current.effort) {
			lost.push("cache");
			this.cache[decision.model] = { ...this.cache[decision.model], invalidated: true };
		}
		if (c.reason !== "direct") {
			if (decision.switched) {
				this.callsSinceSwitch = 0;
				this.totals.switches++;
			} else this.callsSinceSwitch++;
		}

		// Spacing (§6.1): wait, if needed, before the request is sent. Latency starts after it.
		const waitMs = await this.limiter.acquire(decision.model, prefixTokens, c.signal);
		const sentAt = this.d.now();

		const record = decisionRecord({
			ts: new Date(now).toISOString(),
			session: this.d.session,
			taskId: this.d.taskId,
			call: this.call,
			level: "call",
			reason: c.reason,
			engineId: this.d.engine.id,
			engine,
			policyVersion: policy.version,
			decision,
			lost,
			cacheReset: this.pendingReset,
			waitMs,
		});
		this.pendingReset = null;
		this.decisions.push(record);
		this.d.trace.begin(record);
		this.inFlight = {
			call: this.call,
			model: decision.model,
			startedAtMs: sentAt,
			expectedWarm: isWarm(pricing, decision.model, this.cache[decision.model], prefixTokens, sentAt),
		};
		return decision;
	}

	/** A tool finished: feed the warning signals and the paths the session touched. */
	onTool(t: { toolName: string; args: unknown; isError: boolean; text: string }): void {
		const path = (t.args as { path?: unknown } | null)?.path;
		if (typeof path === "string" && path) this.touched.add(path);
		if ((t.toolName === "edit" || t.toolName === "write") && !t.isError) this.edits++;
		this.signals.recordTool({ call: this.call, toolName: t.toolName, args: t.args, isError: t.isError, text: t.text });
	}

	/** An assistant message ended: record its usage, cost, latency and cache state. */
	onAssistant(m: { model: string; usage: unknown; failed: boolean }): void {
		const info = this.inFlight;
		if (!info) return;
		this.inFlight = undefined;
		const now = this.d.now();
		const { usage, warnings } = mapPiUsage(m.usage);
		const noHit = cacheHitWarning(usage, info.expectedWarm);
		if (noHit) warnings.push(noHit);
		this.d.trace.complete(info.call, usage, warnings);
		const record = this.decisions.find((r) => r.call === info.call);
		if (record) Object.assign(record, { usage_reported: usage, usage_warnings: warnings });
		if (m.failed) return;

		this.totals.calls++;
		this.lastUsage = usage;
		this.outputTokens.push(usage.output);
		this.latenciesS.push((now - info.startedAtMs) / 1000);
		this.cache[m.model] = { lastCallAtMs: now };
		const price = this.d.pricing.models[m.model] ? modelPrice(this.d.pricing, m.model) : undefined;
		const cost = price ? actualCost(price, usage) : 0;
		this.totals.spendUsd += cost;
		const slot = (this.totals.byModel[m.model] ??= { calls: 0, usage: { input: 0, cached: 0, output: 0 }, costUsd: 0 });
		slot.calls++;
		slot.usage.input += usage.input;
		slot.usage.cached += usage.cached;
		slot.usage.output += usage.output;
		slot.costUsd += cost;
	}

	/** Pi compacted the conversation: every cache is cold (SPEC R5). */
	onCompaction(): void {
		this.compactions++;
		this.pendingReset = "compaction";
		for (const model of Object.keys(this.cache)) this.cache[model] = { ...this.cache[model], invalidated: true };
	}

	/** Session end: write any decision still waiting for usage. */
	finish(): void {
		this.d.trace.flush();
	}
}

function median(values: number[]): number {
	const s = [...values].sort((a, b) => a - b);
	const mid = Math.floor(s.length / 2);
	return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** Text of the first user message: in a Harbor run, the task. */
export function firstUserText(messages: readonly unknown[]): string {
	const first = messages.find((m) => (m as { role?: string })?.role === "user") as { content?: unknown } | undefined;
	const content = first?.content;
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content.flatMap((b) => (b?.type === "text" && typeof b.text === "string" ? [b.text] : [])).join("\n");
}
