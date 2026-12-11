# Design

Pi calls the plugin before every LLM request. The plugin registers one virtual model, `routed-harness/auto`. Its `route()` returns the physical model and reasoning effort for that request. **Advice and authority are separate:** an engine suggests a model, and the policy (`plugin/policy.yaml`, explained in [POLICY.md](POLICY.md)) decides. Every decision is written to a JSONL trace with the rule that made it.

```
Pi request → features → engine (rules | jev) → advice {model, effort, confidence}
           → policy: floors, ceiling, latency, step-up/down, no-switch rules → candidate
           → switch-cost check (pricing.json) → decision → free-tier spacing → Pi sends
observers: tool results → warning signals · message_end → usage, cache state · compaction → cache reset
```

## 1. Engines and their shared interface

```ts
interface Engine { id: string; suggest(f: Features, signal?: AbortSignal): Promise<EngineResult> }
```

Both engines see the same `Features`: request (reason, call index, prefix tokens, current model), cache (compactions, last reset), task (length, hard and easy keywords, sensitive paths named), session (paths touched, edits, warning-signal score, spend).

- **`rules`** (`engines/rules.ts`, no LLM, runs on every call). It adds up a score:
  - +1 for a task description over 1,500 characters, +2 over 4,000
  - +1 per hard word, up to +2 ("race", "async", "migrate"…)
  - −1 for easy words
  - +1 for more than 5 files touched
  - +1 for a warning-signal score of 2 or more
  - +1 after a compaction

  A score of 0 or less advises `cheap`, 1–2 `mid`, 3 or more `strong`. Confidence is 0.6–0.9, by distance from the nearest boundary.
- **`jev`** (`engines/jev.ts`, adapted from Pi's `jev-router` example). Pi's hosted classifier answers one multiple-choice question about a bounded feature summary. It runs only at turning points: the first call, after a compaction, and when the set of warning signals changes. It is capped at 6 calls per task with an 8 s timeout. Between turning points its answer is reused. On any error it falls back to `rules`, and the trace says `status: fallback`.

Engines are swapped with `ROUTER_ENGINE` (`--ak engine=`); `policy.yaml` is not touched. **Best uses `rules`.** Jev was not run live (FAILURES G2).

## 2. Levels of routing and the context each receives

| Level | When | Context | Status |
|---|---|---|---|
| L1, per call | every `route()` | Pi's full conversation, unchanged | built, used in all runs |
| L2, sub-task | a `delegate` tool call | only a written spec (goal, files, known facts, failed commands, constraints, done-criteria) | **not built** (G3) |

## 3. The switch-cost model

Before any model change, `cost.ts` prices the next call both ways for the current prefix `P` (prices per token from `pricing.json`):

- `stay = P × (warm(cur) ? cached_read(cur) : input(cur))`
- `switch = P × (warm(new) ? cached_read(new) : input(new))`
- `saving per later call = P × (read(cur) − read(new)) + expected_output × (output(cur) − output(new))`
- `payback = (switch − stay) / saving`, in calls. It is infinite if nothing is saved.

`warm(m)` holds when the last call to *m* is within the provider's cache lifetime, with no compaction or effort change since, and `P` at or above the provider's minimum cacheable size. **Rule:** switch down only if `payback ≤ remaining calls` (`expected_calls_per_task − calls so far`) and the engine's confidence is at least 0.6. Steps **up** are not priced against savings. They cost more by design and are justified by task success, limited by a cooldown and the $3 ceiling.

Worked example, 60K-token prefix, warm on `strong` (Nemotron): staying costs $0.006, and switching to cold `cheap` also costs $0.006. Every later call then saves $0.0054, so the switch pays back after one call. The reverse step up from warm `cheap` costs $0.03 against $0.0006 for staying. **Up is the expensive direction**, so the router moves down for money and up only for a reason. After each call the trace stores the provider-reported usage next to the estimate (`usage_reported`, `usage_warnings`).

**Free-tier spacing** (`ratelimit.ts`, not a routing rule) runs after the decision. It holds a request until the chosen model is under 14 requests and 230K input tokens in the last 60 s (OpenRouter: 18 requests). Google's free limits are 15 and 250K, and Pi stops on HTTP 429. Waits are traced as `wait_ms`. Wall-clock time per task includes them; per-call latency does not.

## 4. What each switch loses

Every switch record lists `lost`:
- **`thinking`:** Pi drops the previous model's reasoning blocks after a model change.
- **`cache`:** the new provider has no warm prefix. A Nemotron↔Gemini switch also changes the tokenizer; the same prompt counted 37.3K vs 33.9K tokens in our two-provider check.
- **Effort-only changes** are recorded as losing `cache` and mark that model's cache invalid. Both providers document that changing reasoning effort can change the prefix.

**Context integrity:** the plugin registers no handler that returns a changed context or payload (`context`, `context_with_system`, `before_provider_request`). It only observes `tool_result`, `message_end`, `session_compact` and `agent_settled`. Waiting changes nothing in the request.

## 5. How compaction is handled

Pi compacts when the context passes `contextWindow − 16,384` tokens: an LLM call summarises older messages and keeps the newest ~20K tokens. The summary call arrives at the router as reason `direct` and goes to `direct_tier` (`mid`), or to the cheapest model whose window holds it (`direct.window_fit`). On `session_compact` every model is marked cold, and the next record carries `cache_reset: compaction`. The prefix is new anyway, so this is the cheapest moment to switch. The virtual model reports the smallest window in the pool (262K) when routing, and the pinned model's own window for configs A and B. Pi therefore compacts exactly as it would on that model alone.

## 6. Does a model change take effect at the next LLM call?

**Yes, by construction and in the logs.** Pi calls `route()` before *each* request and sends that request to the model it returns, so there is no session-level model to update. Tested two ways:
1. **Unit:** `tests/router.test.ts` checks that touching a sensitive path raises the model *on the next call*, and that failing tests step up with the losses recorded. `tests/policy.test.ts` covers step-down, payback, cooldown and the ceiling (86 offline tests in all).
2. **Live:** in the tuning runs, all **135 of 135** assistant messages in Pi's log name the model the router chose for that call (trace vs `pi.txt`; check in FAILURES.md §1).

**Limit:** no live run contained a mid-task switch (F7), so the live check covers "the routed model answers" rather than "a switch lands on the next call". The `pi.setModel()` path named in the brief was not tested. The plugin does not use it.

## 7. Configurations

All three use the `RoutedPi` Harbor adapter, which uploads the plugin and starts Pi 1.8.0 with `--extension`. **A** and **B** are pinned (`--ak pin=<model>`, rule `no_switch.pinned`): one model, no engine, nothing switches, only the spacing. **Best** routes with `rules`. Pinning A and B through the same adapter is a documented deviation (SPEC §3.1): plain `pi` stops at the first 429, which would make the baselines measure the free tier, not the model.
