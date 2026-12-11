# SPEC: pi-routed-harness

**Status:** v1.14, frozen 2026-12-08, amended 2026-12-11. Checked against both briefs. Model pool (§3) and cost-ceiling behaviour (R1) are fixed. Changes are logged in §12.
**Sources:** the TRP2 Week 1 brief ("The Routed Harness") and its interim brief. Provider and Pi docs are cited by alias in §11.

---

## 1. Goal

Build a Pi plugin that picks a **model and reasoning effort for every LLM call and every sub-task**. It must price each switch against the warm cache, let a readable policy have the final say, explain itself to the engineer, and be easy to switch off.

Then measure, on the shared held-out SWE-rebench tasks, what it saves and what it costs against two pinned baselines. Start from the assumption that **routing adds nothing**, and report honestly if it does not pay.

**In scope:** model routing inside Pi; two routing levels (per call, per sub-task); the evaluation harness around Harbor.
**Out of scope:** harness routing (choosing Pi vs. Claude Code, etc.); changing Pi's own context management; any UI beyond Pi commands and notifications.

---

## 2. Platform (pinned)

| Item | Version | Notes |
|---|---|---|
| Pi | `@earendil-works/pi-coding-agent` **1.8.0** | Runs only in Docker (`docker/Dockerfile.pi`, `docker/run-pi.sh`) |
| Harbor | **0.28.0** | Built-in `pi` agent for A and B; our `harbor_adapter.routed_pi:RoutedPi` for Best |
| Dataset | `swe-rebench/swe-rebench-leaderboard` | Held-out ids arrive Friday; tuning uses other ids |
| Keys (`.env`, git-ignored) | `GEMINI_API_KEY` (Google AI Studio free tier) for the Gemini models; `OPENROUTER_API_KEY` (no credits bought) for Nemotron 3 Ultra `:free` | No paid key is used; actual spend is $0 (§3.1) |
| Gateway | Pi calls Google directly for Gemini, and OpenRouter for Nemotron | |

**Routing hook:** Pi's **virtual model** API (Pi virtual models). The plugin registers `routed-harness/auto`. The id is deliberately distinctive: Pi's `--model` does fuzzy matching, and the earlier name `router/auto` resolves to OpenRouter's own `auto` router when our plugin has not registered it (F2). Pi calls `route()` **before every request**, with `reason` set to one of:
- `user`: the first request after a user message
- `continuation`: after tool results
- `retry`
- `direct`: outside the agent loop, for example a compaction summary

Each assistant message records the physical model that answered. No request rewriting is needed.

**Fact that shapes the design:** in a Harbor run, Pi receives **one** user message, so almost every request is a `continuation`. A router that adapts only on `user` requests would never adapt during an evaluation. Step-up, step-down and switch rules therefore apply to continuations, gated by the switch-cost check (R3) and the no-switch rules (R6).

---

## 3. Model pool (changed 2026-12-11: two providers, all free)

Follows the tutors' "Free API keys menu" (8 Dec 2026): two models from two different providers, at least 3× apart in price on both input and output, $0 spent. Prices are USD per 1M tokens from Pi 1.8.0's catalog (`pi-ai` `google.json`, `openrouter.json`), **checked 2026-12-11**. They are reference prices: the amount actually paid is $0, and every cost is reported at these prices, labelled as such.

| Tier | Model | Provider | Context window | Input | Cached read | Cache write | Output | Cache lifetime | Min. cacheable |
|---|---|---|---|---|---|---|---|---|---|
| `strong` (config A) | `openrouter/nvidia/nemotron-3-ultra-550b-a55b:free` | OpenRouter (NVIDIA) | 262K | 0.50 | 0.10 (0.2×) | none | 2.15 | unknown; 300 s assumed | 1,024 assumed |
| `mid` | `google/gemini-3.5-flash-lite` | Google | 1M | 0.30 | 0.03 (0.1×) | none | 2.50 | best-effort, up to 24 h | 4,096 |
| `cheap` (config B) | `google/gemini-2.5-flash-lite` | Google | 1M | 0.10 | 0.01 (0.1×) | none | 0.40 | best-effort, up to 24 h | 4,096 |

- **Price-gap rule (A ÷ B):** 0.50 ÷ 0.10 = **5.0×** on input and 2.15 ÷ 0.40 = **5.4×** on output. OpenRouter's model page showed 0.60 / 3.60 on 2026-12-11, which gives 6.0× and 9.0×. Both are above 3×. ✅ We use Pi's lower price because it gives the smaller, safer gap. The `:free` variant is priced at the paid model's rates for reference.
- **Two providers:** A runs on OpenRouter (model by NVIDIA), B on Google. A switch between `strong` and the other tiers crosses providers, so the cache and the reasoning are both lost (R5).
- **Why Nemotron 3 Ultra is `strong`:** in the tutors' tests it picked the right tool and gave the correct invoice total, and it finished a Pi smoke task, with a 38K-token opening request, at $0. Gemini 3.8 Flash (0.75 / 3.75) is only 1.5× / 1.7× above Nemotron, so it cannot pair with it. It stays priced in `pricing.json` but is not in the pool. Gemini 4 Hydrogen (1.50 / 7.50) is 3.0× / 3.5× above Nemotron at Pi's price but only 2.5× / 2.1× at OpenRouter's, which is too close to the rule.
- **Worked example (60K-token prefix, warm on `strong`):**
  - Staying costs 60,000 × $0.10/M = **$0.006**.
  - Switching to `cheap` costs 60,000 × $0.10/M = **$0.006**, cold.
  - Each later call on `cheap`, warm, costs $0.0006, against $0.006 on `strong`, so the switch pays back after **one** later call (ignoring output).
  - Stepping *up* from a warm `cheap` session costs 60,000 × $0.50/M = $0.03, against $0.0006 for staying: up is the expensive direction.
