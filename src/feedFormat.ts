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

/** What the empty feed says. "Scanning" is shown only while a scan is really running, and the RPC being slow is said plainly. */
export function emptyFeedText(p: ScanProgress, slow: boolean): { title: string; sub: string } {
  if (p.phase === "recent") return { title: "Scanning recent blocks…", sub: slow ? "The RPC is slow right now. Nothing is lost; events appear as they load." : "Newest blocks first, ready in seconds" };
  if (p.phase === "retrying") return { title: "RPC is busy, retrying…", sub: "Nothing is lost: the scan resumes where it stopped" };
  return { title: "Watching for live on-chain events…", sub: "Events appear here as they are confirmed on Arc Mainnet" };
}
