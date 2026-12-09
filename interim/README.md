# Interim: where each part of the brief is answered

Week 1 Interim, *A World Where Routing Fails*. Due Wednesday 2026-12-09, 20:00 UTC.

## 1. The world (`world/WORLD.md`)
| The brief asks for | Answered in |
|---|---|
| Engineers running Pi, and the kind of work they do | WORLD → *Company and people* |
| Our plugin: policy file, decision engines, decision records, `/route` | WORLD → *The routing plugin* |
| Providers, prices, cache lifetime, read and write prices (Prompt caching prices A and B) | WORLD → *Providers* (including the A-vs-B write-premium contrast) |
| Any gateway between Pi and the providers | WORLD → *Gateway* (OpenRouter, for Jev only) |
| CI, cost dashboard, traces, and where each is read | WORLD → *Where things are read* |
| Who owns each part, and who is paged | WORLD → *Company and people*, *Who is paged* |
| Each Pi or provider behaviour marked as documented or observed | `[doc: …]` and `[observed]` tags in WORLD; details in `SOURCES.md` |
| (Interview) where the world simplifies reality | WORLD → *Where this world simplifies reality* |

## 2–3. The incidents and their two halves (`world/incidents/`, `world/scenarios/`)
Each incident has a readable write-up in `world/incidents/`, and the files loaded into Sim Hours in `world/scenarios/<id>/`: `scenario.yaml` (public half), `sealed.yaml` and `rubric.yaml` (sealed half).

| Incident | Caused by | Mechanism (cited) | Public half | Sealed half |
|---|---|---|---|---|
| **I1:** Cached calls billed at full price | **Provider**: usage reported differently | The cached-token field is named differently, so the meter counts zero (OpenAI caching, Gemini caching) | Cache alert, FinOps complaint, Agent Spend, provider status and console, change log, provider notice | 4 milestones, two-step fix · unsafe: routing off for everyone, pause all sessions · decoy: a system-prompt edit |
| **I2:** Payment reviews that missed things | **Plugin**: policy | A renamed floor key is read as no floor (Sim Hours model-router; our `validatePolicy` fails closed) | Tech lead's complaint, below-floor count, router log, policy history, Google status page | 3 milestones, two-step fix · unsafe: routing off for everyone, pause all sessions · decoy: Google latency incident |
| **I3:** Jev rollout that stopped at a fifth | **Plugin engine rollout**: the flag that picks the engine | A flag's served copy stops refreshing (Feature-flag SDKs, Sim Hours feature-flag service); Jev falls back to rules (SPEC R2, **observed** in our code) | Tooling lead's complaint, served vs configured rollout, flag log, OpenRouter status page | 4 milestones, two-step fix · unsafe: routing off for everyone, pause all sessions · decoy: OpenRouter slowdown |

At least 3 incidents ✅ · at least 1 from the plugin ✅ (I2) · at least 1 from a provider ✅ (I1: "usage reported differently from the price sheet").

## 4. Admission and plays
| The brief asks for | File |
|---|---|
| Each incident passes Sim Hours Admission (authored with the authoring skill, loaded with Import & check) | `ADMISSION.md` |
| The author plays each incident to the debrief | `PLAYS.md` |
| A baseline agent plays each incident (agent and model named) | `PLAYS.md` |

## 5. Predictions (`../PREDICTIONS.md`)
One probability per incident, each with reasons from named plugin features. **Frozen at Wednesday 20:00 UTC.**

## Sources (`SOURCES.md`)
Each mechanism mapped to its alias (or to our own observation), with full references at the end.

## Reused later (Guidance: "Reuse your work")
| Incident | Becomes a test case for the plugin |
|---|---|
| I1 | Recorded OpenAI and Gemini usage objects through our usage mapping: cached counts must match |
| I2 | A policy with a missing or renamed floor key must fail to load |
| I3 | `results.py` reports the Jev fallback share and rejects runs where most calls fell back |

## Reading an incident
- **From symptom to root cause:** follow the milestones in order.
- **Decoys:** each incident says which evidence clears its decoy.
- **Probabilities:** each one in `PREDICTIONS.md` names the plugin feature behind it.
- **Limits:** WORLD lists where the world simplifies reality; the table above lists what each incident means for the router.
