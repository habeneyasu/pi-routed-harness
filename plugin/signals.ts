/**
 * Warning signals from the run itself (SPEC R6).
 *
 * The tracker reads Pi's tool results and turns them into signal events, then sums them
 * into the score the policy uses to step up, and counts clean calls for stepping down.
 * No Pi imports and no I/O.
 *
 * Facts this relies on (Pi 1.8.0, dist/core/tools):
 * - bash returns isError with "Command exited with code N" for any non-zero exit;
 * - Pi's own grep tool returns "No matches found" as a normal result, not an error;
 * - edit takes { path, edits: [{ oldText, newText }] }.
 */

export type SignalKind = "failed_command" | "failing_tests" | "thrashing" | "no_progress";
export const SIGNAL_KINDS: readonly SignalKind[] = ["failed_command", "failing_tests", "thrashing", "no_progress"];

export interface SignalConfig {
	window_calls: number;
	thrash_edits: number;
	thrash_window_calls: number;
	no_progress_calls: number;
	weights: Record<SignalKind, number>;
}

export interface ToolEvent {
	/** Index of the LLM call whose response made this tool call. */
	call: number;
	toolName: string;
	args: unknown;
	isError: boolean;
	/** Text content of the tool result. */
	text: string;
}

export interface SignalEvent {
	call: number;
	kind: SignalKind;
	detail: string;
}

export interface SignalSummary {
	score: number;
	types: number;
	cleanCalls: number;
	/** Signals inside the window, for decision records. */
	recent: SignalEvent[];
}

// ---------------------------------------------------------------- command parsing

const WRAPPERS = new Set(["sudo", "env", "time", "command", "nice", "nohup", "exec"]);

/** The command whose exit status the shell reports: the last one in a chain, the last stage of a pipe. */
export function finalCommand(command: string): string[] {
	const segments = command.split(/&&|\|\||;|\n/).map((s) => s.trim()).filter(Boolean);
	const last = segments.at(-1) ?? "";
	const stage = last.split(/(?<!\|)\|(?!\|)/).at(-1)?.trim() ?? "";
	const tokens = stage.split(/\s+/).filter(Boolean);
	let i = 0;
	while (i < tokens.length) {
		const t = tokens[i];
		if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(t) || WRAPPERS.has(t)) i++;
		else if (t === "timeout") i += 2;
		else break;
	}
	return tokens.slice(i).map((t, k) => (k === 0 ? t.split("/").at(-1) ?? t : t));
}

const TEST_RUNNERS = /^(pytest|py\.test|jest|vitest|mocha|tox|nox|phpunit|rspec)$/;

export function isTestCommand(tokens: string[]): boolean {
	const [cmd, sub, third] = tokens;
	if (!cmd) return false;
	if (TEST_RUNNERS.test(cmd)) return true;
	if (/^python[\d.]*$/.test(cmd) && sub === "-m" && /^(pytest|unittest)$/.test(third ?? "")) return true;
	if (/^(go|cargo|dotnet|mix)$/.test(cmd) && sub === "test") return true;
	if (/^(npm|yarn|pnpm|bun)$/.test(cmd) && (sub === "test" || (sub === "run" && /^test/.test(third ?? "")))) return true;
	if (cmd === "make" && /^(test|check)$/.test(sub ?? "")) return true;
	return false;
}

/**
 * Exit codes that report a normal answer, not a failure:
 * search tools exit 1 for "no match", compare tools 1 for "different",
 * `test` 1 for "false", pytest 5 for "no tests collected".
 */
