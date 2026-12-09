# World: Copperline's agent platform

Source text for the Sim Hours world of this interim.
**Legend:** *(fictional)* means invented for Copperline. **[doc: alias]** means documented, see `interim/SOURCES.md`. **[observed]** means we saw it in our own runs.

## Company and people *(fictional)*
Copperline is a payments company in Toronto with 220 engineers. Most work is done with the Pi coding agent.

| Team | Works on | Typical Pi work |
|---|---|---|
| Payments Core (40) | `payments/` (ledger, fees, settlement) | Bug fixes, fee-rule changes, migrations |
| Identity (25) | `auth/` (login, sessions, tokens) | Session and token bugs, security fixes |
| Merchant Tools (60) | `merchant/`, `src/fees/` (dashboards, APIs) | Features, refactors, test fixes |
| Internal Tools (30) | scripts, CI, dev containers | Small scripts, config changes |
| Developer Tooling (8) | The Pi image and the **routing plugin** | Owns `pi-routed-harness`; on-call for routing |
| Platform (12) | Provider accounts, API keys, API versions, OpenRouter, dev-container settings, the feature-flag service | Owns the dev-container image and its launch script `pi-dev` |
| FinOps (3) | The cost dashboard and budget alerts | Weekly spend review |
| Security (6) | Approves floor rules for `payments/` and `auth/` | Policy reviews |

