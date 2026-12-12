# Memo: should we route Pi's model calls?

**Recommendation: yes, as a pilot. Turn routing on for one team for two weeks, with the $3 cost ceiling, and compare pass rates against today's single model.** On our held-out tasks, routing passed the same task the strong model passed, at **71% lower cost per passed task** ($0.13 vs $0.46 at list prices). It was cheaper on every task. The evidence is small: 3 tasks, 1 pass each. So we recommend a pilot, not a switch-over. [RESULTS.md](RESULTS.md) has every figure and the run files behind it.

**What it does.** Before each call the coding agent makes, the plugin picks the model that answers: cheap, mid-priced or strong. The rules sit in one readable file ([POLICY.md](POLICY.md)):
- Every task starts on the mid model.
- Sensitive code (`payments/`, `auth/`) always gets the strong model.
- Spending per task is capped.
- The plugin never edits what the agent sends. It only chooses where it goes.

**What routing saved and cost on these tasks** (reference prices; $0 paid on free keys):
- **Saved:**
  - All 3 tasks together cost $0.13 with routing, against $0.46 for the strong model alone.
  - Routing needed fewer calls: 22 instead of 41 on the task both passed.
  - The median task finished faster: 143 s against 261 s.
- **Cost:**
  - **The cheapest model alone is not an option.** It passed nothing, because it answered in chat instead of working, on all 3 tasks.
  - Routing's one model switch came on the task's last call, so the savings it was priced on never happened. It lost about $0.002.
  - On free API keys, routing waited 193 s across the 3 tasks to stay under Google's limits.
  - Its cache hit rate was lower: 75% against 87%.

**What an engineer will see.** Every call leaves one line in a trace: which model, which rule chose it, the estimated cost of staying versus switching, and what a switch gave up (reasoning, cache). Typing `/route` explains the last calls in plain words: which model, which rule chose it, and the cost of staying versus switching. At the end of each task a receipt shows the models used, the spend, the switches, and what the same tokens would have cost on the strong model alone.

**How to turn it off.** Type `/route off` (or `/route pin <model>`) to send every call to one model, and `/route on` to resume. Or start Pi with a fixed model instead of `routed-harness/auto`, or set `ROUTER_OFF=1`. The plugin keeps no state outside its trace files, so turning it off changes nothing else.