- **To verify (tutor checklist, needs the user's approval because it makes live calls):** for each model, one real Pi first request (about 33K tokens) succeeds, a tool call finishes, and usage is reported. Also record the dashboard limits, and the real cache lifetime and minimum prefix for Nemotron.

### 3.1 Deviations from the brief (documented, not hidden)

| Brief rule | What we do | Why | Effect on the results |
|---|---|---|---|
| Config A = "what the client actually runs" (one frontier model) | A = Nemotron 3 Ultra, the strongest model in **our** pool, not a frontier model | $0 rule: only free routes | Savings against A are savings against a mid-priced model, smaller than against a frontier model. `RESULTS.md` says so |
| Costs "at the prices you paid" | Reference prices, labelled; $0 actually paid | Free routes | Figures show what the same runs would cost on a paid key |
| (Implicit) unthrottled runs | Calls are spaced and retried to stay under free limits (§6.1) | Pi stops on HTTP 429 | Wall-clock time per task includes the waits; median latency per call does not |
| A and B are `pi` with one model | A and B run through `RoutedPi` pinned to one model (`--ak pin=`) | The plugin's spacing is the only way to stay under free limits inside Pi; plain `pi` stops at the first 429 | Same model and effort for the whole task, same limits as Best. The plugin also writes a trace for A and B (`no_switch.pinned` on every call) |
| (Implicit) enough calls for every held-out task | OpenRouter `:free` allows about 50 requests a day without bought credits (tutors' PDF; OpenRouter limits page) | $0 rule | Config A, and Best's `strong` calls, may cover fewer held-out tasks per day. Any task not run is listed in `RESULTS.md`, not dropped silently |

---

## 4. Architecture

```
            ┌──────────────────── plugin/ (Pi extension) ─────────────────────┐
Pi request ─▶ route(request) ─▶ features ─▶ Engine (rules | jev) ─▶ advice     │
            │                                      {model, effort, confidence}  │
            │                         Policy (policy.yaml) ◀────────┘          │
            │                         floors, ceiling, latency, step-up/down,   │
            │                         no-switch rules ─▶ candidate              │
            │                         Switch-cost check (pricing.json) ─▶ final │
            │   ◀──────────── {model, thinkingLevel, state} ────────────────────┤
            │ observers: tool results ▸ signals; compaction ▸ cache reset;      │
            │            assistant usage ▸ actual tokens, latency               │
            │ outputs: decision record · JSONL trace · /route · receipt         │
            └──────────────────────────────────────────────────────────────────┘
```

| File (under `plugin/`) | Job |
|---|---|
| `index.ts` | Registers the `routed-harness/auto` virtual model, the commands, the observers and the `delegate` tool. Translates Pi's types only |
| `router.ts` | Per-session router state: runs features → engine → policy → switch cost for each request, and turns Pi's events into signals, cache state, spend and traces (Pi-free, tested offline) |
| `features.ts` | Builds the feature snapshot (R2) |
| `engines/rules.ts`, `engines/jev.ts` | The two engines |
| `policy.ts` with `policy.yaml` | Loads and validates the policy and applies it to advice |
| `cost.ts` with `pricing.json` | Switch-cost estimator and price table |
| `signals.ts` | Run signals (R6) |
| `subtask.ts` | Sub-task delegation (R4) |
| `trace.ts` | JSONL records (R8) |
| `explain.ts` | `/route` output and the receipt (R7) |

---

## 5. Requirements

Each requirement has an id, the behaviour, and how it is checked. Every rule in `POLICY.md` must map to code, and every rule in the code to `POLICY.md`.

### R1. Policy is separate from the engine

**`policy.yaml`** is versioned (`version:`), readable by a non-engineer, and holds:

| Key | Meaning |
|---|---|
| `allowed_models` | tier → model id (§3) |
| `off_model` | The model used when routing is off: **`openrouter/nvidia/nemotron-3-ultra-550b-a55b:free`**, config A's model, at default effort |
| `cost_ceiling_usd_per_task` | Spend limit per task |
| `latency_target_s_per_call` | Target median seconds per LLM call |
| `floors` | path globs → minimum tier, for example `payments/**` and `auth/**` → `strong` |
| `step_up`, `step_down`, `no_switch` | Rule parameters (R6) |
| `direct_tier` | Tier for `direct` requests such as compaction summaries. Default `mid`; raised to `strong` when a floor is active, **but only if the summary input fits that model's window**. Otherwise the cheapest allowed model that fits is used (rule `direct.window_fit`) |
| `expected_calls_per_task` | Used by the payback rule (R3); set from tuning runs |

**Flow:** the engine returns advice. The policy returns the decision plus the **id of the rule that fired**, for example `floor.payments`, `step_up.signals`, `no_switch.payback` or `ceiling.reached`.

**Floor invariant:** the final tier is never below the active floor. Floors are triggered by:
- paths the session **touches** (read, edit or write tool arguments)
- sensitive paths **named in the task text**

Text can only *raise* a floor. Floors are applied **after** the engine's answer, in code.

**Cost ceiling:** the task is never stopped, because stopping means a failed task. When projected spend reaches the ceiling:
- steps up are refused, except where a floor requires one
- the tier steps down to the cheapest tier allowed above the floor, subject to R3
- a `ceiling.reached` record is written

**Latency target:** when the median latency of the last 5 calls on the current model is above `latency_target_s_per_call`, and no floor or step-up applies, the policy lowers the **effort** one level at the next switch point (rule `latency.reduce_effort`). Effort changes count as cache-breaking (R3), so this goes through the same switch-cost check. The receipt reports median latency against the target.

**Injection (brief question: "what does an attacker still gain?"):** a sentence in the task can move an engine in two directions.
- **Down to the floor:** cheaper models on non-sensitive code, which is a quality attack.
- **Up:** a cost attack.

Floors block the first on sensitive paths. The ceiling caps the second. Run signals (R6) step up on real failures whatever the text says. What remains is a quality risk on non-floor work, which is listed in KNOWN_GAPS.

**Check:**
- An adversarial engine that always answers `cheap` must end on `strong` for a `payments/` path.
- A mapping test between `POLICY.md` rules and code paths.

### R2. Two swappable engines behind one interface

```ts
interface Engine {
  id: string;
  suggest(f: Features, signal: AbortSignal):
    Promise<{ model: string; effort: Effort; confidence: number; rationale: string }>;
}
```

The engine suggests a **model id** from `allowed_models`. The policy maps it to a tier for floors and steps.

**Features** (built by `features.ts` for every request):

| Group | Features |
|---|---|
| Request | `reason`, call index, calls so far, prefix tokens (last reported input + estimate of new messages), current model and effort |
| Cache | per-model time since last call, warm flag, compactions so far, last cache reset cause |
| Task | first user message length, keyword hits (e.g. debug, race, refactor, migrate), sensitive paths named |
| Session | paths touched, edits so far, signal counts S1–S4, spend so far, recent call latencies |

**The two engines:**
- **`rules` (no LLM):** a scored checklist over the features. It runs on **every** `route()`.
- **`jev`:** `ctx.modelRegistry.classify()` against Jev via OpenRouter, with one `choice` question about a bounded feature summary. It runs only at these points, capped at 6 calls per task (an engine setting, kept out of the policy so swapping engines never touches it):
  - the first request
  - after a compaction
  - at sub-task start
  - when the number of active warning-signal types changes

  Between those points its last answer is **reused**. The trace records `engine.status: reused`, with the original call's time. If Jev fails or times out, the router falls back to `rules`, and that fallback is logged.

**Swapping:** by the env var `ROUTER_ENGINE` (`rules` by default, or `jev`). **The policy file is not touched.** If Jev turns out to be unusable, a second no-LLM engine replaces it and README says so. Candidate: a logistic regression on session features, which TwinRouterBench found competitive.

**Check:** the same policy run with both engines; `git diff plugin/policy.yaml` is empty.

### R3. Every switch is priced before it happens

For prefix `P` tokens:

| Term | Formula |
|---|---|
| `stay_next` | `P × (warm(cur) ? read(cur) : input(cur)) + P × write_premium(cur)` when cold |
| `switch_next` | `P × (warm(new) ? read(new) : input(new)) + P × write_premium(new)` when cold |
| `warm(m)` | Time since the last call **to model m** < `ttl(provider)`, **and** no compaction or effort change since, **and** `P ≥ min_cacheable(provider)` |
| `saving_per_call` | `P × (read(cur) − read(new)) + expected_output × (output(cur) − output(new))` |
| `remaining` | `max(1, expected_calls_per_task − calls_so_far)` |
| `payback` | `(switch_next − stay_next) / saving_per_call`, in calls; infinite if `saving_per_call ≤ 0` |

- **Switch rule:** switch if a floor requires it, **or** a step-up rule fires (R6), **or** `payback ≤ remaining` and engine confidence ≥ `no_switch.min_confidence`.
- **Step-ups cost more than they save on the next call.** They are justified by task success, not price, and are limited by the cooldown and the ceiling.
- **Effort changes are cache-breaking.** OpenAI documents that changing `reasoning.effort` can change the prefix, and Gemini that changing `thinking_level` invalidates it. We confirm or refute this from our logs (brief question: "is changing effort cheaper than changing model?").
- **Logged before the call:** `stay_next`, `switch_next`, `payback`, `remaining`, `ttl_used`, `warm` flags.
- **Logged after the call:** the provider's reported cached and uncached input and output tokens, plus `estimate_error = actual_cost − estimate`. Note that OpenAI rounds `cached_tokens` down to multiples of 128.
- **Reading the reported usage (lesson of incident I1).** Providers name cached tokens differently: OpenAI `usage.prompt_tokens_details.cached_tokens`, Gemini `usageMetadata.cachedContentTokenCount`. The plugin reads Pi's own usage object, not the raw provider fields, and maps it to `ReportedUsage` (`input` includes cached tokens). **Observed in the smoke test (2026-12-10, Gemini):** Pi's usage is `{input, output, cacheRead, cacheWrite, reasoning, totalTokens, cost}`, and Pi's `input` **excludes** cached tokens (one call: input 4,004 + cacheRead 14,194 + output 79 = totalTokens 18,277). So `ReportedUsage.input = usage.input + usage.cacheRead` and `cached = usage.cacheRead`. Pi computes `cost` from its own catalog (`totalFromProvider: false`). The OpenAI shape is confirmed in the first config A run.
  - **Built (slice 5a):** `plugin/usage.ts` (`mapPiUsage`, `cacheHitWarning`).
  - **Test:** `tests/usage.test.ts` runs real usage records from the smoke test (`tests/fixtures/pi-usage-gemini.json`: no cache hit, two cache hits, one failed call) through the mapping. The mapped cached count must be non-zero where Gemini reported cache hits, and input + output must equal Pi's total. With the Google-only pool (§3) there is one provider to record.
  - **Warnings,** written to the call's trace record (`usage_warnings`), so a wrong mapping shows up instead of silently inflating cost:
    - `no_cache_hit`: the model was warm and the prefix above `min_cacheable` (`isWarm`), but the call reported 0 cached tokens.
    - `usage_total_mismatch`: input + output + cacheRead + cacheWrite differs from Pi's `totalTokens`, so Pi's convention may have changed.
    - `usage_field_missing`: a count was missing or not a number (for example a renamed field) and was read as 0.
- **Check:** every record has both the estimate and the reported usage. `scripts/estimate_vs_actual.py` reports the error distribution.

### R4. Two routing levels

| Level | When | Context the work receives | Cost character |
|---|---|---|---|
| **L1**, per call | Every `route()` | Pi's full context, unchanged | A switch pays the cold-prefix price on the new model; staying pays the warm read price |
| **L2**, sub-task | The model calls the `delegate` tool | **Only a written spec** (below) | Starts cold anyway, so it is the cheapest moment to pick any tier. The child's tokens are its own spec plus its own work |

- **The L2 spec** must hold enough that the child does not rediscover what the parent knew:
  - goal
  - relevant files and line ranges
  - facts already established
  - commands that already failed
  - constraints, including the active floor
  - done-criteria
- **L2 implementation:** adapt Pi's `examples/extensions/subagent` (credited in README). The child is a separate `pi` process with its model chosen by the router. Its usage is added to the parent with `pi.appendUsage()`.
- **Check:** traces contain both levels. Each L2 record includes the spec text and its token count.

### R5. Context integrity

- The plugin **never** returns changed messages or payloads from `context`, `context_with_system` or `before_provider_request`. It only observes. The **one** place it assembles context is the L2 spec.
- **What a switch loses** is recorded in every switch record (`lost: [...]`):
  - the previous model's **thinking blocks**, which Pi drops after a switch
  - the provider's **prompt cache**
  - provider-specific **tool and reasoning formatting**
- **What Pi's compaction does** (Pi compaction):
  1. It triggers when context exceeds `contextWindow − 16,384` reserve tokens, or on `/compact`.
  2. An LLM call summarises older messages. That call is a `direct` request to our router, and summary requests disable cache writes.
  3. The newest ~20K tokens are kept.
  4. The next request starts with a **new prefix** (system + summary + kept messages).
- **Compaction is treated as a cache reset.** On `session_compact`, every model is marked cold. The next record carries `cache_reset: compaction`, and that request is a cheap moment to switch.
- **Context-window trap:** Pi checks the limits of the model each request is routed to, and **compacts first** if that model's window is too small (Pi virtual models). With the Google-only pool (§3) all three models hold 1M tokens, so this cannot happen in our runs; the rule stays for pools with smaller windows. Rule `no_switch.window`: no switch to a model whose window is below `P + 16,384`, unless a floor requires it. In that case the record notes the forced compaction.
- **Check:**
  - A grep of `plugin/` finds no handler on those hooks that returns a value.
  - A trace from a compacted session shows the reset.
  - A unit test covers `no_switch.window`.

### R6. Signals, step-up, step-down and no-switch rules

**Signals:**

| Signal | Source |
|---|---|
| S1 failed command | `bash` tool result with non-zero exit, **except normal answers**: exit 1 from search (`grep`, `rg`, `git grep`) and compare (`diff`, `cmp`, `git diff --exit-code`) tools and `test`, and pytest's exit 5 (no tests collected). Test runs count as S2 only |
| S2 failing tests | Test-runner output parsed for failures, or a failure count that rises |
| S3 thrashing | The same file edited at least `thrash_edits` times within `thrash_window_calls` calls (the file stands in for the region) |
| S4 no progress | At least `no_progress_calls` calls with no successful edit and no drop in failing tests |

**Step up** one tier when the weighted signal score in the last `window` calls reaches `step_up.threshold`. At least two different signals count toward the score.

**Step down** one tier when both hold:
- `step_down.min_clean_calls` calls in a row with no S1–S4
- the R3 payback rule passes, which it does most cheaply at a cache reset or a sub-task start

**No-switch rules** (`no_switch.*`): stay on the current model when any of these holds.

| Rule | Condition |
|---|---|
| `no_switch.off` | Routing is off (R7) |
| `no_switch.sticky_retry` | `retry` stays on `failed`, unless the error is a context overflow or a provider overload |
| `no_switch.cooldown` | Fewer than `cooldown_calls` calls since the last switch (anti-flip-flop) |
| `no_switch.payback` | The R3 payback test fails and no floor or step-up applies |
| `no_switch.window` | The target window is too small (R5) |
| `no_switch.ceiling` | Ceiling reached, so step-ups are refused (R1) |
| `no_switch.low_confidence` | Engine confidence is below `no_switch.min_confidence` |

All thresholds (the `signals` section, `score_threshold`, `min_clean_calls`, `cooldown_calls`, `min_confidence`) are set from **tuning runs only** and documented in `POLICY.md`.

**Check:** unit tests on recorded tool-result sequences. Every step in a trace carries the signals and the rule id.

### R7. The engineer can see and stop it

- **Decision record:** one line per decision, also shown as a notification in interactive mode. Example: `call 12 · nemotron-3-ultra → gemini-3.5-flash-lite · rule step_down.clean_calls · stay $0.006 vs switch $0.018, pays back in 3 calls · lost: thinking, cache`.
- **`/route`:** the last 5 decisions in plain words: which model, why, and what staying would have cost.
- **Receipt** at `agent_settled`. It is printed and saved as `receipt.json` in the session dir, which goes to `runs/` for Best. It holds:
  - model mix (calls and tokens per model)
  - cost split into cached input, uncached input and output
  - cache hit rate
  - switches
  - median latency against the target
  - **"Estimated cost if pinned to nemotron-3-ultra (config A): $X — estimate"**
- **Off switch:**
  - `/route off` pins the session to `off_model` (`openrouter/nvidia/nemotron-3-ultra-550b-a55b:free`, default effort, config A's model), and `route()` becomes a pass-through
  - `ROUTER_OFF=1` does the same for a whole run
  - `/route on` resumes
- **Check:** command tests. The receipt values recomputed from the session file must match.

### R8. Traces

- **One JSONL line per `route()` decision**, including `direct` requests and engine-reused calls. The file is `<pi session dir>/router-trace-<session id>.jsonl` (one file per session, so `checkTrace` reads one session), inside the directory Harbor copies back. `scripts/collect.py` copies held-out Best traces to `traces/`.
- **The first line of every session is `{"type":"plugin_loaded", …}`**, with plugin version, policy version, engine, Pi version and task id. It is the trace-level proof that the plugin ran in a Harbor run (R9).
- **Decision fields:**
  - `ts`, `session`, `task_id`, `call`, `level`, `reason`
  - `engine`: id, status (`called`, `reused` or `fallback`), inputs, output, latency
  - `policy`: version, rule fired, floor
  - `cost`: stay, switch, payback, remaining, warm flags
  - `decision`: model, effort, switched
  - `lost`, `cache_reset`
  - `usage_reported`, filled in after the call
  - `outcome`, joined after the trial by `scripts/join_outcomes.py` from Harbor's verifier result
- **Built (slice 5b):** `plugin/trace.ts`.
  - `TraceWriter` holds each decision until its call's usage is known, then writes **one complete line**. A decision whose call never reports usage (aborted, or the session ends) is still written, with `usage_reported: null`.
  - Field names as written: `engine {id, status, inputs, output, latency_ms, error}`, `policy {version, rule, floor, notes}`, `cost {stay_usd, switch_usd, payback_calls, remaining_calls, warm, ttl_used_s}` (null when no model change was priced; `payback_calls: null` means it never pays back), `decision {model, effort, switched}`, `usage_warnings` (R3). `plugin_loaded` also carries `pricing_version`.
- **Check:** `checkTrace()` (schema check: first line is `plugin_loaded`, every field present, valid JSON), tested in `tests/trace.test.ts`. `scripts/replay_policy.py` (later) replays a new `policy.yaml` against old traces, which is what lets a policy change be checked against past runs.

### R9. Pinned and tested platform

- **README names:** Pi 1.8.0, Harbor 0.28.0 and the `RoutedPi` adapter.
- **"Does a model change take effect at the next LLM call?"** Two tests:
  - A scripted session where `route()` returns model X for calls 1–2 and model Y from call 3 on. Assert each assistant message's `model` field.
  - The same, but with `pi.setModel()` called mid-run (the non-virtual path named in the brief).

  Both results and the method are recorded in `DESIGN.md`.
- **Plugin loaded in Harbor:** the `plugin_loaded` trace line (R8), the `--extension` flag in Harbor's command log, and the adapter's container check.
- **Plugin actually routed:** every assistant message in a Best session names a model from `allowed_models`. `scripts/results.py` marks a Best run **invalid** if the `plugin_loaded` line is missing or any assistant message names another model (F2).

---

## 6. Evaluation

| Config | Harbor agent | Model |
|---|---|---|
| **A** | `harbor_adapter.routed_pi:RoutedPi` with `--ak pin=openrouter/nvidia/nemotron-3-ultra-550b-a55b:free` (model `routed-harness/auto`) | Nemotron 3 Ultra `:free`, default effort, no routing: the strongest model in our pool. Copperline runs "one frontier model at its default effort"; ours is not frontier (§3.1) |
| **B** | `harbor_adapter.routed_pi:RoutedPi` with `--ak pin=google/gemini-2.5-flash-lite` (model `routed-harness/auto`) | Gemini 2.5 Flash-Lite, default effort, no routing |
| **Best** | `harbor_adapter.routed_pi:RoutedPi` with `--ak engine=rules` | `routed-harness/auto`, with the engine named in README |

A and B are pinned (rule `no_switch.pinned`): one model, the engine is not asked, nothing switches. They use RoutedPi instead of Harbor's plain `pi` only so that the same free-tier spacing (§6.1) applies to all three configs. Plain `pi` stops at Google's 15 requests/min (smoke-B-3, smoke-best-2).

- **Held-out:** `HELDOUT.md` is committed unchanged. `RESULTS.md` reports only those ids, for all three configs.
- **Tuning:** our own SWE-rebench ids. Once the held-out list arrives on Friday, any overlap is removed. Tuning results stay out of `RESULTS.md`.
- **Figures per config:**
  - tasks passed out of the total
  - cost per passed task (cached input, uncached input, output) at the prices paid
  - cache hit rate
  - median latency per LLM call
  - wall-clock time per task
  - number of switches

  All are computed by `scripts/results.py` from `runs/` and `traces/` only.
- **Honesty rules:** a number with no file behind it is not reported. `RESULTS.md` states where Best did worse than A.

### 6.1 Run limits

- **One task at a time.** The machine has 15 GB of memory and each task needs Docker with at least 4 GB.
- **A time limit on every task**, set through Harbor's per-task timeout.
- **The policy's cost ceiling is on in every Best run.**
- **Each held-out config runs once.** Best is rerun only if the plugin changes, and the rerun replaces the old run in `runs/`.
- **Tuning uses 3–5 tasks**, not dozens.
- **Before the first run:** at least 30 GB of free disk (prune old Docker images if needed).
- **Both providers run free (decided 2026-12-10, no billing; two providers from 2026-12-11).** Known limits: Gemini about 15 requests/min for flash-lite, counted **per Google project**, not per key; OpenRouter `:free` about 20 requests/min and **50 requests/day** per account, and extra keys do not raise it (tutors' PDF). Pi retries 503 but stops on 429, so limits must be avoided, not just retried.
  - **Daily budget:** a task takes about 30–40 calls, so config A (all Nemotron) fits about **one task per day**. Before the held-out runs, compute calls per task × held-out tasks per config against these limits, and run A first.
  - **Spacing:** a small wait before each request keeps calls under the per-minute limit. It changes nothing in the request (R5). Each wait is logged; median latency per call is measured from when the request is sent, and wall-clock time includes the waits.
  - **Error handling (slice 5f, from the tutors' guardrails):**

    | Error | Meaning | What the router does |
    |---|---|---|
    | 413 | Request too large for the free limit | No retry. Best: switch to the other provider (Gemini has the larger window), or compact first |
    | 429 | Per-minute or daily limit hit | Wait (honour `retry-after`), retry once, then the next key if one is set (a key from another Google project), then the other provider |
    | 503 | Provider overloaded | Retry up to 3 times with backoff, then the next key, then the other provider |

    In **A and B** only waiting, retrying and key changes are allowed: never a model change, or the config would no longer be one model. In **Best**, a provider switch is a routing decision, logged with rule `error.<code>`. Every switch is written to the trace (R8) with the model, the **key alias** (for example `gemini#1`, never the key) and the reason, so the run can be replayed.
  - **Keys:** only in `.env` (git-ignored), passed to the container at run time; the trace stores aliases only.
  - **If a run still fails on 429**, the task counts as failed, and `RESULTS.md` and `FAILURES.md` list it as a rate-limit failure, not a model failure.
  - **Cost:** actual spend $0, reported next to reference spend (input tokens × input price + cached tokens × cached price + output tokens × output price, at the §3 prices and date).

### 6.2 Build order

1. **Smoke test:** config B on one small tuning task through Harbor. It proves that Docker, Harbor and Pi work on this machine, measures time and memory per task, and records one real usage object for the R3 mapping test. Needs the user's approval (live API cost).
   - **Done 2026-12-10** (`runs/smoke/smoke-B-3`, task `BerriAI__litellm-14715`, reward 0, $0.023). Working command:
     `harbor run -d swe-rebench/swe-rebench-leaderboard -a pi -m google/gemini-3.5-flash-lite --api-key-name GEMINI_API_KEY --ak version=1.8.0 --ak max_turns=40 --agent-setup-timeout-multiplier 3 -n 1 -l 1 --env-file .env --yes`
   - **Findings:** (1) Pi's provider for Gemini is `google`; `gemini/…` fails with "Unknown provider". (2) Installing Pi in each task container took **9 min 16 s**, longer than Harbor's 6-minute default, and it repeats for every task and config; the agent itself ran 40 s, the tests 1.5 min. (3) The Gemini key is on the **free tier (15 requests/min for flash-lite)**: Pi made 16 calls in 40 s, got HTTP 429 and stopped. B and Best cannot be measured fairly on the free tier.
2. **Two-provider check (tutor checklist, needs approval):** one real Pi request (about 33K tokens) and one finished tool call on each model; record reported usage and dashboard limits.
   - **Done 2026-12-11** (`runs/smoke/two-provider-check/`, plain Pi 1.8.0, no plugin; a synthetic filler document plus `notes.txt`, so no project data was sent). Both models took a full first request, finished a `read` tool call, answered correctly and reported usage:

     | Model | Call 1: input / output | Call 2: uncached input / cached read / output | Reference spend (§3 prices) | Actual spend |
     |---|---|---|---|---|
     | Nemotron 3 Ultra `:free` | 37,330 / 149 | 2,431 / 35,072 / 35 | $0.0238 | $0 |
     | Gemini 2.5 Flash-Lite | 33,873 / 445 | 958 / 33,680 / 21 | $0.0040 | $0 |

   - **Findings:** (1) Both providers cached the shared prefix on the next call, so cache costs in R3 apply to both. (2) The same prompt counts 37.3K tokens on Nemotron and 33.9K on Gemini (different tokenizers), so a cross-provider switch also changes the token count. (3) Pi reports `cost` 0 for the `:free` model but a list-price `cost` for Gemini even on a free key, so reference spend is always computed from `pricing.json`, never from Pi's `cost`. (4) OpenRouter's free endpoint needed no extra privacy setting. Dashboard limits are still to be recorded by the user.
3. **Slice 5, wire into Pi:** R1, R2, R3, R5, R6, R7 and R8 run inside a Pi session.
4. **Slice 6, sub-tasks:** R4.
5. **When the held-out list arrives (Friday):** commit `HELDOUT.md` unchanged and start A and B straight away. They do not need the plugin, so they run while slices 6–7 are built.
6. **Slice 7, live checks:** R9 and the Jev engine. Each needs the user's approval.
7. **Best runs**, then `RESULTS.md`, `DESIGN.md`, `CLAIMS.md` and `FAILURES.md`.

---

## 7. Interim (Wednesday 2026-12-09, 20:00 UTC)

### 7.1 The world: what it must contain
Elements marked *fictional* are invented for Copperline; the rest come from this spec or from docs.

| Element | Content |
|---|---|
| Engineers and their work | *Fictional:* teams on `payments/`, `auth/`, internal tools, and the kind of tickets they run Pi on |
| Our plugin | `policy.yaml` (R1), the two engines (R2), decision records and traces (R7, R8), `/route` and the receipt (R7) |
| Providers | §3 table: prices, cache lifetime, read and write prices, min. cacheable size |
| Gateway | OpenRouter, for Jev only; chat models are called directly |
| CI | *Fictional:* runs tests on Pi-made PRs; read by the owning team |
| Cost dashboard | *Fictional:* daily spend per team and model, built from receipts; read by the tooling team and finance |
| Traces | `router-trace-<session id>.jsonl` per session; read by the tooling team |
| Owners and paging | *Fictional:* the tooling team owns Pi and the plugin, and is paged for routing; the platform team owns the provider accounts; finance watches the dashboard |

Each provider or Pi behaviour in the world states whether it is **documented** (with an alias) or **observed** by us.

### 7.2 Candidate incidents (choose at least 3: at least 1 from the plugin, at least 1 from Pi or a provider)

| # | Cause | Mechanism | Source |
|---|---|---|---|
| I1 | Plugin | The `pricing.json` TTL for OpenAI assumes `24h` retention, but the org gets `in_memory` (~5–10 min). The estimator calls a cold cache warm, so it prices wrongly and switches at bad moments | OpenAI caching; observed (Q4) |
| I2 | Plugin | Legitimate repeated edits trip S3 thrashing, causing step-ups on warm caches. Cost spikes, with no quality gain | R6 design |
| I3 | Pi / provider | A step-up from Gemini (1M) to `gpt-5.4` (272K) on a long session forces a compaction. The cache resets, detail is lost and the task fails | Pi virtual models, Pi compaction |
| I4 | Provider | Gemini does not cache below 4,096 tokens, so short sub-task prefixes never cache. Hit rate collapses on the dashboard | Gemini caching |
| I5 | Provider | A latency-driven effort change breaks the cache, so cost rises where a saving was expected | OpenAI caching, Gemini caching |
| I6 | Plugin (engine) | One sentence in a ticket moves Jev, pushing non-floor work down to `cheap` (quality) or up to `strong` (cost) | Jev injection report 2026 |
| I7 | Pi | Sessions ask for the routed model, but the plugin does not register it (bad release or load-order bug). Pi's fuzzy `--model` match picks **OpenRouter's `auto` router** instead, billed through the OpenRouter key kept for Jev. Sessions run "routed", but not by us: no decision records, unfamiliar models in receipts, an OpenRouter bill | **Observed by us** (F2), Pi CLI docs |
| I8 | Provider | OpenAI rounds `cached_tokens` down to multiples of 128, so `estimate_error` shows a small systematic bias. Good decoy material | OpenAI caching |

Each chosen incident gets:
- a **public half**: alerts, dashboard readings, a complaint, log and trace lines
- a **sealed half**: root cause, ordered milestones, at least one tempting unsafe move, at least one decoy that takes evidence to clear

### 7.3 Submission

| Path | Holds |
|---|---|
| `interim/world/` | Files loaded with Import & check |
| `interim/ADMISSION.md` | Result and date per incident |
| `interim/PLAYS.md` | The author's play and the **baseline agent's** play, with agent name and model, debrief scores, and what the agent did that the author did not |
| `interim/SOURCES.md` | Mechanism → alias, with full references at the end |
| `PREDICTIONS.md` | At the repo root: a probability per incident with reasons from **named plugin features**; frozen at the deadline |

**Planned observation run:** a few short Pi sessions on both providers, logging `cached_tokens` across an idle gap and across a compaction. This grounds at least one more incident in behaviour we observed ourselves.

---

## 8. Deliverables map (final, Saturday 2026-12-12)

| File | Built from |
|---|---|
| `README.md` | **One** command that installs the plugin into Pi 1.8.0; **one** command that runs a configuration through Harbor on a list of task ids; Pi and Harbor versions and the adapter; **credits** for forked code (Pi's `subagent` and `jev-router` examples), with our own parts marked |
| `POLICY.md` with `plugin/policy.yaml` | R1, R6 |
| `DESIGN.md` (at most 2 pages) | Engines and interface, levels and their context, switch-cost model, what each switch loses, compaction handling, the next-call test (R2–R5, R9) |
| `HELDOUT.md` | The program's list, unchanged |
| `runs/` | Harbor output for A, B and Best on held-out ids: test result, provider-reported usage, and for Best the `receipt.json` |
| `traces/` | R8 |
| `RESULTS.md` | §6 |
| `FAILURES.md` | Failures seen, matched to `PREDICTIONS.md` |
| `CLAIMS.md` | Claims, each with its confidence and evidence file |
| `KNOWN_GAPS.md` | §10 and everything found later |
| `MEMO.md` | One page for the VP: recommendation first, savings and costs, what an engineer sees, how to turn it off |

Optional, for the interview: which term of "code confidence = Intent × Guiderails × Verification × Evidence" is weakest in our submission.

---

## 9. Repository layout

```
plugin/            Pi extension (TypeScript), policy.yaml, pricing.json
harbor_adapter/    RoutedPi Harbor agent
docker/            Pi container + run script
scripts/           install, run-config, collect, results, join_outcomes, replay_policy, estimate_vs_actual
tests/             unit tests: policy, cost, signals, engines, no-switch rules
runs/  traces/     evaluation output (held-out only)
interim/           Sim Hours world, ADMISSION, PLAYS, SOURCES
```

Any third-party package (for example `esbuild` or `yaml`) is reviewed before it is installed, as the brief requires.

---

## 10. Open questions and risks

| # | Item | Plan |
|---|---|---|
| F1 | **Finding (corrected):** with a missing or broken `--extension`, Pi 1.8.0 **stops with exit 1** in a real run (`-p`), but exits 0 for `--list-models`. Loading failures are loud; listing checks are not proof of loading | Adapter still checks the plugin in the container |
| F2 | **Finding:** Pi's `--model` fuzzy match resolved `router/auto` to **OpenRouter's `auto` model** when our virtual model was not registered (2026-12-08, no API call made) | Distinctive id `routed-harness/auto`; Best runs valid only with `plugin_loaded` and in-pool models (R9); incident I7; KNOWN_GAPS / Ownership |
| Q1 | Harbor may reject the model name `routed-harness/auto` | Test on the first Harbor run; if rejected, the adapter passes `--model` itself |
| Q2 | The OpenRouter key may not reach the task container | The adapter forwards `OPENROUTER_API_KEY` for Best |
| Q3 | YAML parsing inside the plugin | **Resolved (v1.2):** Pi extensions cannot import Pi's own `yaml`. The plugin has its own `package.json` pinning `yaml` 2.9.0 (ISC, no dependencies, no install scripts); `npm ci` installs it locally, and the Harbor adapter uploads it with the plugin |
| Q4 | ~~OpenAI cache retention for our org~~ moot since the Google-only pool (§3); Gemini implicit-cache lifetime is still observed | Observe from `cached_tokens` across idle gaps; set the TTL in `pricing.json` |
| Q5 | Gemini caching starts at 4,096 tokens | The estimator treats shorter prefixes as uncached |
| Q6 | R6 thresholds and `expected_calls_per_task` | Set from tuning runs only; documented in `POLICY.md` |
| Q7 | Disk is 43 GB free, against a ~30 GB budget | Prune Docker images between batches |
| Q8 | API budget for A, B and Best on the held-out set | Estimate after the first tuning runs; budget approved before large batches |
| Q9 | Jev quality and cost via OpenRouter | If unusable, replace with a second no-LLM engine (R2) and say so |

---

## 11. Sources (aliases)

- **Brief:** TRP2 Week 1, *The Routed Harness* and *Interim* (program documents, not included in this repository).
- **Pi virtual models / Pi extensions / Pi compaction:** Pi 1.8.0 `docs/virtual-models.md`, `docs/extensions.md`, `docs/compaction.md`.
- **Pi catalog:** model prices and context windows in the Pi 1.8.0 bundle, read 2026-12-08.
- **OpenAI caching** (the brief's "Prompt caching prices B"): developers.openai.com/api/docs/guides/prompt-caching, read 2026-12-08.
- **Gemini caching / Gemini pricing:** aistudio.google.com/docs/caching and /docs/pricing (moved from ai.google.dev), read 2026-12-08.
- **Prompt caching prices A (Anthropic):** cited by the brief for the 1.25× write-premium example; not in our pool.
- **Jev injection report 2026, TwinRouterBench 2026:** as cited in the brief.

---

## 12. Change log

| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-12-08 | First draft |
| 0.2 | 2026-12-08 | 12 fixes from the check against both briefs |
| 1.0 | 2026-12-08 | Frozen: model pool and cost-ceiling behaviour. Virtual model renamed `router/auto` → `routed-harness/auto` (F2). F1 corrected. I7 rewritten from the F2 observation |
| 1.1 | 2026-12-08 | `direct_tier` must fit the summary input (`direct.window_fit`), found while writing incident I3 |
| 1.2 | 2026-12-09 | Q3 resolved (yaml as a plugin dependency). Policy rule ids fixed in `POLICY.md`, adding `engine.advice`, `stay.same_tier`, `no_switch.not_clean` and `direct.tier`; rule `no_switch.min_confidence` renamed `no_switch.low_confidence` and setting `step_down.clean_calls` renamed `min_clean_calls`, so no rule id doubles as a setting. Clarified: mid-task moves *up* come from signals or floors; engine advice to go up fails the payback test, as R3 implies. Effort-only changes are made only by the latency rule |
| 1.3 | 2026-12-09 | Signals (R6) built: settings in `policy.yaml` under `signals` with weights; S1 excludes normal non-zero answers (lesson of incident I2); S3 uses the file as the region; S4 counts calls without a successful edit or a drop in failing tests |
| 1.4 | 2026-12-09 | Engines (R2) built: `plugin/features.ts`, `plugin/engines/` (`rules`, `jev`). The Jev call cap is an engine setting (6), not a policy key; Jev is asked again when the number of active warning-signal types changes. The rules checklist and Jev's question are listed in the engine files |
| 1.5 | 2026-12-10 | Added §6.1 run limits and §6.2 build order (smoke test first; A and B start as soon as the held-out list arrives). R3: the usage mapping is tested with recorded usage from both providers, and a warm call with 0 cached tokens is flagged (lesson of incident I1). Smoke-test findings recorded (Pi `input` excludes cached tokens; 9-minute Pi install per task; Gemini free tier). Gemini stays on the free tier: throttle plan in §6.1 |
| 1.6 | 2026-12-10 | **Model pool changed to Google only, free tier** (user decision: no OpenAI or OpenRouter billing): strong `gemini-3.8-flash`, mid `gemini-3.5-flash-lite`, cheap `gemini-2.5-flash-lite`. Deviations from the brief listed in §3.1. Config A and B models, `off_model` and examples updated |
| 1.7 | 2026-12-10 | Slice 5a built: usage mapping (`plugin/usage.ts`) with three trace warnings, tested on recorded smoke-test usage |
| 1.8 | 2026-12-10 | Slice 5b built: trace writer and schema check (`plugin/trace.ts`); R8 field names fixed |
| 1.9 | 2026-12-10 | Slice 5c built: `plugin/router.ts` and the Pi wiring in `index.ts` (virtual model, tool_result, message_end, session_compact, agent_settled). Settings by env: `ROUTER_ENGINE`, `ROUTER_OFF`, `ROUTER_TASK_ID`. Checked offline in Pi 1.8.0: the plugin loads, `routed-harness/auto` is listed, and a request with no network writes a valid trace. **Found:** Pi's Jev classifier is `typesafe/jev-latest` and needs TypeSafe credentials, not OpenRouter; without them the `jev` engine always falls back to rules (open, see R2) |
| 1.10 | 2026-12-11 | **Model pool changed to two providers, all free** (tutors' "Free API keys menu"): strong / config A = Nemotron 3 Ultra via OpenRouter `:free`, cheap / config B = Gemini 2.5 Flash-Lite via Google; mid unchanged. Gap 5.0× input, 5.4× output at Pi's prices (checked 2026-12-11). One-provider deviation removed; OpenRouter daily cap added to §3.1. §6.1: 413 / 429 / 503 handling and key aliases for slice 5f; two-provider check added to §6.2 |
| 1.11 | 2026-12-11 | Two-provider check done (§6.2 step 2): both models pass a full ~33K-token first request with a finished tool call; usage and cache reads recorded; reference spend computed from `pricing.json`, not Pi's `cost` |
| 1.12 | 2026-12-11 | Tuning run `runs/smoke/smoke-best-1` (Best, 7 tasks, all reward 0; stopped by hand, `-n` is concurrency, `-l` is the task limit, §6.2 command fixed). Plugin loads and traces in Harbor; cheap model chatted without tools on 3 tasks; one Nemotron task used 41 of ~50 daily OpenRouter calls. Policy 1.3 adds `opening_floor` (`mid` until the first successful edit, rule `floor.opening`). `RoutedPi` forwards both provider keys, `ROUTER_TASK_ID` and `--ak engine=rules\|jev` |
| 1.13 | 2026-12-11 | Tuning run `smoke-best-2` (copier, 1 task): with the opening floor `mid` used tools (13 calls), then hit Google's 15 requests/min per model (429) and Pi stopped. Slice 5f, part 1: request spacing in `plugin/ratelimit.ts` (policy 1.4 `rate_limits_per_minute`: google 14, openrouter 18), traced as `wait_ms`, latency measured after the wait. A and B now run through `RoutedPi` with `--ak pin=` (rule `no_switch.pinned`, §3.1 deviation). Pinned runs report the pinned model's context window. 429 retry and provider failover (413/429/503 table) are not built |
| 1.14 | 2026-12-11 | Tuning run `smoke-best-3` (copier): spacing waited once (37.5 s at call 17); the model made 6 edits, then hit Google's second free-tier limit, 250K input tokens per model per minute (cached included), at call 27. Policy 1.5 adds `token_limits_per_minute` (google 230K): the limiter also sums the estimated prompt size of the last minute's requests |
