# Held-out tasks

**The program's shared list was not received** (KNOWN_GAPS G8). These ids are our own held-out set, fixed and committed **before any run on them**. RESULTS.md reports A, B and Best on these ids and nothing else.

```
swe-rebench/gammapy__gammapy-6409
swe-rebench/graphistry__pygraphistry-1277
swe-rebench/getmoto__moto-9727
```

**How they were chosen** (reproducible):
- Source: the 860 tasks of the Harbor dataset `swe-rebench/swe-rebench-leaderboard`, as names sorted alphabetically.
- Removed: every task whose name starts with one of our 7 tuning tasks (`traces/tuning/`). That leaves 847.
- Draw: `random.Random(20261212).sample(pool, 5)` in Python 3. The first 3 are used.
- Why 3: config A runs on OpenRouter's free tier, about 50 calls a day. One A task can use 40, so 3 ids already need about 3 days.

If the official list arrives, it replaces this one and all three configurations are run again on it.
