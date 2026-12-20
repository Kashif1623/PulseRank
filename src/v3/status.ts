/**
 * Pure helpers for the V3 agent status. No chain access and no clock, so they are easy to test.
 *
 * The contract returns the agent's streams in pages (newest first). Anyone may create proposals for any agent,
 * so one page is never the whole story: callers read pages until `nextEnd` is 0 and merge them with
 * mergeOverviewPages, which follows the rules documented on PulseStreamViews.AgentOverview.
 */
import { keccak256, toBytes } from "viem";

export type Liveness = "idle" | "alive" | "dueSoon" | "atRisk" | "timedOut";

/** Index in this list is the enum value returned by the contract. */
export const LIVENESS_BY_INDEX: readonly Liveness[] = ["idle", "alive", "dueSoon", "atRisk", "timedOut"];

export interface OverviewPage {
  liveness: number;
  lastHeartbeatAt: bigint;
  nextDeadline: bigint;
  runningStreams: bigint;
  pausedStreams: bigint;
  awaitingSettlement: bigint;
  taskStreams: bigint;
  totalStreams: bigint;
  scanned: bigint;
  nextEnd: bigint;
}

export interface MergedOverview {
  liveness: Liveness;
  /** Unix seconds, 0 when the agent has no running stream. */
  lastHeartbeatAt: number;
  /** Unix seconds: the earliest heartbeat deadline among running streams, 0 when none. */
  nextDeadline: number;
  running: number;
  paused: number;
  awaitingSettlement: number;
  taskStreams: number;
  totalStreams: number;
  scanned: number;
  /** True when every stream of the agent was read. False means the numbers cover only part of the history. */
  complete: boolean;
}

export function mergeOverviewPages(pages: OverviewPage[]): MergedOverview {
  let worst = 0;
  let last = 0n;
  let deadline = 0n;
  let running = 0n, paused = 0n, awaiting = 0n, tasks = 0n, scanned = 0n, total = 0n;
  for (const p of pages) {
    if (p.liveness > worst) worst = p.liveness;
    if (p.lastHeartbeatAt > last) last = p.lastHeartbeatAt;
    if (p.nextDeadline !== 0n && (deadline === 0n || p.nextDeadline < deadline)) deadline = p.nextDeadline;
    running += p.runningStreams; paused += p.pausedStreams; awaiting += p.awaitingSettlement;
    tasks += p.taskStreams; scanned += p.scanned;
    total = p.totalStreams; // a global value repeated on every page: keep it once, never sum it
  }
  const lastPage = pages[pages.length - 1];
  return {
    liveness: LIVENESS_BY_INDEX[worst] ?? "idle",
    lastHeartbeatAt: Number(last), nextDeadline: Number(deadline),
    running: Number(running), paused: Number(paused), awaitingSettlement: Number(awaiting), taskStreams: Number(tasks),
    totalStreams: Number(total), scanned: Number(scanned),
    complete: pages.length > 0 && lastPage.nextEnd === 0n,
  };
}

/** The statusHash the core puts in HeartbeatSent for the heartbeat recorded by the activation transaction. */
export const INITIAL_HEARTBEAT_MARKER = keccak256(toBytes("pulserank.heartbeat.initial"));

export function heartbeatKind(statusHash: string): "initial" | "regular" {
  return statusHash.toLowerCase() === INITIAL_HEARTBEAT_MARKER.toLowerCase() ? "initial" : "regular";
}

export interface LivenessView {
  label: string;
  tone: "good" | "warn" | "bad" | "muted";
  hint: string;
}

export function describeLiveness(l: Liveness): LivenessView {
  switch (l) {
    case "alive": return { label: "Alive", tone: "good", hint: "Every running stream is within its heartbeat interval." };
    case "dueSoon": return { label: "Heartbeat due soon", tone: "warn", hint: "A heartbeat is about to be due on a running stream." };
    case "atRisk": return { label: "At risk", tone: "bad", hint: "A heartbeat is overdue. The stream can still be rescued before the grace period ends." };
    case "timedOut": return { label: "Timed out", tone: "bad", hint: "A running stream missed its heartbeat deadline and can be ended by anyone." };
    default: return { label: "Idle", tone: "muted", hint: "No running stream right now." };
  }
}

/** "5 min ago" style text from two unix-second values; the caller supplies "now" so this stays pure. */
export function agoText(thenSec: number, nowSec: number): string {
  if (thenSec <= 0) return "never";
  const d = Math.max(0, nowSec - thenSec);
  if (d < 90) return `${d}s ago`;
  if (d < 5400) return `${Math.round(d / 60)} min ago`;
  if (d < 172800) return `${Math.round(d / 3600)} h ago`;
  return `${Math.round(d / 86400)} d ago`;
}
