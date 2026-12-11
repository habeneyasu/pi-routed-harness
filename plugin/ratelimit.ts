/**
 * Request spacing for free-tier limits (SPEC §6.1, slice 5f).
 *
 * Google counts its free-tier limits per project per model: requests per minute, and input
 * tokens per minute (smoke-best-3 hit 250K). Pi stops on HTTP 429, so the limits must be
 * avoided, not retried. Before each request the router waits until the model is under both
 * limits for the last 60 s. The wait changes
 * nothing in the request (R5); it is written to the trace as `wait_ms`.
 */

const WINDOW_MS = 60_000;

export type Sleep = (ms: number, signal?: AbortSignal) => Promise<void>;

export const realSleep: Sleep = (ms, signal) =>
	new Promise((resolve, reject) => {
		if (signal?.aborted) return reject(signal.reason ?? new Error("aborted"));
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		const onAbort = () => {
			clearTimeout(timer);
			reject(signal?.reason ?? new Error("aborted"));
		};
		signal?.addEventListener("abort", onAbort, { once: true });
	});

export interface RateLimits {
	/** Most requests per model in any 60 s, by provider. */
	requests: Record<string, number>;
	/** Most input tokens per model in any 60 s, by provider (Google counts cached tokens too). */
	tokens?: Record<string, number>;
}

export class RateLimiter {
	private readonly sent = new Map<string, { t: number; tokens: number }[]>();
	private readonly limits: RateLimits;
	private readonly now: () => number;
	private readonly sleep: Sleep;

	/** A provider not listed is not spaced. */
	constructor(limits: RateLimits, now: () => number = () => Date.now(), sleep: Sleep = realSleep) {
		this.limits = limits;
		this.now = now;
		this.sleep = sleep;
	}

	/**
	 * Wait until `model` ("provider/id") may send a request of about `tokens` input tokens,
	 * record it, and return the milliseconds waited. A request larger than the whole token
	 * limit is let through once the window is empty, so it cannot wait forever.
	 */
	async acquire(model: string, tokens = 0, signal?: AbortSignal): Promise<number> {
		const provider = model.split("/")[0];
		const maxRequests = this.limits.requests[provider];
		const maxTokens = this.limits.tokens?.[provider];
		if (!maxRequests && !maxTokens) return 0;
		const start = this.now();
		for (;;) {
			const t = this.now();
			const recent = (this.sent.get(model) ?? []).filter((x) => x.t > t - WINDOW_MS);
			const used = recent.reduce((sum, x) => sum + x.tokens, 0);
			const requestsOk = !maxRequests || recent.length < maxRequests;
			const tokensOk = !maxTokens || recent.length === 0 || used + tokens <= maxTokens;
			if (requestsOk && tokensOk) {
				recent.push({ t, tokens });
				this.sent.set(model, recent);
				return t - start;
			}
			this.sent.set(model, recent);
			await this.sleep(recent[0].t + WINDOW_MS - t + 1, signal);
		}
	}
}
