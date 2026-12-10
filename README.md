# pi-routed-harness
An adaptive, cost-aware model-routing plugin for the Pi coding agent. Dynamically selects models and reasoning effort at call and sub-task levels, with policy-based controls, transparent routing decisions, cache-aware cost estimation, and evaluation on held-out SWE-rebench tasks to measure cost, latency, and task success.

## Status
Work in progress. The design is fixed in [SPEC.md](SPEC.md). The plugin itself is not built yet; `plugin/index.ts` is a placeholder that only records that it was loaded.

## Repository guide
| Path | Contents |
|---|---|
| [SPEC.md](SPEC.md) | What the plugin does, how each requirement is checked, the model pool, open questions |
| [PREDICTIONS.md](PREDICTIONS.md) | Probability that the plugin causes each interim incident this week |
| [interim/](interim/README.md) | The Week 1 interim: the Sim Hours world, four routing incidents, sources, admission and play records |
| `plugin/` | The Pi extension (TypeScript) |
| `harbor_adapter/` | `RoutedPi`, a Harbor agent that loads the plugin into each task container |
| `docker/` | A container for running Pi 1.8.0 in isolation, plus a run script |

## Platform
Pi `@earendil-works/pi-coding-agent` 1.8.0 · Harbor 0.28.0 · Docker. API keys are read from a local `.env` file, which is never committed.

## Model pool
All three models are Google Gemini models on the free API tier: `gemini-3.8-flash` (strong, configuration A), `gemini-3.5-flash-lite` (mid) and `gemini-2.5-flash-lite` (cheap, configuration B). Costs are reported at list prices and labelled; nothing is actually paid.

**Known deviations from the brief:** one provider instead of two, and configuration A is the strongest model in this pool rather than a frontier model. Both follow from running without a paid API. The reasons and their effect on the results are in [SPEC.md §3.1](SPEC.md).
