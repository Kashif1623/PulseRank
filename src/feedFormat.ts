// Display helpers for the Live Event Feed (pure, so they can be tested).
import type { ScanProgress } from "./feedScan";

/** "Dec 23, 14:05:09" (the year is added for another year). Local time unless a time zone is given. */
export function formatFeedTime(tsMs: number, opts: { timeZone?: string; nowMs?: number } = {}): string {
  const d = new Date(tsMs);
  const sameYear = new Date(opts.nowMs ?? Date.now()).getUTCFullYear() === d.getUTCFullYear();
  return d.toLocaleString("en-US", {
    month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }),
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false, timeZone: opts.timeZone,
  });
}

/** What to say about the history scan. Null once nothing is loading and everything is covered. */
export function feedStatusText(p: ScanProgress): string | null {
  const days = p.daysLoaded !== null ? Math.max(1, Math.round(p.daysLoaded)) : null;
  if (p.phase === "recent") return "Scanning recent blocks…";
  if (p.phase === "retrying") return "RPC is busy. Retrying shortly; loaded events stay visible.";
  if (p.phase === "backfill") return `Loaded the last ${days ?? "few"} days. Loading older history…`;
  return p.complete ? null : `Showing the last ${days ?? "few"} days of activity.`;
}
