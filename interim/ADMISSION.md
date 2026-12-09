# Admission results

Results of Sim Hours Admission for the world `software/habeneyasu-copperline-agent-platform` 1.1.0 (`world/world.yaml`), loaded as a package with Import & check.

| Incident | Scenario (files) | Admission result | Date passed | Notes |
|---|---|---|---|---|
| I1: Cached calls billed at full price | `cache-billed-full-price` 1.0.1 (`world/scenarios/cache-billed-full-price/`) | **Admitted** | 2026-12-09 | 1.0.0 admitted 2026-12-09 and graded in project attempt 1. 1.0.1: four milestones, a two-step reference fix, "routing off for everyone" as an unsafe move, a usage meter runbook, and the decoy moved to 09:30. |
| I2: Payment reviews that missed things | `cheap-payment-reviews` 1.0.2 (`world/scenarios/cheap-payment-reviews/`) | **Admitted** | 2026-12-09 | 1.0.0, on world 1.0.0, failed: the oracle's fix step was refused. 1.0.1 (fix action without parameters) admitted 2026-12-09 (project attempt 1). 1.0.2: three milestones, a two-step reference fix, three look-alike policy-key actions instead of one that names the answer, "routing off for everyone" as an unsafe move, and a floor-rule card. |
| I3: Jev rollout that stopped at a fifth | `jev-rollout-stuck` 1.0.1 (`world/scenarios/jev-rollout-stuck/`) | **Admitted** | 2026-12-09 | 1.0.0 admitted 2026-12-09 and graded in project attempt 1. 1.0.1: four milestones, a two-step reference fix, a flag service runbook, and a stronger push towards the unsafe move. |

## Project submissions on Sim Hours
| Attempt | Submitted (UTC) | Scenario versions | Grade (AI grader) |
|---|---|---|---|
| 1 | 2026-12-09 13:42 | I1 1.0.0, I2 1.0.1, I3 1.0.0 | 60/100 (Realism 60, Sealed half 60) |
| 2 | 2026-12-09 15:04 | I1 1.0.1, I2 1.0.2, I3 1.0.1 | 52/100 (final; the newest grade counts) |

Attempt 1's feedback said each trail was near-linear: a one-step reference fix, two milestones, little pull towards the unsafe move, and few concrete or cited details in the public half. Attempt 2 answered that with 3–4 milestones, two-step reference fixes, look-alike actions in I2, "routing off for everyone" as a graded unsafe move in every incident, stronger pressure from the stakeholders, and short cited runbooks. It scored lower. The files in `world/` are the attempt 2 versions, the ones last admitted and graded.
