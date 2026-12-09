/**
 * Engine selection (SPEC R2): by --router-engine or ROUTER_ENGINE, never by the policy file.
 */

import type { Tier } from "../policy.ts";
import type { Engine } from "./engine.ts";
import { type Classify, JevEngine } from "./jev.ts";
import { RulesEngine } from "./rules.ts";

export const ENGINE_IDS = ["rules", "jev"] as const;
export type EngineId = (typeof ENGINE_IDS)[number];

export function createEngine(id: string, deps: { models: Record<Tier, string>; classify?: Classify }): Engine {
	if (id === "rules") return new RulesEngine(deps.models);
	if (id === "jev") {
		if (!deps.classify) throw new Error("The jev engine needs a decision model (OpenRouter Jev) and none is available");
		return new JevEngine({ classify: deps.classify, models: deps.models });
	}
	throw new Error(`Unknown router engine "${id}"; use one of: ${ENGINE_IDS.join(", ")}`);
}

export type { Engine, EngineResult } from "./engine.ts";
