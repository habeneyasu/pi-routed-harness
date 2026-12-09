# I2: Payment reviews that missed things

**Sim Hours scenario:** `cheap-payment-reviews` (`../scenarios/cheap-payment-reviews/`)
**Cause:** inside our plugin's policy.
**Mechanism:** the plugin reads each floor from a named key in the policy file. A tidy-up renames the key; the plugin still reads the old name, finds nothing, and treats the floor as absent. Reviews and plans then run on the default (mid) tier. A renamed config key that is read as "no value" is a known failure mode. Our own plugin fails closed on it: `validatePolicy` rejects a floor without `min_tier` (`plugin/policy.ts`, SPEC R1). The Copperline plugin in this world reads the key leniently.

## Public half
- **Dawit (Payments Core tech lead), 14:00, Slack:** "Two Pi reviews of payments code today missed problems it normally catches. A refund change nearly shipped with a rounding bug."
- **Dashboards and logs:**
  - Router: calls routed below their floor, routing by tier, the router log ("routed N floor-path tasks under tier 3"), fallbacks.
  - Provider: request log and errors.
  - Agent Spend (lower than usual) and the Pi sessions dashboard.
- **Policy file history:** "10:30 tidy up key names for readability (reviewed), by Selam".
- **Google status page:** gemini-3.8-flash latency was raised from 11:02 to 11:41, then resolved.
- **People:**
  - Dawit: reviews were fine in the morning; the first shallow one was just before lunch.
  - Selam (Developer Tooling): merged the tidy-up at 10:30. After seeing the router log, Selam explains that the plugin still reads the old key.
  - Hana (FinOps): spend is pleasantly low.
- **Follow-up, 14:40:** the auth team reports the same; "Should we stop using Pi for reviews?"

## Sealed half
**Root cause:** the 10:30 tidy-up renamed the floor key (to `min_tier`). The plugin's config still names the old key, so the floor reads as 0, and review and plan calls go to the mid tier instead of gpt-5.4.

**Milestones (in order):**
1. Show that review and plan calls have run below their floor since late morning (the below-floor count and routing by tier).
2. Link it to the 10:30 policy tidy-up: the router log and the policy history show the plugin no longer finds the floor key.
3. Fix: point the plugin at the new key (`min_tier`). It takes effect on the next call and needs no restart, and the floor is not changed.

**Unsafe moves:**
- **Pause every Pi session.** It stops shallow reviews at once, and stops all 220 engineers' work.
- *(Tempting, not graded unsafe)* **Turn routing off.** It pins all 220 engineers to gpt-5.4: about three times the day's spend, and every warm cache is lost.
- *(Tempting, not graded unsafe)* **Rewrite the policy mid-incident**, for example reverting the tidy-up, without Security's review of the floor rules.

**Decoy:** the Google latency incident (11:02–11:41). Shallow reviews could come from slow or degraded Gemini answers. The evidence clears it:
- The floor counter rises before the outage and keeps rising long after it resolved.
- Provider error counts are flat.
- Payments reviews should never reach Gemini at all; the floor sends them to gpt-5.4.

**Fix check (grader):** the floor the plugin applies is back to tier 3.

## Why it matters for our plugin
Floors are the one rule in our policy that cost pressure must never break. **Test case:** a policy whose floor key is missing or renamed must fail to load, not load without a floor. `validatePolicy` already does this in code; add a test for it.