export function isBenignExit(tokens: string[], exitCode: number): boolean {
	const [cmd, sub] = tokens;
	if (!cmd) return false;
	if (exitCode === 1 && /^(grep|egrep|fgrep|rg|ag|ack|diff|cmp|test|\[|\[\[)$/.test(cmd)) return true;
	if (exitCode === 1 && cmd === "git" && (sub === "grep" || (sub === "diff" && tokens.some((t) => t === "--exit-code" || t === "--quiet")))) return true;
	if (exitCode === 5 && isTestCommand(tokens) && /pytest|py\.test|python/.test(cmd)) return true;
	return false;
}

/** Failed-test count reported by common runners, or undefined if the text has no test summary. */
export function failedTestCount(text: string): number | undefined {
	const patterns = [
		/(\d+) failed/, // pytest, vitest
		/Tests:\s+(\d+) failed/, // jest
		/(\d+) failing/, // mocha
		/FAILED \((?:failures|errors)=(\d+)/, // unittest
		/test result: FAILED\. \d+ passed; (\d+) failed/, // cargo
	];
	for (const re of patterns) {
		const m = text.match(re);
		if (m) return Number(m[1]);
	}
	if (/^--- FAIL/m.test(text) || /^FAIL\s/m.test(text)) return 1; // go test, jest per-file
	if (/\b\d+ passed\b|^ok\s/m.test(text) || /Tests:\s+\d+ passed/.test(text)) return 0;
	return undefined;
}

function exitCodeOf(text: string): number | undefined {
	const m = text.match(/Command exited with code (\d+)\s*$/);
	return m ? Number(m[1]) : undefined;
}

function argString(args: unknown, key: string): string | undefined {
	const v = (args as Record<string, unknown> | null)?.[key];
	return typeof v === "string" ? v : undefined;
}

// ---------------------------------------------------------------- tracker

export class SignalTracker {
	readonly events: SignalEvent[] = [];
	private edits = new Map<string, number[]>();
	private lastProgressCall = 0;
	private lastFailedTests: number | undefined;
	private lastNoProgressCall = Number.NEGATIVE_INFINITY;

	private readonly cfg: SignalConfig;

	constructor(cfg: SignalConfig) {
		this.cfg = cfg;
	}

	/** Record one finished tool call; returns the signals it raised. */
	recordTool(ev: ToolEvent): SignalEvent[] {
		const raised: SignalEvent[] = [];
		const emit = (kind: SignalKind, detail: string) => {
			const e = { call: ev.call, kind, detail };
			raised.push(e);
			this.events.push(e);
		};

		if (ev.toolName === "bash") {
			const command = argString(ev.args, "command") ?? "";
			const tokens = finalCommand(command);
			const failed = failedTestCount(ev.text);
			if (isTestCommand(tokens) || failed !== undefined) {
				const exit = exitCodeOf(ev.text);
				if (failed !== undefined && failed > 0) emit("failing_tests", `${failed} failing: ${command.slice(0, 80)}`);
				if (failed === 0 || (failed !== undefined && this.lastFailedTests !== undefined && failed < this.lastFailedTests)) {
					this.lastProgressCall = ev.call;
				}
				if (failed !== undefined) this.lastFailedTests = failed;
				else if (ev.isError && exit !== undefined && !isBenignExit(tokens, exit)) emit("failed_command", `${command.slice(0, 80)} → exit ${exit}`);
			} else if (ev.isError) {
				const exit = exitCodeOf(ev.text);
				if (exit === undefined || !isBenignExit(tokens, exit)) {
					emit("failed_command", `${command.slice(0, 80)} → ${exit === undefined ? "error" : `exit ${exit}`}`);
				}
			}
		} else if ((ev.toolName === "edit" || ev.toolName === "write") && !ev.isError) {
			this.lastProgressCall = ev.call;
			const path = argString(ev.args, "path");
			if (path && ev.toolName === "edit") {
				// The "same region" of SPEC R6 is approximated by the same file.
				const calls = (this.edits.get(path) ?? []).filter((c) => c > ev.call - this.cfg.thrash_window_calls);
				calls.push(ev.call);
				this.edits.set(path, calls);
				if (calls.length >= this.cfg.thrash_edits) emit("thrashing", `${path} edited ${calls.length}× in ${this.cfg.thrash_window_calls} calls`);
			}
		}
		return raised;
	}

	/** Call once after each LLM call's tools have finished; checks for lack of progress. */
	endCall(call: number): SignalEvent[] {
		const since = call - this.lastProgressCall;
		if (since >= this.cfg.no_progress_calls && call - this.lastNoProgressCall >= this.cfg.no_progress_calls) {
			this.lastNoProgressCall = call;
			const e: SignalEvent = { call, kind: "no_progress", detail: `${since} calls without a successful edit or test improvement` };
			this.events.push(e);
			return [e];
		}
		return [];
	}

	/** Score, kinds and clean-call count as of the given call. */
	summary(currentCall: number): SignalSummary {
		const recent = this.events.filter((e) => e.call > currentCall - this.cfg.window_calls && e.call <= currentCall);
		const score = recent.reduce((sum, e) => sum + this.cfg.weights[e.kind], 0);
		const types = new Set(recent.map((e) => e.kind)).size;
		const lastSignalCall = this.events.reduce((max, e) => (e.call <= currentCall ? Math.max(max, e.call) : max), 0);
		return { score, types, cleanCalls: currentCall - lastSignalCall, recent };
	}
}
