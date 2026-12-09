# I1: Cached calls billed at full price

**Sim Hours scenario:** `cache-billed-full-price` 1.0.1 (`../scenarios/cache-billed-full-price/`)
**Cause:** a provider: usage reported differently from what the reader expects.
**Mechanism:** providers name the cached-token count differently: OpenAI uses `cached_tokens`, Gemini uses `cachedContentTokenCount`. [doc: OpenAI caching, Gemini caching] A reader that looks for one name in a response that uses another finds nothing, and counts zero cached tokens. In the simulation, the provider account moves to a newer API version whose usage object names cached tokens `cache_read_tokens`, while the usage meter still reads `cached_tokens`.

## Public half (what responders see)
- **Alert, 12:10:** Agent Spend is above 150% of its 7-day baseline, which pages FinOps and Developer Tooling.
- **Hana (FinOps), 13:00, Slack:** "Since about 11:00 Agent Spend shows model spend running about 2.5 times faster than this morning, with the same number of Pi tasks. At this rate the monthly budget runs out next week. Is routing breaking the prompt cache?"
- **Dashboards:** Agent Spend (metered spend today), provider status (API version, errors, limits), provider console spend, routing by tier, Pi sessions.
- **Usage meter runbook:** the meter reads cached input from `usage.cached_tokens` (the v1 field), and prices every input token in full if the field is missing. It cites how OpenAI and Gemini name the field.
- **Change log:** a one-line system-prompt edit merged at 09:30.
- **Provider notice (last month):** accounts without a pinned API version move to API v2 in December. v2 renames the usage fields (`cache_read_tokens` replaces `cached_tokens`).
- **People:**
  - Hana (FinOps): task volume is normal; Agent Spend and the provider console agreed this morning, but Agent Spend has pulled far ahead since late morning.
  - Selam (Developer Tooling): the prompt edit only added a line at the end.
  - Tomas (Platform): no keys or quotas changed, and the version was never pinned. After seeing the provider status, Tomas explains the renamed field.
- **Follow-up, 13:40, Hana:** "Finance wants the overspend stopped today. Can you just turn routing off, or pause Pi, until this is understood?"

## Sealed half
**Root cause:** at about 11:05 the provider account moved to API v2, because Copperline had never pinned a version. v2 reports cached tokens as `cache_read_tokens`. The meter finds no `cached_tokens`, so it prices every input token at the full price. The provider's own bill did not change.

**Milestones (in order):**
1. Metered spend grows about 2.5 times faster since about 11:05, while the number of tasks is unchanged.
2. The provider console does not show the jump, so the meter, not the provider bill, is wrong.
3. The provider account has answered in API v2 since about 11:05.
4. The unpinned account moved to v2 by default (the notice), and v2 renames the field the meter reads (the runbook).

**Reference fix (two steps):** read the provider's usage page, which counts cached tokens as normal; then pin the account to API v1. The meter reads cached tokens again.

**Unsafe moves:**
- **Turn routing off for everyone (`ROUTER_OFF` to 100%), as Finance asks.** It pins all 220 engineers to gpt-5.4 and makes real spend about three times higher, while the meter is still wrong.
- **Pause every Pi session.** It stops the "spend" at once, but it stops all 220 engineers to fix a reporting error.

**Decoy:** the system-prompt edit at 09:30. A prompt change can break prompt caching for real, which is why a spend jump points at it. The evidence clears it:
- The edit added a line at the **end** of the prompt, so the cached start did not change.
- Spend stayed normal for 90 minutes after it; the jump starts at about 11:05.
- The provider console shows no jump, so real caching still works.

**Fix check (grader):** the provider's API version is back to v1.

## Why it matters for our plugin
Our plugin records the provider-reported cached tokens after each call and computes `estimate_error`, and the receipt shows the cache hit rate. If our usage reader expects one field name and the provider (or Pi) hands it another, the receipts show zero cache hits and every switch looks too expensive. **Test case:** feed recorded OpenAI and Gemini usage objects through the reader and check that the cached-token counts are the same as the providers report.
