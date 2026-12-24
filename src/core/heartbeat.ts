/**
 * Heartbeat timing math shared by the app (uptime badge, presets) and the heartbeat runner script.
 * Pure functions only: no React, no chain access, so both sides always agree.
 *
 * Rules (PulseStreamV2): the agent may send a heartbeat once `interval` seconds have passed since the
 * last one, and anyone may end the stream once `interval + grace` seconds have passed.
 */

export interface HeartbeatTiming { interval: number; grace: number }

/** Fallback windows if the on-chain mode config cannot be read. The chain is the source of truth. */
export const DEFAULT_MODE_TIMING: Record<number, HeartbeatTiming> = {
  1: { interval: 300, grace: 600 },
  2: { interval: 1800, grace: 1800 },
  3: { interval: 3600, grace: 7200 },
};

export type HeartbeatRisk = "ok" | "warn" | "critical" | "timedout";

export interface HeartbeatStatus {
  risk: HeartbeatRisk;
  /** Seconds until a heartbeat may be sent (0 when it can be sent now). */
  secsToDue: number;
  /** Seconds until the stream can be ended by anyone (0 once timed out). */
  secsToDeadline: number;
  canSendNow: boolean;
}

/** Green below 50% of the timeout window, amber to 85%, red until the deadline, then timed out. */
export function heartbeatStatus(nowSec: number, lastHeartbeat: number, t: HeartbeatTiming): HeartbeatStatus {
  const window = t.interval + t.grace;
  const elapsed = Math.max(0, nowSec - lastHeartbeat);
  const frac = window > 0 ? elapsed / window : 1;
  const risk: HeartbeatRisk = elapsed > window ? "timedout" : frac >= 0.85 ? "critical" : frac >= 0.5 ? "warn" : "ok";
  return {
    risk,
    secsToDue: Math.max(0, lastHeartbeat + t.interval - nowSec),
    secsToDeadline: Math.max(0, lastHeartbeat + window - nowSec),
    canSendNow: elapsed >= t.interval,
  };
}

/** "3m 20s", "1h 05m", "45s". */
export function formatSecs(secs: number): string {
  const s = Math.max(0, Math.floor(secs));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}m`;
}

/** "5m", "30m", "1h", "1h 30m": short enough to stay on one line in a narrow card. */
export function compactSecs(secs: number): string {
  const s = Math.max(0, Math.floor(secs));
  if (s < 60) return `${s}s`;
  if (s < 3600) { const m = Math.floor(s / 60), r = s % 60; return r ? `${m}m ${r}s` : `${m}m`; }
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return m ? `${h}h ${m}m` : `${h}h`;
}

/** "5m / 10m" style label for a heartbeat mode: how often, and the grace after it. */
export function modeWindowLabel(interval: number, grace: number): string {
  return `${compactSecs(interval)} / ${compactSecs(grace)}`;
}

/** Heartbeats a stream can hold at most, if the agent pings exactly once per interval. */
export function expectedHeartbeats(durationSecs: number, interval: number): number {
  return interval > 0 ? Math.floor(durationSecs / interval) : 0;
}

/** PulseScoreV2 only awards +1 while at least this much of the stream is still unearned (1 USDC). */
export const MIN_LOCKED_FOR_SCORE = 1_000_000n;

/**
 * Best-case number of heartbeats that add +1 to the score for a stream of `totalAmount` USDC base
 * units: a heartbeat at time t scores while totalAmount * (1 - t / duration) >= 1 USDC, i.e.
 * t <= duration * (totalAmount - 1 USDC) / totalAmount. Real pings drift a little later, so the
 * actual count is usually one lower.
 */
export function scoringHeartbeats(totalAmount: bigint, durationSecs: number, interval: number): number {
  if (totalAmount <= MIN_LOCKED_FOR_SCORE || durationSecs <= 0 || interval <= 0) return 0;
  const windowSecs = (BigInt(durationSecs) * (totalAmount - MIN_LOCKED_FOR_SCORE)) / totalAmount;
  return Math.min(Number(windowSecs / BigInt(interval)), expectedHeartbeats(durationSecs, interval));
}

/**
 * Number of heartbeats in a row, counting back from the newest one, that arrived inside the timeout
 * window (interval + grace) of the previous heartbeat (or of the stream start for the first one).
 * `heartbeatTsSec` is the list of heartbeat times in seconds, any order.
 */
export function onTimeStreak(heartbeatTsSec: number[], startSec: number, t: HeartbeatTiming): number {
  const ts = [...heartbeatTsSec].filter(x => x > 0).sort((a, b) => a - b);
  let streak = 0;
  for (let i = ts.length - 1; i >= 0; i--) {
    const prev = i === 0 ? startSec : ts[i - 1];
    if (prev <= 0 || ts[i] - prev > t.interval + t.grace) break;
    streak++;
  }
  return streak;
}

/**
 * True when heartbeats land almost exactly one interval apart, which is how a script behaves and
 * how a person does not. Needs at least 4 gaps, and at least 80% of them within `toleranceSecs`
 * after the minimum allowed spacing. A signal only, a person could imitate it.
 */
export function looksAutomated(heartbeatTsSec: number[], t: HeartbeatTiming, toleranceSecs = 45): boolean {
  const ts = [...heartbeatTsSec].filter(x => x > 0).sort((a, b) => a - b);
  if (ts.length < 5) return false;
  let tight = 0;
  for (let i = 1; i < ts.length; i++) {
    const gap = ts[i] - ts[i - 1];
    if (gap >= t.interval && gap <= t.interval + toleranceSecs) tight++;
  }
  return tight / (ts.length - 1) >= 0.8;
}
