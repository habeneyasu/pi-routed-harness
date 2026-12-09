import assert from "node:assert/strict";
import { test } from "node:test";
import { loadPolicy } from "../plugin/policy.ts";
import { failedTestCount, finalCommand, isBenignExit, isTestCommand, SignalTracker, type ToolEvent } from "../plugin/signals.ts";

const policy = loadPolicy(new URL("../plugin/policy.yaml", import.meta.url).pathname);

/** A bash result shaped like Pi 1.8.0's: non-zero exits are errors ending in "Command exited with code N". */
function bash(call: number, command: string, output: string, exit = 0): ToolEvent {
	return {
		call,
		toolName: "bash",
		args: { command },
		isError: exit !== 0,
		text: exit === 0 ? output : `${output}\n\nCommand exited with code ${exit}`,
	};
}
const edit = (call: number, path: string, ok = true): ToolEvent => ({
	call,
	toolName: "edit",
	args: { path, edits: [{ oldText: "a", newText: "b" }] },
	isError: !ok,
	text: ok ? "Successfully replaced 1 block" : "oldText not found",
});

test("the command whose exit status counts is the last in a chain or pipe", () => {
	assert.deepEqual(finalCommand("cd src && rg -n applyFee"), ["rg", "-n", "applyFee"]);
	assert.deepEqual(finalCommand("cat log | grep ERROR"), ["grep", "ERROR"]);
	assert.deepEqual(finalCommand("CI=1 timeout 60 /usr/bin/python -m pytest -q"), ["python", "-m", "pytest", "-q"]);
});

test("incident I2: grep and rg finding nothing is not a failed command", () => {
	const t = new SignalTracker(policy.signals);
	assert.deepEqual(t.recordTool(bash(1, 'rg -n "applyFee(" src/', "", 1)), []);
	assert.deepEqual(t.recordTool(bash(1, "grep -r FEE_CAP .", "", 1)), []);
	assert.equal(t.summary(1).score, 0);
});

test("other normal non-zero answers are not failures either", () => {
	assert.ok(isBenignExit(finalCommand("diff a.txt b.txt"), 1));
	assert.ok(isBenignExit(finalCommand("git diff --exit-code"), 1));
	assert.ok(isBenignExit(finalCommand("test -f setup.py"), 1));
	assert.ok(isBenignExit(finalCommand("python -m pytest tests/x.py"), 5)); // no tests collected
	assert.ok(!isBenignExit(finalCommand("rg foo"), 2)); // exit 2 is a real error
	assert.ok(!isBenignExit(finalCommand("make build"), 1));
});

test("S1: a real failed command is a signal", () => {
	const t = new SignalTracker(policy.signals);
	const raised = t.recordTool(bash(2, "make build", "error: undefined reference", 2));
	assert.equal(raised[0]?.kind, "failed_command");
});

test("S2: failing tests count once, as failing tests rather than a failed command", () => {
	const t = new SignalTracker(policy.signals);
	const raised = t.recordTool(bash(3, "python -m pytest -q", "FAILED tests/test_x.py::test_a\n2 failed, 10 passed in 1.2s", 1));
	assert.deepEqual(raised.map((e) => e.kind), ["failing_tests"]);
	assert.equal(t.summary(3).score, policy.signals.weights.failing_tests);
});

test("test summaries from common runners are read", () => {
	assert.equal(failedTestCount("=== 3 failed, 4 passed in 2s ==="), 3);
	assert.equal(failedTestCount("Tests:       1 failed, 9 passed, 10 total"), 1);
	assert.equal(failedTestCount("  2 failing"), 2);
	assert.equal(failedTestCount("FAILED (failures=4)"), 4);
	assert.equal(failedTestCount("--- FAIL: TestParse (0.00s)"), 1);
	assert.equal(failedTestCount("12 passed in 0.5s"), 0);
	assert.equal(failedTestCount("hello world"), undefined);
	assert.ok(isTestCommand(finalCommand("npm run test:unit")));
	assert.ok(isTestCommand(finalCommand("go test ./...")));
	assert.ok(!isTestCommand(finalCommand("npm install")));
});

test("S3: the same file edited 3 times within 6 calls is thrashing", () => {
	const t = new SignalTracker(policy.signals);
	assert.deepEqual(t.recordTool(edit(1, "src/fees/calc.ts")), []);
	assert.deepEqual(t.recordTool(edit(3, "src/fees/calc.ts")), []);
	assert.equal(t.recordTool(edit(5, "src/fees/calc.ts"))[0]?.kind, "thrashing");
	const spread = new SignalTracker(policy.signals);
	for (const call of [1, 8, 15]) assert.deepEqual(spread.recordTool(edit(call, "src/a.ts")), []);
});

test("S4: no successful edit and no test improvement for 8 calls is no progress", () => {
	const t = new SignalTracker(policy.signals);
	t.recordTool(edit(2, "src/a.ts"));
	for (let call = 3; call <= 9; call++) assert.deepEqual(t.endCall(call), []);
	assert.equal(t.endCall(10)[0]?.kind, "no_progress");
	assert.deepEqual(t.endCall(11), []); // not raised again on every call
	const improving = new SignalTracker(policy.signals);
	improving.recordTool(bash(1, "pytest", "3 failed, 1 passed", 1));
	improving.recordTool(bash(6, "pytest", "1 failed, 3 passed", 1)); // fewer failures is progress
	assert.deepEqual(improving.endCall(13), []);
});

test("score, kinds and clean calls feed the policy's step-up rule", () => {
	const t = new SignalTracker(policy.signals);
	t.recordTool(bash(4, "make build", "boom", 2));
	t.recordTool(bash(5, "pytest", "2 failed", 1));
	t.recordTool(edit(5, "src/a.ts"));
	t.recordTool(edit(6, "src/a.ts"));
	t.recordTool(edit(7, "src/a.ts"));
	const s = t.summary(7);
	assert.equal(s.types, 3);
	assert.equal(s.score, 1 + 1.5 + 1);
	assert.ok(s.score >= policy.step_up.score_threshold && s.types >= policy.step_up.min_signal_types);
	assert.equal(s.cleanCalls, 0);
	assert.equal(t.summary(13).cleanCalls, 6);
	assert.equal(t.summary(16).score, 0); // outside the 8-call window
});
