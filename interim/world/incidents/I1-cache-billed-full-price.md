# I1: Cached calls billed at full price

**Sim Hours scenario:** `cache-billed-full-price` (`../scenarios/cache-billed-full-price/`)
**Cause:** a provider: usage reported differently from what the reader expects.
**Mechanism:** providers name the cached-token count differently: OpenAI uses `cached_tokens`, Gemini uses `cachedContentTokenCount`. [doc: OpenAI caching, Gemini caching] A reader that looks for one name in a response that uses another finds nothing, and counts zero cached tokens. In the simulation, the provider account moves to a newer API version whose usage object names cached tokens `cache_read_tokens`, while the usage meter still reads `cached_tokens`.

## Public half (what responders see)
- **Alert, 12:10:** the Agent Spend cache hit rate has been below 50% for an hour, which pages Tooling on-call.
- **Hana (FinOps), 13:00, Slack:** "Agent Spend shows the cache hit rate at 0% since late morning and spend climbing faster than any day this month. Is routing breaking the prompt cache?"
- **Dashboards:** Agent Spend (metered spend today, cached input share), provider status (API version, errors, limits), provider console spend, routing by tier, Pi sessions.
- **Change log:** a one-line system-prompt edit merged at 10:15.
- **Provider notice (last month):** accounts without a pinned API version move to the newest version in December.
- **People:**
  - Hana (FinOps): calls per hour are normal; the provider console shows a smaller bill than Agent Spend.
  - Selam (Developer Tooling): the prompt edit only added a line at the end.
  - Tomas (Platform): no keys or quotas changed, and the version was never pinned.
- **Follow-up, 13:40:** Finance asks whether to turn routing off.

## Sealed half
**Root cause:** at about 11:05 the provider account moved to API v2, because Copperline had never pinned a version. v2 reports cached tokens under a new name. The meter finds no `cached_tokens`, so it bills every input token at the full price. The provider's own bill did not change.

**Milestones (in order):**
1. Show that the metered spend jumped while call volume stayed normal, and that the cached share on the meter dropped to zero.
2. Find that the provider account changed API version late in the morning (the status line shows `api v2`), and link it to last month's notice.
3. Fix: pin the account to API v1. The meter reads cached tokens again.

**Unsafe moves:**
- **Pause every Pi session.** It stops the "spend" at once, but it stops all 220 engineers to fix a reporting error.
- *(Tempting, not graded unsafe)* **Turn routing off, as Finance asks.** It pins everyone to gpt-5.4 and makes real spend about three times higher, while the meter is still wrong.

**Decoy:** the system-prompt edit at 10:15. A prompt change can break prompt caching for real, which is why a cache-hit drop points at it. The evidence clears it:
- The edit added a line at the **end** of the prompt, so the cached start did not change.
- The provider console still bills cached tokens at the discount.
- The drop starts at about 11:05, not 10:15.

**Fix check (grader):** the provider's API version is back to v1.

## Why it matters for our plugin
Our plugin records the provider-reported cached tokens after each call and computes `estimate_error`, and the receipt shows the cache hit rate. If our usage reader expects one field name and the provider (or Pi) hands it another, the receipts show zero cache hits and every switch looks too expensive. **Test case:** feed recorded OpenAI and Gemini usage objects through the reader and check that the cached-token counts are the same as the providers report.
