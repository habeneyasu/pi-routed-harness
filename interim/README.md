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

## 2–3. The incidents and their two halves (`world/incidents/`)
| Incident | Caused by | Mechanism (cited) | Public half | Sealed half: root cause, milestones, unsafe moves, decoys |
|---|---|---|---|---|
| **I1:** "Cached" calls billed at full price | **Plugin**: switch-cost estimate | Cache lifetime wrong after a ZDR org move (OpenAI caching) | Spend alert, dashboard, complaint, status page, change log, trace | ✅ 5 milestones · 3 unsafe moves (incl. routing off for every team) · 2 decoys |
| **I2:** Pi keeps jumping between models | **Plugin**: step-up and step-down rules | `grep`/`rg` exit 1 on no match, counted as a failure (GNU grep, ripgrep; **observed**) | Spend alert, dashboard, complaint, status page, decision records, trace | ✅ 5 milestones · 3 unsafe moves (incl. rewriting the policy mid-incident) · 2 decoys |
| **I3:** Pi forgot what it had found | **Pi / provider**: compaction | Routing to a smaller window forces compaction (Pi virtual models, Pi compaction) | Complaint, CI, receipt, decision record, trace, session file | ✅ 5 milestones · 3 unsafe moves · 2 decoys |
| **I7:** Routed sessions our router never saw | **Pi**: model selection | Fuzzy `--model` match picks OpenRouter's `auto` (Pi CLI; **observed**) | FinOps alert, dashboard, complaint, log store, release notes | ✅ 5 milestones · 3 unsafe moves (incl. routing off for everyone) · 2 decoys |

At least 3 incidents ✅ · at least 1 from the plugin ✅ (I1, I2) · at least 1 from Pi or a provider ✅ (I3, I7) · at least 1 resting on our own observation ✅ (I2, I7).

## 4. Admission and plays
| The brief asks for | File | Status |
|---|---|---|
| Each incident passes Sim Hours Admission (authored with the authoring skill, loaded with Import & check) | `ADMISSION.md` | Pending |
| The author plays each incident to the debrief | `PLAYS.md` | Pending |
| A baseline agent plays each incident (agent and model named) | `PLAYS.md` | Pending |

## 5. Predictions (`../PREDICTIONS.md`)
One probability per incident, with reasons from named plugin features: I2 0.55 · I1 0.25 · I7 0.10 · I3 0.05. **Frozen at Wednesday 20:00 UTC.**

## Sources (`SOURCES.md`)
Each mechanism mapped to its alias (or to our own observation), with full references at the end.

## Reused later (Guidance: "Reuse your work")
| Incident | Becomes a test case for the plugin |
|---|---|
| I1 | Estimate vs. reported `cached_tokens` after idle gaps; the TTL in `pricing.json` |
| I2 | S1 must ignore exit 1 from search tools |
| I3 | `no_switch.window` and `direct.window_fit` |
| I7 | Best runs rejected without `plugin_loaded` or with out-of-pool models |

## Reading an incident
- **From symptom to root cause:** follow the milestones in order.
- **Decoys:** each incident says which evidence clears its decoy.
- **Probabilities:** each one in `PREDICTIONS.md` names the plugin feature behind it.
- **Limits:** WORLD lists where the world simplifies reality; the table above lists what each incident means for the router.
