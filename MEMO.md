# Memo: should we route Pi's model calls?

**Recommendation: not yet for the whole team. Run a two-week pilot with routing on and the cost ceiling set.** The plugin works, is safe to turn off, and its decisions are fully traceable. On our evidence so far, it mostly saves money by *starting* tasks on a mid-priced model. It does not yet switch models mid-task. Whether that saving survives at equal success rates is what [RESULTS.md](RESULTS.md) measures on the shared held-out tasks.

**What it does.** Before every call the AI coding agent makes, the plugin picks which model answers: a cheap, a mid-priced or a strong model. The rules sit in one readable file ([POLICY.md](POLICY.md)). Sensitive code (`payments/`, `auth/`) always gets the strong model, and spending per task is capped at $3. It never edits what the agent sends. It only chooses where it goes.

**Savings and costs.**
- The mid model costs 40% less than the strong model on input, and its cache reads cost 70% less.
- One 38-call tuning task cost **$0.053** at list prices. 81% of its input was served from cache at a tenth of the price.
- Every switch is priced before it happens. Moving *up* to a stronger model throws away the warm cache, so it costs about 50× more than staying. The router therefore moves up only when the run shows trouble.
- **Costs:**
  - Pass rates could fall if cheaper models fail more often. The held-out results answer this, and they are the number to watch.
  - On free API keys, requests must be spaced, which made tasks slower (83 seconds of waiting in a 4.6-minute task).

**What an engineer sees.** Every call leaves one line in a trace: which model, why (the rule name), what it cost, and what a switch gave up. After each task, a receipt shows the models used, spend and switches. A live `/route` command is not built yet.

**What went wrong, honestly.** The cheapest model sometimes "chatted" instead of working, so the plugin now starts every task on the mid model. Free-tier rate limits stopped early runs, and the plugin now paces itself. In our tuning runs the router never needed to switch mid-task. Details: [FAILURES.md](FAILURES.md).

**How to turn it off.** Run Pi with a fixed model instead of `routed-harness/auto`, or set `ROUTER_OFF=1`, which pins one model. Nothing else changes: the plugin keeps no state outside its trace files.
