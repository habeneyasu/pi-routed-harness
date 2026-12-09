# Predictions

For each interim incident: the probability (0–1) that **our own plugin causes it** during this week's tuning and held-out runs, with reasons drawn from the plugin as specified in `SPEC.md` v1.1 (2026-12-08).

**Frozen at the interim deadline, Wednesday 2026-12-09 20:00 UTC.** Scored on Saturday against `FAILURES.md` with a Brier score.

| Incident | P | Reasons |
|---|---|---|
| **I2:** benign exit codes trigger step-ups | **0.45** | Our S1 rule, as specified (R6), counts **any** non-zero `bash` exit. We observed that `grep` and `rg` exit 1 on "no match" in the Pi image, and coding agents search constantly. S3 counts ordinary step-by-step edits, so two signal types are easy to collect. We expect to exclude search tools before tuning, but other routine commands also exit non-zero without anything being wrong: `diff` and `git diff --exit-code` (1 when files differ), `test -f` (1 when a file is absent), and pytest (5 when no tests are collected). Thresholds are still untuned. |
| **I1:** cache lifetime wrong, so estimates mispriced | **0.25** | The OpenAI TTL in `pricing.json` is a guess until the observation run (SPEC Q4). We don't know whether our org gets `in_memory` or `24h`. But Harbor runs make calls seconds apart, with no human idle gaps, so a wrong TTL rarely matters. The risk comes mainly from evictions when several tasks run at once (OpenAI notes misses above ~15 requests per minute per prefix). |
| **I7:** sessions routed by something else | **0.10** | We renamed the virtual model to `routed-harness/auto` after observing the fuzzy match, and `results.py` will reject Best runs without `plugin_loaded` or with out-of-pool models (R9). What's left is a registration or load-order bug in our plugin, or a Harbor quirk passing the model name differently (SPEC Q1), with the OpenRouter key present in the container for Jev. |
| **I3:** a floor-forced switch causes compaction | **0.05** | It needs (a) a session longer than ~256K tokens on Gemini and (b) a floor firing late. SWE-rebench repositories rarely contain our floor paths (`payments/`, `auth/`), and `no_switch.window` blocks every non-floor switch into a too-small window. Long sessions are uncommon at our expected call counts. |

**What would move these:**
- **I2** drops to ~0.15 if S1 counts only test and build commands, rather than excluding tools one by one.
- **I1** rises if the observation run shows `in_memory` retention and we run tasks concurrently.
