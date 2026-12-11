# Results

**Status: held-out runs pending.** This file reports A, B and Best on the ids in `HELDOUT.md` and nothing else. The table is generated, not typed, by:

```bash
python3 scripts/results.py runs/heldout --heldout HELDOUT.md --write-receipts
```

It computes every figure from Harbor's `result.json`, Pi's log (`agent/pi.txt`) and the router traces under `runs/heldout/<config>/`.
- **Costs** are reference costs from `plugin/pricing.json`. $0 was actually paid (free keys).
- **Median latency per call** is Pi's own duration per LLM call, which does not include the router's spacing waits.
- **Wall-clock per task** includes those waits.
- **A task that ended on HTTP 429** is marked as a rate-limit failure, not a model failure.
- **Held-out ids a configuration could not run** (OpenRouter's ~50 calls/day limit on A) are listed under Notes, not dropped.

Tuning runs are not reported here. They are in `traces/tuning/` and used only in [FAILURES.md](FAILURES.md) and [CLAIMS.md](CLAIMS.md).

## Where Best did worse than A

To be filled from the table above once the held-out runs exist.
