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
Two providers, both free: Nemotron 3 Ultra through OpenRouter's `:free` endpoint (strong, configuration A), and Gemini `gemini-3.5-flash-lite` (mid) and `gemini-2.5-flash-lite` (cheap, configuration B) through Google's free tier. A and B are 5.0× apart in price on input and 5.4× on output (Pi 1.8.0 prices, checked 2026-12-11). Actual spend is $0; costs are reported at reference prices and labelled.

**Known deviations from the brief:** configuration A is the strongest model in this pool rather than a frontier model, and OpenRouter's free limit (about 50 requests a day) may cap how many held-out tasks A can run. Both follow from the $0 rule. The reasons and their effect on the results are in [SPEC.md §3.1](SPEC.md).
