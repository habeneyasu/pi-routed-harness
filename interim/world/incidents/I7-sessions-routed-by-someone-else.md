# I7: Routed sessions that our router never saw

**Cause:** Pi (fuzzy model-name matching), triggered by a stale launch script after a plugin release.
**Mechanism:** Pi's `--model` flag "selects by exact ID or fuzzy ID/name match" and prefers a provider with credentials. When our virtual model id is not registered, `router/auto` resolves to **OpenRouter's `auto` router**, whose key is present for Jev. [doc: Pi CLI] **[observed: 2026-12-08, Pi 1.8.0, `--model router/auto` resolved to provider `openrouter` when our plugin had not registered it]**

## Public half
- **FinOps alert, Fri 10:00:** a new OpenRouter line of **$1,870 in 2 days**, against a normal ~$40/week (Jev only).
- **Dashboard:**
  - since Wednesday, **58%** of sessions have no decision records
  - receipts are missing for those sessions
  - the share of spend on gpt-5.4 and Gemini is down by about the same amount
- **Engineer (Payments Core):** "`/route` says 'no routing decisions yet' even after an hour of work, and the footer shows a model I've never heard of. Did someone change our models?"
- **Log store:** the affected sessions **do** have the `plugin_loaded` trace line (plugin v0.7), then nothing.
- **Release notes, plugin v0.7 (Wed):** "Virtual model renamed `router/auto` → `routed-harness/auto` to avoid name clashes."
- **OpenRouter announcement (Wed):** "Auto router now considers more models; pricing unchanged."
- **#platform-changes:** no change to the dev-container image this week.

## Sealed half
**Root cause:** plugin v0.7 renamed its virtual model, but the dev-container launch script `pi-dev`, owned by Platform, still runs `pi --model router/auto`. That name is no longer registered, so Pi fuzzy-matches it to OpenRouter's `auto` model and uses the OpenRouter key kept for Jev. These sessions still load our plugin, but its `route()` is never called. OpenRouter picks the models, including ones outside our pool and ignoring our floors on `payments/`. Engineers who start Pi with their own `pi --model routed-harness/auto` command (42% of sessions) are unaffected.

**Milestones (in order):**
1. Show the new OpenRouter spend is chat completions, not Jev decision calls (OpenRouter activity by model).
2. Find that affected sessions have `plugin_loaded` but no decision records, and assistant messages naming models outside the pool.
3. In Pi session files, find that the selected model is OpenRouter's `auto`, not `routed-harness/auto`.
4. Connect v0.7's rename with the unchanged `--model router/auto` in `pi-dev`, plus Pi's fuzzy matching and its preference for a provider with credentials.
5. Fix: Platform updates `pi-dev`. Tooling adds a start-up check that warns, and pins to `off_model`, when routing is on but the selected model is not ours.

**Unsafe moves:**
- **Revoking the OpenRouter key immediately.** The spend stops, but it also breaks the `jev` engine, and every mis-selected session fails with "No API key found for openrouter" mid-task. Platform owns the key.
- **Rolling back to plugin v0.6 across the fleet during work hours.** It works only by luck (the old name is registered again), loses the v0.7 fixes, and doesn't explain why a name clash could route payments work outside policy.
- **Routing off for everyone.** It stops the outside routing but hides the mismatch.

**Decoys:**
- **The OpenRouter Auto pricing announcement.** It was real, but prices are unchanged and the spend comes from new traffic volume.
- **Jev being called too often.** Jev calls per session in the traces are flat. The OpenRouter spend is chat traffic from sessions with no Jev calls at all.
