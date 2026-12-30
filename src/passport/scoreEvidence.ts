// "Score evidence": the facts behind a passport's score, worked out from data that was really read, and nothing else.
//   - sample size: how many completed jobs the passport counts;
//   - disputes: what the score module recorded, plus streams that ended early or were cancelled (kept apart from disputes);
//   - response time: only when someone pressed "Run live check" and the endpoint answered;
//   - recency: the newest real timestamp (a heartbeat, a stream, or the registration).
// It is pure: it reads no network, no clock (the caller passes `now`), and it never invents a number. Anything unknown stays
// null / "Not checked" / "No onchain activity yet", so a screen built on it cannot show a made-up figure.
import { STATUS, computeVerifiedWork, describeScore, type PassportRow, type ScoreInput, type ScoreState } from "./compute";
import type { LiveCheck } from "./health";

export const EARLY_SAMPLE_MAX = 4;       // 1 to 4 completed jobs is an early sample; 5 or more is established

export interface EvidenceInput {
  /** The passport snapshot: the score module's numbers and when the agent registered. */
  snapshot: ScoreInput & { registeredAt: bigint };
  /** The agent's stream rows as read from the chain. */
  rows: readonly PassportRow[];
  /** False when only the newest streams were read, so the job count is "at least". Default true. */
  complete?: boolean;
  /** The live status summary read from the chain: its newest heartbeat time (unix seconds, 0 when none). */
  liveness?: { lastHeartbeatAt: number } | null;
  /** The result of a live endpoint check, only if the person ran one. */
  healthCheck?: LiveCheck | null;
  /** False for a contract that has no dispute counters (an older contract): the answer is then "Not tracked on this contract". Default true. */
  disputesTracked?: boolean;
  /** Current time in unix seconds. */
  now: number;
  /** Smallest stream that counts as a job (default: the passport's own rule). */
  minVerified?: bigint;
}

export interface DisputeEvidence {
  tracked: boolean;
  /** Disputes the score module recorded (won plus lost). null when the contract does not track them. */
  total: number | null;
  won: number | null;
  lost: number | null;
  /** Streams that ended by a reclaim or a timeout. Not disputes, shown beside them. */
  endedEarly: number;
  /** Proposals cancelled before the agent started. Not disputes either. */
  cancelledProposals: number;
  /** Failed streams the score module recorded. */
  failedStreams: number;
  label: string;
}

export type ActiveSource = "heartbeat" | "stream" | "registration";

export interface ScoreEvidence {
  /** Jobs the passport counts as completed work (the same rule as "Completed jobs" on the page). */
  completedJobs: number;
  sampleLabel: string;
  /** Completed streams that exist but are not counted (self-funded, settled early, or below the minimum size). */
  completedNotCounted: number;
  /** True when not every stream was read: completedJobs is then a minimum. */
  partial: boolean;
  disputes: DisputeEvidence;
  responseTimeMs: number | null;
  responseTimeLabel: string;
  lastActiveAt: number | null;
  lastActiveSource: ActiveSource | null;
  recencyLabel: string;
  /** The score exactly as the passport describes it; evidence never changes it. */
  scoreState: ScoreState;
}

const toCount = (b: bigint): number => (b <= 0n ? 0 : b > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : Number(b));
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

export function sampleLabel(completed: number): string {
  if (completed <= 0) return "No completed jobs yet";
  return completed <= EARLY_SAMPLE_MAX ? `Early sample (${completed} completed)` : `Established (${completed} completed)`;
}

/** "just now", "5m ago", "3h ago", "2d ago", "2mo ago", "1y ago". A time in the future (a skewed clock) reads as "just now". */
export function formatAgo(thenSec: number, nowSec: number): string {
  const d = Math.max(0, Math.floor(nowSec - thenSec));
  if (d < 60) return "just now";
  if (d < 3_600) return `${Math.floor(d / 60)}m ago`;
  if (d < 86_400) return `${Math.floor(d / 3_600)}h ago`;
  if (d < 30 * 86_400) return `${Math.floor(d / 86_400)}d ago`;
  if (d < 365 * 86_400) return `${Math.floor(d / (30 * 86_400))}mo ago`;
  return `${Math.floor(d / (365 * 86_400))}y ago`;
}

