# Sources

For each mechanism the incidents rest on: where it is documented, or where we observed it. Full references are at the end.

| Mechanism | Used in | Documented (alias) | Observed by us |
|---|---|---|---|
| OpenAI cache: automatic, reads at 0.1× input, no write charge (≤ GPT-5.5), `in_memory` ~5–10 min idle up to 1 h, `24h` retention, ZDR orgs default to `in_memory`, `cached_tokens` rounded to 128 | World, I1 | OpenAI caching | — (planned: idle-gap observation run) |
| Gemini implicit cache: automatic, ~90% off, no write or storage charge, best-effort up to 24 h, min 4,096 tokens (Gemini 3/4) | World, I1 | Gemini caching | — |
| Model prices and context windows (gpt-5.4 272K; Gemini 1M) | World | Pi catalog, Gemini pricing | — |
| Changing reasoning effort / thinking level can invalidate the cache | World | OpenAI caching, Gemini caching | — |
| Anthropic cache: 1.25× write premium, 0.05× read (contrast only; not in our pool) | World | Prompt caching prices A | — |
| `grep` and `rg` exit 1 when nothing matches | Policy (S1 exclusions) | GNU grep, ripgrep | **Yes**: 2026-12-08 in the Pi 1.8.0 image, GNU grep 3.8 and ripgrep 13.0.0 both exit 1 on no match |
| Pi routes every request through a virtual model's `route()`; compacts first if the routed model's window is too small; assistant messages name the physical model | World | Pi virtual models | — |
| Pi compaction: triggers at window − 16,384; keeps ~20K recent tokens; LLM summary; new prefix | World | Pi compaction | — |
| Pi drops the previous model's thinking blocks after a switch | World | Brief; Pi virtual models | — |
| Pi `--model` fuzzy match, preferring a provider with credentials | World | Pi CLI | **Yes**: 2026-12-08, Pi 1.8.0, `--model router/auto` resolved to provider `openrouter` while our plugin did not register that id (no API call made) |
| Missing or broken `--extension` stops Pi with exit 1 in a run (exit 0 for `--list-models`) | World | — | **Yes**: 2026-12-08, Pi 1.8.0 |
| OpenRouter lists `auto` / `openrouter/auto` models and Jev decision models | World | Pi models | Yes: `pi --list-models`, 2026-12-08 |
| Providers name the cached-token count differently (OpenAI `cached_tokens`, Gemini `cachedContentTokenCount`); a reader expecting another name counts zero | I1 | OpenAI caching, Gemini caching | — |
| In the simulation: an account without a pinned API version moves to the newest version, whose usage object renames the cached-token field; pinning the version restores it | I1 | Sim Hours llm-provider, Sim Hours usage-meter | — |
| A floor read from a renamed policy key counts as no floor, so floor paths run on the default tier | I2 | Sim Hours model-router | **Yes (the opposite):** our `validatePolicy` rejects a floor without `min_tier` (`plugin/policy.ts`, read 2026-12-09; no test for it yet) |
| Flag clients evaluate flags from a local copy refreshed by polling or streaming; if the refresh stops, the served value and the setting drift apart; the kill switch sets both to 0 | I3 | Feature-flag SDKs, Sim Hours feature-flag service | — |
| Jev falls back to the rules engine when its decision call fails or times out (8 s) | I3 (decoy) | SPEC R2 | **Yes:** `plugin/engines/jev.ts`, `tests/engines.test.ts` (2026-12-09) |

## References
All opened on 2026-12-08 unless noted.

- **Prompt caching prices A:** Anthropic, *Prompt caching*, Claude developer documentation. Cited for contrast via the brief's figures (opened by the program on 2026-12-05); not opened by us.
- **OpenAI caching** (the brief's *Prompt caching prices B*): OpenAI, *Prompt caching*, API documentation, https://developers.openai.com/api/docs/guides/prompt-caching (redirected from platform.openai.com).
- **Gemini caching:** Google, *Context caching*, Gemini API documentation, https://aistudio.google.com/docs/caching (moved from ai.google.dev).
- **Gemini pricing:** Google, *Gemini API pricing*, https://aistudio.google.com/docs/pricing.
- **Pi virtual models:** Pi 1.8.0, `docs/virtual-models.md` (npm `@earendil-works/pi-coding-agent@1.8.0`; source https://github.com/earendil-works/pi).
- **Pi compaction:** Pi 1.8.0, `docs/compaction.md`.
- **Pi CLI:** Pi 1.8.0, `docs/cli.md` (`--model`: "Selects by exact ID or fuzzy ID/name match…").
- **Pi models:** Pi 1.8.0, `docs/models.md` (decision models, including Jev via OpenRouter).
- **Pi catalog:** model prices and context windows in the Pi 1.8.0 package bundle.
- **GNU grep:** GNU grep manual, *Exit Status*: 0 if a line is selected, 1 if no lines were selected, 2 on error.
- **ripgrep:** ripgrep documentation, exit status: 0 on match, 1 on no match, 2 on error.
- **Sim Hours llm-provider, usage-meter, model-router, feature-flag service:** Sim Hours components `software/llm-provider`, `software/usage-meter`, `software/model-router` and `software/feature-flag-service` (version 1.0.0): their cards, docs and fault hooks, read through the Sim Hours authoring server on 2026-12-09.
- **Feature-flag SDKs:** Unleash, *SDK overview* (server SDKs fetch toggles and evaluate them locally, refreshing on an interval), https://docs.getunleash.io/reference/sdks; LaunchDarkly, *Server-side SDKs* (flags evaluated from a local cache kept up to date by streaming or polling), https://docs.launchdarkly.com/sdk/concepts/client-side-server-side. Cited from our general knowledge of these SDKs; not opened this week.
- **SPEC R2:** this repository's `SPEC.md` v1.4, requirement R2 (engines).
- **Brief:** TRP2 Week 1, *The Routed Harness* and *Interim* (program documents).
