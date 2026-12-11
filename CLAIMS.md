# Claims

Each claim gives its confidence (the probability we would put on it surviving an independent re-run) and the file that backs it. Held-out figures live in [RESULTS.md](RESULTS.md); the claims below that rest only on tuning runs say so.

| # | Claim | Confidence | Evidence |
|---|---|---|---|
| **C1** | The plugin loads in every Harbor task container and routes every call: each Best trial has a `plugin_loaded` line and one decision per LLM call | 0.95 | `traces/tuning/*/*/router-trace-*.jsonl` (5 trials started, 5 traces); `harbor_adapter/routed_pi.py` checks the upload at install time |
| **C2** | A routing decision takes effect at the very next LLM call | 0.9 | 135 of 135 assistant messages in the tuning runs name the model the router chose for that call (check in FAILURES.md §1, I3). **Limit:** no mid-task switch happened (F7), so this shows "the routed model answers", not "a switch lands on the next call"; the switch path is covered only by `tests/router.test.ts` |
| **C3** | The plugin never changes Pi's context or requests (R5) | 0.9 | `plugin/index.ts` registers no `context`, `context_with_system` or `before_provider_request` handler; spacing only delays a request (`plugin/ratelimit.ts`) |
| **C4** | Free-tier spacing lets a long task finish without HTTP 429 | 0.7 | smoke-best-4: 38 calls, 17 waits (83 s total), no 429, normal stop. One task only; a daily quota can still end a run (G1) |
| **C5** | On tasks like the tuning set, Best behaves like "start on mid, stay there": no switch fired | 0.8 | F7: 0 switches in 135 calls; rules used are `floor.opening`, `no_switch.not_clean`, `no_switch.payback`, `stay.same_tier` (`traces/tuning/smoke-best-4/*/receipt.json`) |
| **C6** | Starting on `mid` instead of `cheap` prevents the "chat and quit" failure | 0.6 | F1: 3 of 7 cheap starts quit after one call; 3 of 3 mid starts on the same copier task used tools (13, 25, 37 calls). One task, three runs: a small sample |
| **C7** | Reported cache hits are read correctly and priced at the cached rate | 0.85 | smoke-best-4 receipt: 486,393 cached of 599,556 input tokens (81.1%), priced at $0.03/M vs $0.30/M; `tests/usage.test.ts` on recorded Gemini usage |
| **C8** | The policy can be switched between engines without editing `policy.yaml` | 0.9 | `ROUTER_ENGINE` / `--ak engine=`; `tests/engines.test.ts`. Jev never ran live (G2) |
| **C9** | Best is cheaper per passed task than A | see RESULTS.md | Decided only by the held-out runs. Prior from pricing: `mid` costs 0.6× A's input price and 1.16× its output price (`plugin/pricing.json`), and Best spent $0.053 reference on one 38-call task. Whether it saves money depends on pass rates, which the tuning runs cannot tell |

**What would lower these:** C1/C2 if any held-out Best trial shows an assistant message from a model the router did not choose; C4 if a held-out task ends on 429 despite spacing; C6 if `mid` also quits on held-out tasks.
