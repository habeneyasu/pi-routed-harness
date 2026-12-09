# Predictions

For each interim incident: the probability (0–1) that **our own plugin causes it** during this week's tuning and held-out runs. Each reason comes from the plugin as it stands: `SPEC.md` v1.4 and the code merged by 2026-12-09 (policy, signals, rules and Jev engines; not yet wired into Pi).

**Frozen at the interim deadline, Wednesday 2026-12-09 20:00 UTC.** Scored on Saturday against `FAILURES.md` with a Brier score.

| Incident | P | Reasons |
|---|---|---|
| **I1:** cached tokens read as zero, so calls are priced at full input | **0.35** | `cost.ts` expects provider usage as `{input, cached, output}`, with cached tokens counted inside `input`. The code that maps Pi's usage onto that shape is slice 5, which is not written yet. We have not yet checked whether Pi's reported input includes or excludes cache reads, and the two providers name the field differently (`cached_tokens`, `cachedContentTokenCount`). A wrong mapping makes receipts show zero cache hits or double-counted savings, and makes `estimate_error` wrong. It does not change routing, because "warm" comes from the cache lifetime, not from reported usage. Lowered because every trace line logs the raw usage next to the estimate, so the first tuning run should show it. |
| **I3:** the engine we think we run is not the one answering | **0.25** | `createEngine` fails loudly for an unknown engine id or for Jev without a decision model. But at run time Jev falls back to `rules` on any error or on its 8 s timeout, and only the trace's `status: fallback` shows it. If the OpenRouter key or network does not reach the Harbor container, a "Best with Jev" run silently becomes a rules run. `results.py` does not yet check the fallback share, and we have not run Jev live. |
| **I2:** a floor silently stops applying | **0.05** | `validatePolicy` throws if a floor lacks `name`, `paths` or a valid `min_tier`, so a renamed key stops the plugin instead of dropping the floor. Only we edit `policy.yaml` this week. What remains is a path-matching bug in `activeFloor` (for example, absolute container paths against `payments/**`). That would rarely show, because SWE-rebench repositories seldom contain our floor paths. |

**What would move these:**
- **I1** falls to ~0.10 once slice 5 has a test that feeds recorded OpenAI and Gemini usage objects through the mapping.
- **I3** falls to ~0.10 if `results.py` rejects a Jev run whose fallback share is above, say, 20%.
- **I2** rises if we add floors for paths that do appear in SWE-rebench repositories.
