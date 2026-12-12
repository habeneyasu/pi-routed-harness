/**
 * pi-routed-harness: model-routing plugin for Pi (SPEC §4).
 *
 * Registers the virtual model `routed-harness/auto`. Pi calls its route() before every
 * request; the Router (router.ts) decides the physical model and effort. Pi's events feed
 * the Router: tool results (signals), assistant messages (usage), compaction (cache reset).
 *
 * Settings (environment): ROUTER_ENGINE = rules | jev (default rules), ROUTER_OFF=1 pins
 * the policy's off_model, ROUTER_PIN=<provider/id> pins one model for configs A and B (spacing
 * only, no routing), ROUTER_TASK_ID names the task in traces.
 * This file only translates Pi's types; it never changes Pi's context or requests (R5).
 */

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { VERSION as PI_VERSION } from "@earendil-works/pi-coding-agent";
import type { Pricing } from "./cost.ts";
import { createEngine } from "./engines/index.ts";
import type { Classify } from "./engines/jev.ts";
import { type Effort, loadPolicy } from "./policy.ts";
import { Router } from "./router.ts";
import { buildReceipt, explainDecision, formatReceipt } from "./explain.ts";
import { fileSink, TRACE_FILE, TraceWriter } from "./trace.ts";

export const PLUGIN_NAME = "pi-routed-harness";
export const PLUGIN_VERSION = "0.1.0";

const VIRTUAL_PROVIDER = "routed-harness";
const VIRTUAL_ID = "auto";
const here = (file: string) => fileURLToPath(new URL(file, import.meta.url));

type PiModel = { provider: string; id: string };
const modelKey = (m: PiModel) => `${m.provider}/${m.id}`;

function textOf(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content.flatMap((b) => (b?.type === "text" && typeof b.text === "string" ? [b.text] : [])).join("\n");
}

