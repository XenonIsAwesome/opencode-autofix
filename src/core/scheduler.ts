// Adaptive poll cadence and backoff (spec section 7).
export interface PollConfig { fastSeconds: number; idleSeconds: number; maxBackoffSeconds: number }
export const DEFAULT_POLL: PollConfig = { fastSeconds: 10, idleSeconds: 60, maxBackoffSeconds: 300 };
export const MIN_INTERVAL_SECONDS = 5;

export interface PollContext {
  pipelineActive: boolean;
  msSinceLastEvent: number;
  noMr: boolean;
  consecutiveErrors: number;
  retryAfterSeconds?: number;
}

/** Returns the delay in ms before the next poll. `rand` in [0,1) is injectable for tests. */
export function nextDelayMs(ctx: PollContext, cfg: PollConfig = DEFAULT_POLL, rand: () => number = Math.random): number {
  let sec: number;
  if (ctx.consecutiveErrors > 0 || ctx.retryAfterSeconds) {
    const backoff = Math.min(cfg.maxBackoffSeconds, cfg.fastSeconds * 2 ** Math.max(0, ctx.consecutiveErrors - 1));
    sec = Math.max(ctx.retryAfterSeconds ?? 0, ctx.consecutiveErrors > 0 ? backoff : 0);
    sec = Math.min(sec, Math.max(cfg.maxBackoffSeconds, ctx.retryAfterSeconds ?? 0));
  } else if (ctx.noMr) sec = cfg.idleSeconds;
  else if (ctx.pipelineActive || ctx.msSinceLastEvent < 120_000) sec = cfg.fastSeconds;
  else sec = cfg.idleSeconds;
  sec = Math.max(sec, MIN_INTERVAL_SECONDS);
  return Math.round(sec * 1000 * (1 + rand() * 0.1));
}
