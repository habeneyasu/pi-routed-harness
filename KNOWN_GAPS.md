# Known gaps

Everything we know the plugin, the runs or the documents do not do. Each gap gives its effect on the results. Numbers G1–G7 are cited from FAILURES.md and CLAIMS.md.

| # | Gap | Effect on the results |
|---|---|---|
| **G1** | 429 retry and provider failover (the 413/429/503 table in SPEC §6.1) are not built. Spacing prevents most 429s; a daily-quota 429 still ends a task | A task ended by 429 is counted as failed and marked "fail (429)" by `scripts/results.py`, not as a model failure |
| **G2** | The Jev engine is built and unit-tested but never run live (needs TypeSafe credentials) | Best runs the `rules` engine. The policy file does not change between engines (R2), but no live comparison exists |
| **G3** | Sub-task routing (R4, the `delegate` tool) is not built | Routing is per call only |
| **G4** | The `/route` command and the live receipt (R7) are not built in the plugin. `scripts/results.py --write-receipts` builds `receipt.json` for each Best trial from its trace instead | The engineer sees the receipt after the task, not during it |
| **G5** | OpenRouter's documented free limit is about 50 calls/day without credits. **We observed 164 Nemotron calls on 2026-12-11 UTC with no HTTP 429** (smoke-best-1 litellm 41; held-out A gammapy, moto, graphistry, 41 each; `runs/heldout/A/*/*/agent/pi.txt`). Since we cannot rely on the higher limit, A was still run one task per job | No A task was lost to the cap. The documented limit appears not to be enforced as stated on this account; we report this as an observation, not a guarantee |
| **G6** | Cache lifetime and minimum prefix for Nemotron are guesses (300 s, 1,024 tokens) | Switch-cost estimates involving `strong` may be off; every trace records reported usage next to the estimate |
| **G7** | Effort changes are treated as cache-breaking from provider docs; not measured | No effort-only switches happened in tuning, so the question "is changing effort cheaper than changing model?" is unanswered |
| **G8** | **The program's shared held-out list never reached us.** The brief says the program team shares one list by Friday; no list was in the brief or the announcements we received. `HELDOUT.md` is therefore our own draw: 3 SWE-rebench ids chosen at random with a recorded seed, excluding every tuning task, and committed before any run on them | Results are not comparable with other trainees' held-out results. They are still held out: the ids were fixed before any run, and no tuning used them. If the official list arrives, it replaces ours and the runs are repeated |
| **G9** | No sub-task routing, so no sub-task specs appear in the traces (R4, the `delegate` tool) | Context integrity can be shown only at call-level switch points |
| **G10** | `/route` is not a Pi command. The explanation of a decision is the trace record itself (rule, engine output, estimates, `lost`), and `receipt.json` is written after the task by `scripts/results.py --write-receipts` | The engineer cannot ask the plugin "why this model?" during a session |
| **G11** | Switch-cost estimates price a warm prefix as wholly cached and estimate its size from characters (F10) | Estimates drift from reported usage. The drift is explained in FAILURES F10 and measured per decision in the traces |
| **G12** | A and B run through `RoutedPi` pinned to one model, not Harbor's plain `pi` | Same model and effort per task as the brief asks; the only difference from plain Pi is request spacing under free-tier limits (SPEC §3.1) |
| **G13** | Config A is the strongest model in a free pool (Nemotron 3 Ultra), not a frontier model; $0 actually paid, costs at reference prices | Savings against A are smaller than against a frontier model |