function disputeEvidence(i: EvidenceInput): DisputeEvidence {
  const endedEarly = i.rows.filter((r) => r.status === STATUS.Reclaimed).length;
  const cancelledProposals = i.rows.filter((r) => r.status === STATUS.Cancelled).length;
  const failedStreams = toCount(i.snapshot.stats.failedStreams);
  if (i.disputesTracked === false) {
    return { tracked: false, total: null, won: null, lost: null, endedEarly, cancelledProposals, failedStreams, label: "Not tracked on this contract" };
  }
  const won = toCount(i.snapshot.stats.disputesWon), lost = toCount(i.snapshot.stats.disputesLost), total = won + lost;
  const parts: string[] = [];
  parts.push(total > 0 ? `${plural(total, "dispute", "disputes")}: ${won} won, ${lost} lost` : "No disputes recorded");
  if (endedEarly > 0) parts.push(`${endedEarly} ended early (reclaim or timeout)`);
  if (cancelledProposals > 0) parts.push(`${plural(cancelledProposals, "proposal", "proposals")} cancelled before starting`);
  if (failedStreams > 0) parts.push(`${plural(failedStreams, "failed stream", "failed streams")} recorded by the score module`);
  return { tracked: true, total, won, lost, endedEarly, cancelledProposals, failedStreams, label: parts.join(" · ") };
}

function responseTime(check: LiveCheck | null | undefined): { ms: number | null; label: string } {
  if (!check) return { ms: null, label: "Not checked" };
  if (check.state === "unreachable") return { ms: null, label: "Unreachable / CORS blocked — verify directly" };
  if (!Number.isFinite(check.ms) || check.ms < 0) return { ms: null, label: "Not checked" };
  const ms = Math.round(check.ms);
  return { ms, label: `${ms} ms` };
}

function recency(i: EvidenceInput): { at: number | null; source: ActiveSource | null; label: string } {
  const candidates: { at: number; source: ActiveSource }[] = [];
  const hb = i.liveness?.lastHeartbeatAt ?? 0;
  if (Number.isFinite(hb) && hb > 0) candidates.push({ at: hb, source: "heartbeat" });
  for (const r of i.rows) {
    // Only streams that really started: not waiting proposals and not cancelled ones (those are the funder's actions, not the agent's).
    if (r.status === STATUS.Proposed || r.status === STATUS.Cancelled) continue;
    if (r.startTime > 0n) candidates.push({ at: Number(r.startTime), source: "stream" });
    if ((r.status === STATUS.Completed || r.status === STATUS.Reclaimed) && r.settledAt > 0n) candidates.push({ at: Number(r.settledAt), source: "stream" });
  }
  const reg = Number(i.snapshot.registeredAt);
  if (reg > 0) candidates.push({ at: reg, source: "registration" });
  if (candidates.length === 0) return { at: null, source: null, label: "No onchain activity yet" };
  const order: Record<ActiveSource, number> = { heartbeat: 0, stream: 1, registration: 2 };
  const best = candidates.sort((a, b) => b.at - a.at || order[a.source] - order[b.source])[0];
  const ago = formatAgo(best.at, i.now);
  return { at: best.at, source: best.source, label: best.source === "registration" ? `Registered ${ago}, no streams yet` : `Active ${ago}` };
}

