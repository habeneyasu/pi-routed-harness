# pi-routed-harness

A routing plugin for the [Pi](https://github.com/earendil-works/pi) coding agent. Before every LLM call it picks a model and reasoning effort. It prices each switch against the warm prompt cache, keeps the routing **policy** separate from the **engine** that suggests a model, and writes every decision to a trace with the rule that made it. It is evaluated on held-out SWE-rebench tasks against two pinned baselines.

| Read this | For |
|---|---|
| [RESULTS.md](RESULTS.md) | A, B and Best on the held-out tasks ([HELDOUT.md](HELDOUT.md)) |
| [DESIGN.md](DESIGN.md) | Engines, switch-cost model, what a switch loses, compaction, the next-call test |
| [POLICY.md](POLICY.md) | Every routing rule in plain words (policy file: [`plugin/policy.yaml`](plugin/policy.yaml), v1.5) |
| [CLAIMS.md](CLAIMS.md) · [FAILURES.md](FAILURES.md) · [KNOWN_GAPS.md](KNOWN_GAPS.md) · [PREDICTIONS.md](PREDICTIONS.md) | What we claim and how sure we are; what went wrong, known gaps, predictions scored |
| [MEMO.md](MEMO.md) | One page for a decision-maker |
| [SPEC.md](SPEC.md) | The full specification and change log |

## Platform (pinned)

Pi `@earendil-works/pi-coding-agent` **1.8.0** · Harbor **0.28.0** · Docker · Harbor agent adapter **`harbor_adapter.routed_pi:RoutedPi`**. Keys come from a local `.env` (`GEMINI_API_KEY`, `OPENROUTER_API_KEY`), which is never committed.

## Install the plugin into Pi 1.8.0 (one command)

```bash
npm install -g @earendil-works/pi-coding-agent@1.8.0 && (cd plugin && npm ci --ignore-scripts) && pi --extension ./plugin --model routed-harness/auto
```

This installs the pinned Pi and the plugin's one dependency (`yaml`), then starts Pi with the plugin loaded and the routed virtual model selected. Settings come from environment variables:
- `ROUTER_ENGINE=rules|jev` picks the engine.
- `ROUTER_PIN=<provider/id>` pins one model.
- `ROUTER_OFF=1` turns routing off.

Inside Pi:
- `/route [n]` explains the last *n* decisions in plain words: model, rule, engine advice, the cost of staying versus switching.
- `/route receipt` shows spend so far, and what the same tokens would cost pinned to A.
- `/route pin [provider/model]` sends every call to one model; `/route off` pins to A's model; `/route on` resumes routing.

At the end of each task the receipt is written to `receipt-<session>.json` next to the trace.

## Run a configuration through Harbor on a list of task ids (one command)

```bash
PYTHONPATH=. harbor run -d swe-rebench/swe-rebench-leaderboard --agent harbor_adapter.routed_pi:RoutedPi -m routed-harness/auto --ak engine=rules --ak max_turns=40 --agent-setup-timeout-multiplier 3 -n 1 --env-file .env --yes -o runs/heldout --job-name Best $(grep -oE '[A-Za-z0-9_.-]+__[A-Za-z0-9_.-]+-[0-9]+' HELDOUT.md | sort -u | sed 's|^|-i swe-rebench/|')
```

That command runs **Best**. For the baselines, swap the `--ak engine=rules` and `--job-name Best` parts:
- **A:** `--ak pin=openrouter/nvidia/nemotron-3-ultra-550b-a55b:free`, run **one task per job**, because OpenRouter's free tier allows about 50 calls a day and one task can use 40: `-o runs/heldout/A --job-name A-<task> -i swe-rebench/<task id>`
- **B:** `--ak pin=google/gemini-2.5-flash-lite --job-name B`

`-n 1` runs one task at a time; the task list comes from `HELDOUT.md`. The program's shared list never reached us, so `HELDOUT.md` holds 3 ids drawn at random with a recorded seed and committed before any run (KNOWN_GAPS G8). Then compute the figures and write each Best trial's `receipt.json`:

```bash
python3 scripts/results.py runs/heldout --heldout HELDOUT.md --write-receipts
```

This prints the RESULTS.md tables and writes `traces/heldout/<task>.jsonl`: each Best decision record with the task's outcome joined from the verifier.

## Model pool

| Tier | Model | Provider | Input / cached / output, $ per 1M tokens |
|---|---|---|---|
| strong (A) | Nemotron 3 Ultra `:free` | OpenRouter | 0.50 / 0.10 / 2.15 |
| mid | Gemini 3.5 Flash-Lite | Google | 0.30 / 0.03 / 2.50 |
| cheap (B) | Gemini 2.5 Flash-Lite | Google | 0.10 / 0.01 / 0.40 |

Two providers, both on free keys: **$0 actually paid**, all costs reported at these reference prices (Pi 1.8.0 catalog, checked 2026-12-11). A and B are 5.0× apart on input and 5.4× on output. The deviations from the brief are explained in [SPEC.md §3.1](SPEC.md):
- A is the strongest model in this free pool, not a frontier model.
- Requests are spaced to stay under free-tier limits.
- A and B run through the same adapter, pinned.
- OpenRouter's ~50 calls/day cap limits how many tasks A can run.

## Repository layout

| Path | What |
|---|---|
| `plugin/` | The Pi extension. **All our own code**, except as credited below. `index.ts` (Pi wiring), `router.ts`, `policy.ts` + `policy.yaml`, `cost.ts` + `pricing.json`, `engines/`, `signals.ts`, `ratelimit.ts`, `usage.ts`, `trace.ts`, `explain.ts` (`/route` and the receipt) |
| `harbor_adapter/routed_pi.py` | Our Harbor agent: extends Harbor's built-in Pi agent to upload the plugin, load it with `--extension`, forward both provider keys and the router settings |
| `tests/` | 90 offline tests (`node --test tests/*.test.ts`, Node ≥ 22.6) |
| `scripts/results.py` | RESULTS.md figures and Best receipts, from run files only |
| `runs/heldout/` | Harbor output for A, B and Best on the held-out ids (Best trials also hold `receipt.json`) |
| `traces/heldout/` | One JSONL record per Best decision on the held-out ids: engine inputs and output, policy rule, stay and switch estimates, reported usage, task outcome |
| `traces/tuning/` | Router traces and results of the tuning runs (evidence for FAILURES and CLAIMS; not in RESULTS) |
| `interim/` | The Week 1 interim: Sim Hours world and routing incidents |
| `docker/` | A container for running Pi 1.8.0 in isolation |

## Credits

- `plugin/engines/jev.ts` adapts the classifier call from Pi's example extension `examples/extensions/jev-router.ts` (Pi 1.8.0). The feature summary, call budget, reuse, timeout and fallback to `rules` are ours.
- `harbor_adapter/routed_pi.py` subclasses Harbor's `harbor.agents.installed.pi.Pi`. Only the install step, the CLI flags and the options are ours.
- No Pi source code is copied into this repository. Pi is installed from npm at run time.
