# Claims

Each claim gives its confidence (the probability we would put on it surviving an independent re-run) and the file that backs it. Held-out figures live in [RESULTS.md](RESULTS.md); the claims below that rest only on tuning runs say so.

| # | Claim | Confidence | Evidence |
|---|---|---|---|
| **C1** | The plugin loads in every Harbor task container and routes every call: each Best trial has a `plugin_loaded` line and one decision per LLM call | 0.95 | `traces/tuning/*/*/router-trace-*.jsonl` (5 trials started, 5 traces); `harbor_adapter/routed_pi.py` checks the upload at install time |
| **C2** | A routing decision takes effect at the very next LLM call | 0.9 | 135 of 135 assistant messages in the tuning runs, and 71 of 71 in the held-out Best runs, name the model the router chose for that call (check in FAILURES.md §1, I3). The one held-out switch (moto, call 22, mid→cheap) was answered by `gemini-2.5-flash-lite` on that same call (`traces/heldout/getmoto__moto-9727.jsonl`). One live switch is a small sample |
| **C3** | The plugin never changes Pi's context or requests (R5) | 0.9 | `plugin/index.ts` registers no `context`, `context_with_system` or `before_provider_request` handler; spacing only delays a request (`plugin/ratelimit.ts`) |
| **C4** | Free-tier spacing lets a long task finish without HTTP 429 | 0.7 | smoke-best-4: 38 calls, 17 waits, no 429. **Held-out:** 0 of 9 runs ended on 429; Best waited 193 s over 3 tasks. A daily quota can still end a run (G1) |
| **C5** | Best mostly behaves like "start on mid, stay there": 1 switch in 71 held-out calls, 0 in 135 tuning calls | 0.8 | `traces/heldout/` (one `step_down.clean_calls` on moto) and F7: 0 switches in 135 tuning calls; rules used are `floor.opening`, `no_switch.not_clean`, `no_switch.payback`, `stay.same_tier` (`traces/tuning/smoke-best-4/*/receipt.json`) |
| **C6** | Starting on `mid` instead of `cheap` prevents the "chat and quit" failure | 0.7 | F1: 3 of 7 cheap starts quit after one call in tuning. **Held-out:** B (cheap, pinned) quit after one call on 3 of 3 tasks; Best (mid start) used tools on 3 of 3 (8, 22, 41 calls) |
| **C7** | Reported cache hits are read correctly and priced at the cached rate | 0.85 | smoke-best-4 receipt: 486,393 cached of 599,556 input tokens (81.1%), priced at $0.03/M vs $0.30/M; `tests/usage.test.ts` on recorded Gemini usage |
| **C8** | The policy can be switched between engines without editing `policy.yaml` | 0.9 | `ROUTER_ENGINE` / `--ak engine=`; `tests/engines.test.ts`. Jev never ran live (G2) |
| **C9** | On the held-out tasks, Best passed the same task as A (1 of 3) at 71% lower reference cost per passed task ($0.1348 vs $0.4641), and was cheaper than A on every task | 0.6 (pass rates); 0.8 (cost per task) | RESULTS.md; `runs/heldout/`. Three tasks and one pass each: the pass rates cannot tell A and Best apart, so the confidence for "no loss in success" is low. The per-task cost gap (2.4×–8.7×) held on all 3 tasks |

**Weakest claim:** C9's "no loss in success" part: one pass per configuration on three tasks.

**What would lower these:** C1/C2 if any held-out Best trial shows an assistant message from a model the router did not choose; C4 if a held-out task ends on 429 despite spacing; C6 if `mid` also quits on held-out tasks.