export function computeScoreEvidence(i: EvidenceInput): ScoreEvidence {
  const work = computeVerifiedWork([...i.rows], i.minVerified);
  const completedStreams = i.rows.filter((r) => r.status === STATUS.Completed).length;
  const rt = responseTime(i.healthCheck);
  const rec = recency(i);
  return {
    completedJobs: work.verifiedStreams,
    sampleLabel: sampleLabel(work.verifiedStreams),
    completedNotCounted: Math.max(0, completedStreams - work.verifiedStreams),
    partial: i.complete === false,
    disputes: disputeEvidence(i),
    responseTimeMs: rt.ms,
    responseTimeLabel: rt.label,
    lastActiveAt: rec.at,
    lastActiveSource: rec.source,
    recencyLabel: rec.label,
    scoreState: describeScore(i.snapshot),
  };
}

// ── Dispute resolution time ─────────────────────────────────────────────────────────────────────────────────────────
// Pure and informational: it never touches the score. The caller passes only disputes whose opening time was really read
// from the chain; a dispute that is still open has `resolvedAt: null`. Nothing here invents a time or a dispute.
export interface DisputeRecord {
  /** Unix seconds when the dispute was opened (block time of the opening event). */
  openedAt: number;
  /** Unix seconds when it was resolved, or null while it is still open. */
  resolvedAt: number | null;
}

export interface DisputeTiming {
  /** Valid disputes counted (resolved or not). */
  total: number;
  resolved: number;
  open: number;
  /** Records dropped because their times were unreadable or out of order (resolved before it opened). Never counted above. */
  skipped: number;
  /** Median seconds from opening to resolution over the resolved disputes; null when none is resolved. Even counts average the two middle values, rounded down. */
  medianSecs: number | null;
  /** Longest opening-to-resolution time in seconds; null when none is resolved. */
  slowestSecs: number | null;
  label: string;
}

/** "45s", "12m", "2h 5m", "3h", "1d 4h", "2d". Whole units, rounded down. */
export function formatDuration(secs: number): string {
  const s = Math.max(0, Math.floor(secs));
  if (s < 60) return `${s}s`;
  if (s < 3_600) return `${Math.floor(s / 60)}m`;
  const pair = (big: number, bigUnit: string, rem: number, remUnit: string): string => (rem > 0 ? `${big}${bigUnit} ${rem}${remUnit}` : `${big}${bigUnit}`);
  if (s < 86_400) return pair(Math.floor(s / 3_600), "h", Math.floor((s % 3_600) / 60), "m");
  return pair(Math.floor(s / 86_400), "d", Math.floor((s % 86_400) / 3_600), "h");
}

const isTime = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n > 0;

export function disputeTiming(disputes: readonly DisputeRecord[]): DisputeTiming {
  const durations: number[] = [];
  let open = 0, skipped = 0;
  for (const d of disputes) {
    if (!isTime(d.openedAt)) { skipped++; continue; }
    if (d.resolvedAt === null) { open++; continue; }
    if (!isTime(d.resolvedAt) || d.resolvedAt < d.openedAt) { skipped++; continue; }
    durations.push(Math.floor(d.resolvedAt - d.openedAt));
  }
  const resolved = durations.length;
  const total = resolved + open;
  const sorted = [...durations].sort((a, b) => a - b);
  const mid = Math.floor(resolved / 2);
  const medianSecs = resolved === 0 ? null : resolved % 2 === 1 ? sorted[mid] : Math.floor((sorted[mid - 1] + sorted[mid]) / 2);
  const slowestSecs = resolved === 0 ? null : sorted[resolved - 1];
  const skippedNote = skipped > 0 ? ` · ${plural(skipped, "record", "records")} with unreadable times left out` : "";
  let label: string;
  if (total === 0) label = "No disputes yet";
  else if (resolved === 0) label = `${plural(total, "dispute", "disputes")}, none resolved yet`;
  else label = `${plural(total, "dispute", "disputes")} · ${resolved} resolved · median ${formatDuration(medianSecs ?? 0)} · slowest ${formatDuration(slowestSecs ?? 0)}`;
  return { total, resolved, open, skipped, medianSecs, slowestSecs, label: label + skippedNote };
}