## Pi
- Pi `@earendil-works/pi-coding-agent` **1.8.0**, run inside each engineer's dev container. [doc: Pi extensions]
- The plugin loads with `--extension /opt/pi-routed-harness/plugin`. If that path is missing or broken, Pi stops with exit 1. [observed]
- Engineers start Pi with the dev-container launch script `pi-dev`, which runs `pi --extension … --model <routed model>`. The `--model` flag matches names **fuzzily** and prefers a provider with credentials. [doc: Pi CLI] [observed: `router/auto` matched OpenRouter's `auto` when not registered]
- **Compaction:**
  - It runs when the context exceeds the model's window minus 16,384 tokens.
  - An LLM call summarises older messages, and the newest ~20K tokens are kept.
  - The next request starts with a new prefix, so the cache is reset. [doc: Pi compaction]
  - Pi compacts *before* sending if the routed model's window is too small. [doc: Pi virtual models]
- After a model switch, Pi drops the previous model's thinking blocks. [brief; doc: Pi virtual models]

## The routing plugin: `pi-routed-harness`
- **Virtual model `routed-harness/auto`.** Pi asks the plugin's `route()` which real model to use before **every** request. [doc: Pi virtual models]
- **Policy file `policy.yaml`** (v1.2 in the incident week, readable by non-engineers):

| Rule | Value |
|---|---|
| Allowed models | strong `openai/gpt-5.4`, mid `google/gemini-3.8-flash`, cheap `google/gemini-3.5-flash-lite` |
| Floors | `payments/**` and `auth/**` → strong (approved by Security) |
| Cost ceiling | $6 per task |
| Latency target | 25 s median per call |
| Step up | Signal score ≥ 3 over the last 8 calls, from at least 2 signal types |
| Step down | 6 clean calls in a row, and the switch pays back |
| No switch | cooldown of 4 calls; payback test; target window too small; ceiling reached |
| Off | `/route off` or `ROUTER_OFF=1` pins to `openai/gpt-5.4` |

- **Engines:**
  - `rules`: no LLM, runs on every call. It is the default.
  - `jev`: a hosted decision model through OpenRouter, called at task start, after compaction and at sub-task start. If a Jev call fails or times out, the `rules` engine answers that call (status `fallback` in the trace).
- **Jev rollout** *(fictional)*: Developer Tooling rolls Jev out in stages with the `jev-engine` feature flag, 10% more engineers every 30 minutes up to 50%, then compares Jev and `rules` sessions on cost and quality. The flag service (Platform) serves each flag from a copy it refreshes every 5 minutes; `ROUTER_OFF` is a flag on the same service.
- **Signals:**
  - S1 failed command (non-zero exit)
  - S2 failing tests
  - S3 same file region edited 3+ times in 6 turns
  - S4 no progress
- **Switch-cost check:** before any switch it compares the cost of staying with the cost of switching, using the prefix size, whether the cache is warm (time since the last call against the cache lifetime in `pricing.json`) and prices.
- **What engineers see:**
  - a one-line decision record per switch
  - `/route`, which explains the last 5 decisions
  - a receipt at the end of each task: model mix, cost, cache hit rate, switches, "estimated cost if pinned to gpt-5.4"
- **Traces:** `router-trace.jsonl` per session. The first line is `plugin_loaded`, then one line per decision, with the estimate and the provider-reported usage.

## Providers (prices in USD per 1M tokens)
| Model | Input | Cached read | Cache write | Output | Window | Cache lifetime | Source |
|---|---|---|---|---|---|---|---|
| `openai/gpt-5.4` | 2.50 | 0.25 | none | 15.00 | 272K | Default `in_memory`: ~5–10 min idle, up to 1 h. `24h` retention for orgs **without** Zero Data Retention; ZDR orgs default to `in_memory` | [doc: OpenAI caching] |
| `google/gemini-3.8-flash` | 0.75 | 0.075 | none | 3.75 | 1M | Implicit, best-effort, up to 24 h; min 4,096 tokens | [doc: Gemini caching, Gemini pricing] |
| `google/gemini-3.5-flash-lite` | 0.30 | 0.03 | none | 2.50 | 1M | As above | [doc: Gemini caching, Gemini pricing] |

- **Changing reasoning effort** can invalidate the cache with both providers. [doc: OpenAI caching, Gemini caching]
- **Why switching is priced differently here:** Anthropic, which is not in our pool, charges a **1.25× premium to write** a new cache and 0.05× to read one (figures as quoted in the brief). [doc: Prompt caching prices A] Our two providers charge **nothing to write** at these model versions [doc: Prompt caching prices B / OpenAI caching, Gemini caching], so a switch costs "the whole prefix at the new model's full input price", not "prefix × 1.25".
- **OpenAI** reports `cached_tokens`, rounded down to multiples of 128. **Gemini** reports `cachedContentTokenCount`. [doc]

## Gateway
- Chat models are called **directly** (OpenAI, Google).
- **OpenRouter** is the gateway for Jev only. Its API key sits in every dev container, so the `jev` engine can reach it. *(Fictional deployment; OpenRouter model list [doc: Pi models])*

## Where things are read *(fictional)*
| Thing | Where | Read by |
|---|---|---|
| CI | GitHub Actions on every PR; the `auth/` suite has one known flaky test (`test_token_refresh_retry`, ~3% flake) | Owning team |
| Cost dashboard "Agent Spend" | Hourly; spend per team, per model and per provider (incl. OpenRouter), switches per session, cache hit rate | FinOps, Developer Tooling |
| Alerts | Team spend > 150% of 7-day baseline → FinOps + Tooling on-call. Cache hit rate < 50% for 1 h → Tooling on-call | PagerDuty |
| Traces and receipts | Shipped to the log store, searchable by session id | Developer Tooling |
| Pi session files | In the dev container; collected on request | Developer Tooling |
| Provider consoles | OpenAI usage, Google Cloud billing, OpenRouter activity | Platform |
| Change log | `#platform-changes` and plugin release notes | Everyone |

## Who is paged
- **Routing behaviour, plugin bugs:** Developer Tooling on-call.
- **Provider keys, quotas, accounts, dev-container settings:** Platform on-call.
- **Spend anomalies:** FinOps first, who escalates to Tooling.
- **Floor rule changes:** need Security approval. Never changed during an incident without it.

## The Sim Hours model of this world (`world.yaml`)
| Component | Stands for |
|---|---|
| `sessions` (task runner) | Engineers' Pi sessions: 4 processes sending 6 tasks a minute each, about 30% of them reviews or plans |
| `router` (model router) | The routing plugin: tiers, floors read from a policy key, fallbacks, decision log |
| `provider` (LLM provider) | OpenAI and Google behind one API: prices, rate limits, cached-token billing, usage format |
| `meter` (usage meter) | The usage meter behind the Agent Spend dashboard |
| `offswitch`, `jevflag` (feature flags) | `ROUTER_OFF` and the `jev-engine` rollout flag |
| `traces` (message log) | The router's JSONL decision traces |

## Where this world simplifies reality
- **Floors in the simulation apply to task types (reviews and plans), not to folders.** The real plugin applies them to `payments/**` and `auth/**`.
- **One provider component stands for OpenAI and Google.** A change in how usage is reported is modelled as the account moving to a newer API version whose usage object names cached tokens differently. In reality the names differ between providers and API surfaces (`cached_tokens` vs `cachedContentTokenCount`). [doc: OpenAI caching, Gemini caching]
- **Load is scaled down.** 4 simulated processes stand in for 220 engineers, and simulated prices are in cents per million tokens (250 / 75 / 30 for strong / mid / cheap, output 6× input).
- **Cache behaviour is cleaner than in reality.** Real provider caches are best-effort: OpenAI can miss above ~15 requests per minute per prefix, and Gemini's lifetime is "up to" 24 h with no guarantee. Here a cache is simply warm or cold by a time limit.
- **Prices are fixed.** Real prices change (Gemini Flash prices rise on 2027-01-01), and tiered prices above 200K/272K tokens are ignored, except where an incident needs them.
- **The plugin's thresholds** (step-up score, cooldown, clean calls) are illustrative. The real values come from tuning runs that have not happened yet.
- **Copperline's teams, dashboards, alerts, ticket ids, dates and dollar amounts are invented.** The provider, Pi, grep and ripgrep behaviours are not (see `interim/SOURCES.md`).
- **Each incident has one clean root cause.** Real incidents often have several overlapping causes.
- **Engineers' sessions** are treated like Harbor runs with occasional idle gaps. Real sessions have more varied pauses, restarts and manual model changes.