export default function (pi: ExtensionAPI) {
	const policy = loadPolicy(here("./policy.yaml"));
	const pricing: Pricing = JSON.parse(readFileSync(here("./pricing.json"), "utf8"));
	const engineId = process.env.ROUTER_ENGINE || "rules";
	const routingOff = process.env.ROUTER_OFF === "1";
	// Configs A and B (SPEC §6): one fixed model, with free-tier spacing only.
	const pinModel = process.env.ROUTER_PIN || undefined;
	if (pinModel && !pricing.models[pinModel]) throw new Error(`ROUTER_PIN ${pinModel} is not in pricing.json`);

	let router: Router | undefined;
	let receiptPath: string | undefined;
	let latestCtx: ExtensionContext | undefined;

	// Jev is Pi's hosted classifier (see Pi's examples/extensions/jev-router.ts).
	const classify: Classify = async (context, signal) => {
		const registry = latestCtx?.modelRegistry;
		const jev = registry?.findOfType("classifier", "typesafe", "jev-latest");
		if (!registry || !jev) throw new Error("Jev classifier unavailable (no TypeSafe credentials)");
		return (await registry.classify(jev, context as never, { signal })) as never;
	};

	function start(ctx: ExtensionContext): Router {
		latestCtx = ctx;
		const session = ctx.sessionManager.getSessionId();
		const dir = ctx.sessionManager.getSessionDir() ?? join(ctx.cwd, ".pi-router");
		const trace = new TraceWriter(fileSink(join(dir, TRACE_FILE.replace(".jsonl", `-${session}.jsonl`))));
		receiptPath = join(dir, `receipt-${session}.json`);
		trace.loaded({
			type: "plugin_loaded",
			ts: new Date().toISOString(),
			session,
			task_id: process.env.ROUTER_TASK_ID ?? null,
			plugin_version: PLUGIN_VERSION,
			policy_version: policy.version,
			pricing_version: pricing.version,
			engine: pinModel ? `pinned:${pinModel}` : routingOff ? "off" : engineId,
			pi_version: PI_VERSION,
		});
		return new Router({
			policy,
			pricing,
			engine: createEngine(engineId, { models: policy.allowed_models, classify }),
			trace,
			session,
			taskId: process.env.ROUTER_TASK_ID ?? null,
			routingOff,
			pinModel,
		});
	}

	pi.on("session_start", async (_event, ctx) => {
		router?.finish();
		router = start(ctx);
	});

	pi.registerVirtualModel({
		provider: VIRTUAL_PROVIDER,
		id: VIRTUAL_ID,
		name: "Routed Harness (auto)",
		thinkingLevels: ["off", "minimal", "low", "medium", "high"],
		// Pinned: the pinned model's own window, so Pi compacts exactly as it would on that model alone.
		contextWindow: pinModel
			? pricing.models[pinModel].context_window
			: Math.min(...Object.values(pricing.models).map((m) => m.context_window)),
		async route(request, ctx) {
			latestCtx = ctx;
			router ??= start(ctx);
			const previous = request.previous
				? { model: modelKey(request.previous.model), effort: (request.previous.thinkingLevel ?? "default") as Effort }
				: undefined;
			const decision = await router.route({
				reason: request.reason,
				previous,
				retryError: request.failed?.message.errorMessage,
				messages: request.messages,
				signal: request.signal,
			});
			const [provider, ...rest] = decision.model.split("/");
			const model = ctx.modelRegistry.find(provider, rest.join("/"));
			if (!model) throw new Error(`Routed model ${decision.model} is not in Pi's catalog`);
			const thinkingLevel = decision.effort === "default" ? request.thinkingLevel : decision.effort;
			return { model, thinkingLevel };
		},
	});

	pi.on("tool_result", async (event) => {
		router?.onTool({ toolName: event.toolName, args: event.input, isError: event.isError, text: textOf(event.content) });
	});

	pi.on("message_end", async (event) => {
		const m = event.message as { role: string; provider?: string; model?: string; usage?: unknown; stopReason?: string };
		if (m.role !== "assistant" || !m.provider || !m.model) return;
		router?.onAssistant({
			model: `${m.provider}/${m.model}`,
			usage: m.usage,
			failed: m.stopReason === "error" || m.stopReason === "aborted",
		});
	});

	pi.on("session_compact", async () => {
		router?.onCompaction();
	});

	// Live end-of-task receipt (R7): written next to the trace and shown to the engineer.
	pi.on("agent_settled", async (_event, ctx) => {
		if (!router) return;
		router.finish();
		const receipt = buildReceipt(router.decisions, pricing, policy);
		if (receiptPath) writeFileSync(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`);
		try {
			ctx.ui.notify(formatReceipt(receipt), "info");
		} catch {
			// no UI in --print mode; the file is the receipt
		}
	});

	// `/route`: explain recent decisions; pin to one model, switch routing off or on; show the receipt.
	pi.registerCommand("route", {
		description: "Explain routing: /route [n] | /route receipt | /route pin [provider/model] | /route off | /route on",
		handler: async (args, ctx) => {
			const [cmd = "", arg] = args.trim().split(/\s+/);
			if (!router) return ctx.ui.notify("No routing decisions yet in this session.", "info");
			if (cmd === "receipt") return ctx.ui.notify(formatReceipt(buildReceipt(router.decisions, pricing, policy)), "info");
			if (cmd === "pin") {
				const model = arg || policy.off_model;
				if (!pricing.models[model]) return ctx.ui.notify(`Unknown model ${model}; choose one of: ${Object.keys(pricing.models).join(", ")}`, "error");
				router.setPin(model);
				return ctx.ui.notify(`Pinned: every call now goes to ${model}. /route on resumes routing.`, "info");
			}
			if (cmd === "off") {
				router.setPin(undefined);
				router.setRoutingOff(true);
				return ctx.ui.notify(`Routing off: every call now goes to ${policy.off_model}. /route on resumes routing.`, "info");
			}
			if (cmd === "on") {
				router.setPin(undefined);
				router.setRoutingOff(false);
				return ctx.ui.notify(`Routing on (${engineId} engine).`, "info");
			}
			const n = Number.parseInt(cmd, 10) || 3;
			const recent = router.decisions.slice(-n);
			const body = recent.length ? recent.map((d) => explainDecision(d, pricing)).join("\n") : "No calls routed yet.";
			ctx.ui.notify(`Mode: ${router.mode}.\n${body}`, "info");
		},
	});

	pi.on("session_shutdown", async () => {
		router?.finish();
	});
}
