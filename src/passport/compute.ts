// Pure counting rules for the Agent Passport. No network, no env, no React: the same input always gives
// the same output, so every number on the page can be audited against the raw rows it came from.
//
// What "verified" means here: the stream was funded by a wallet that is NOT the agent's owner, operator or
// payout address, it ran its whole active duration and was settled, it is at least MIN_VERIFIED_AMOUNT in
// size, and the agent was credited. It is chain accounting, not proof that off-chain work was delivered, and
// it cannot tell apart a client from a second wallet the agent controls. The page says both things.

export const USDC_DECIMALS = 6;
/** Default dust filter: a stream must be at least 1.00 USDC to count as verified work. */
export const MIN_VERIFIED_AMOUNT = 1_000_000n;
/** One client above this share of verified USDC is flagged as concentrated. */
export const CONCENTRATION_THRESHOLD = 0.6;

export const STATUS = { Proposed: 0, Active: 1, Paused: 2, Completed: 3, Reclaimed: 4, Cancelled: 5 } as const;

export const CATEGORY_NAMES = ["General", "Trading", "Research", "Coding", "Monitoring", "Automation", "Other"] as const;

/** One stream row exactly as the PulsePassportViews contract returns it. */
export interface PassportRow {
  streamId: bigint;
  funder: string;
  status: number;
  selfFunded: boolean;
  totalAmount: bigint;
  livenessEarned: bigint;
  livenessRefund: bigint;
  trancheEarnedNow: bigint;
  trancheRefundedNow: bigint;
  unresolvedNow: bigint;
  agentEarnedNow: bigint;
  durationSecs: bigint;
  startTime: bigint;
  settledAt: bigint;
  outcome: number;
  activeElapsedAtSettle: bigint;
  fullDuration: boolean;
  taskId: bigint;
  tagged: boolean;
  category: number;
  /** Exact blocks of the funding receipt, the settlement receipt and the client's label (zero when absent). */
  proposedBlock: bigint;
  settledBlock: bigint;
  taggedBlock: bigint;
}

export type Bucket =
  | "verified"        // counted
  | "settledEarly"    // settled before the full duration: shown, never counted as full work
  | "belowThreshold"  // full duration but smaller than the dust filter
  | "selfFunded"      // funded by the agent's own owner, operator or payout address
  | "reclaimed"       // ended by a reclaim or timeout: an unfinished record, shown honestly
  | "running"         // active or paused right now
  | "proposed"        // waiting for the agent
  | "cancelled";      // never started

export interface ClassifiedRow {
  row: PassportRow;
  bucket: Bucket;
  /** Milestone money is still undecided (or changed after settlement); the number may still move. */
  milestonesOpen: boolean;
}

export function classifyRow(row: PassportRow, minVerified: bigint = MIN_VERIFIED_AMOUNT): ClassifiedRow {
  const milestonesOpen = row.unresolvedNow > 0n;
  const done = (bucket: Bucket): ClassifiedRow => ({ row, bucket, milestonesOpen });
  if (row.status === STATUS.Cancelled) return done("cancelled");
  if (row.status === STATUS.Proposed) return done("proposed");
  // Self-funded streams are excluded no matter what state they are in.
  if (row.selfFunded) return done("selfFunded");
  if (row.status === STATUS.Active || row.status === STATUS.Paused) return done("running");
  if (row.status === STATUS.Reclaimed) return done("reclaimed");
  // Completed from here on. Completed alone is NOT success: it needs the full duration and real size.
  if (!row.fullDuration) return done("settledEarly");
  if (row.totalAmount < minVerified || row.agentEarnedNow === 0n) return done("belowThreshold");
  return done("verified");
}

export interface ClientTotal {
  funder: string;
  streams: number;
  usdc: bigint;
  /** Share of verified USDC, 0 to 1. */
  share: number;
}

export interface CategoryTotal {
  /** Category id, or null for streams whose client never labelled them. */
  category: number | null;
  name: string;
  streams: number;
  usdc: bigint;
}

export interface BucketTotal {
  streams: number;
  usdc: bigint;
}

export interface VerifiedWork {
  /** True when the agent has no streams at all. */
  isNewAgent: boolean;
  /** True when no stream passed every verified-work rule. */
  noVerifiedWork: boolean;
  verifiedStreams: number;
  verifiedUsdc: bigint;
  uniqueClients: number;
  clients: ClientTotal[];
  topClientShare: number;
  concentrated: boolean;
  categories: CategoryTotal[];
  /** Verified streams that still have undecided milestone money, so the figure can still change. */
  verifiedWithOpenMilestones: number;
  buckets: Record<Bucket, BucketTotal>;
  rows: ClassifiedRow[];
  minVerifiedAmount: bigint;
}

const BUCKETS: Bucket[] = [
  "verified", "settledEarly", "belowThreshold", "selfFunded", "reclaimed", "running", "proposed", "cancelled",
];

export function computeVerifiedWork(
  rows: PassportRow[],
  minVerified: bigint = MIN_VERIFIED_AMOUNT,
): VerifiedWork {
  const classified = rows.map((r) => classifyRow(r, minVerified));
  const buckets = Object.fromEntries(BUCKETS.map((b) => [b, { streams: 0, usdc: 0n }])) as Record<Bucket, BucketTotal>;
  const byClient = new Map<string, { funder: string; streams: number; usdc: bigint }>();
  const byCategory = new Map<number | null, { streams: number; usdc: bigint }>();
  let verifiedUsdc = 0n;
  let verifiedWithOpenMilestones = 0;

  for (const c of classified) {
    const b = buckets[c.bucket];
    b.streams += 1;
    // Money shown per bucket: what the agent was credited for settled rows, the stream size otherwise.
    b.usdc += c.row.status === STATUS.Completed || c.row.status === STATUS.Reclaimed ? c.row.agentEarnedNow : c.row.totalAmount;
    if (c.bucket !== "verified") continue;
    verifiedUsdc += c.row.agentEarnedNow;
    if (c.milestonesOpen) verifiedWithOpenMilestones += 1;
    const key = c.row.funder.toLowerCase();
    const cl = byClient.get(key) ?? { funder: c.row.funder, streams: 0, usdc: 0n };
    cl.streams += 1;
    cl.usdc += c.row.agentEarnedNow;
    byClient.set(key, cl);
    // Only a client-made label counts as a category. Untagged work stays untagged: nothing is guessed.
    const cat = c.row.tagged ? c.row.category : null;
    const ct = byCategory.get(cat) ?? { streams: 0, usdc: 0n };
    ct.streams += 1;
    ct.usdc += c.row.agentEarnedNow;
    byCategory.set(cat, ct);
  }

  const clients: ClientTotal[] = [...byClient.values()]
    .map((c) => ({ ...c, share: verifiedUsdc > 0n ? Number((c.usdc * 10_000n) / verifiedUsdc) / 10_000 : 0 }))
    .sort((a, b) => (b.usdc === a.usdc ? 0 : b.usdc > a.usdc ? 1 : -1));
  const topClientShare = clients.length > 0 ? clients[0].share : 0;

  const categories: CategoryTotal[] = [...byCategory.entries()]
    .map(([category, v]) => ({
      category,
      name: category === null ? "Untagged" : (CATEGORY_NAMES[category] ?? "Unknown"),
      streams: v.streams,
      usdc: v.usdc,
    }))
    .sort((a, b) => b.streams - a.streams);

  return {
    isNewAgent: rows.length === 0,
    noVerifiedWork: buckets.verified.streams === 0,
    verifiedStreams: buckets.verified.streams,
    verifiedUsdc,
    uniqueClients: clients.length,
    clients,
    topClientShare,
    // A single client is always 100%; that is shown as "1 client", the flag is for several clients where one dominates.
    concentrated: clients.length > 1 && topClientShare > CONCENTRATION_THRESHOLD,
    categories,
    verifiedWithOpenMilestones,
    buckets,
    rows: classified,
    minVerifiedAmount: minVerified,
  };
}

export type ScoreState =
  | { kind: "uninitialized" }                       // the score module has never seen this agent
  | { kind: "baseline"; score: bigint }             // initialised, but no recorded outcome: not earned
  | { kind: "earned"; score: bigint; tier: string };

export interface ScoreInput {
  scoreInitialized: boolean;
  score: bigint;
  tier: string;
  stats: {
    successfulStreams: bigint;
    failedStreams: bigint;
    milestonesPassed: bigint;
    milestonesFailed: bigint;
    disputesLost: bigint;
    disputesWon: bigint;
  };
}

/** A fresh score of 400 is a starting value, not a record. Never show a tier for an unproven agent. */
export function describeScore(s: ScoreInput): ScoreState {
  if (!s.scoreInitialized) return { kind: "uninitialized" };
  const st = s.stats;
  const noOutcomes =
    st.successfulStreams === 0n && st.failedStreams === 0n && st.milestonesPassed === 0n &&
    st.milestonesFailed === 0n && st.disputesLost === 0n && st.disputesWon === 0n;
  // Heartbeat points move the score without a recorded outcome; that is still not an earned tier.
  if (noOutcomes) return { kind: "baseline", score: s.score };
  return { kind: "earned", score: s.score, tier: s.tier };
}

/**
 * A full-duration stream pays by the second, and the per-second rate rounds down, so a few millionths of a USDC
 * (at most 10 units of 0.000001) are returned to the funder instead of credited. That is rounding, not a refund
 * for missed work. Zero for early settles, reclaims and anything larger.
 */
export const MAX_ROUNDING_DUST = 10n;
export function roundingDust(r: Pick<PassportRow, "status" | "fullDuration" | "livenessRefund">): bigint {
  return r.status === 3 && r.fullDuration && r.livenessRefund > 0n && r.livenessRefund <= MAX_ROUNDING_DUST ? r.livenessRefund : 0n;
}

/** What the stream contract requires before a finished stream is recorded as a success outcome in the score. */
export const SCORE_MIN_DURATION_SECS = 3600n;
export const SCORE_MIN_AMOUNT = 1_000_000n;

/**
 * Why the score still shows only the starting value, in words that never contradict the completed-jobs figure.
 * Completed jobs count finished streams; the score records an outcome only for a stream that ran its full duration
 * for at least 1 hour, is at least 1.00 USDC, and is not self-funded (plus milestone results, failures and disputes).
 */
export function explainBaseline(score: bigint, work: VerifiedWork): string {
  const start = score === 400n ? `Score ${score.toString()} is the starting value` : `Score ${score.toString()} comes only from heartbeat points`;
  if (work.verifiedStreams === 0) return `${start}, not earned: no finished stream has been recorded as an outcome yet.`;
  const counted = work.rows.filter((c) => c.bucket === "verified").map((c) => c.row);
  const n = work.verifiedStreams;
  const jobs = `${n} completed job${n === 1 ? "" : "s"} ${n === 1 ? "is" : "are"} counted above as work`;
  const longest = counted.reduce((m, r) => (r.durationSecs > m ? r.durationSecs : m), 0n);
  const biggest = counted.reduce((m, r) => (r.totalAmount > m ? r.totalAmount : m), 0n);
  if (longest < SCORE_MIN_DURATION_SECS)
    return `${start}. ${jobs}, but the score records an outcome only for streams that ran at least 1 hour, and the longest counted here ran ${longest.toString()} seconds.`;
  if (biggest < SCORE_MIN_AMOUNT)
    return `${start}. ${jobs}, but the score records an outcome only for streams of at least 1.00 USDC, and the largest counted here was ${formatUsdcAmount(biggest)} USDC.`;
  return `${start}. ${jobs}, but the score contract has not recorded an outcome for this agent (for example, the stream used an earlier score module). Check the score contract link.`;
}

/** "12.340000" style fixed 6-decimal USDC string without floating point. */
export function formatUsdcAmount(v: bigint): string {
  const neg = v < 0n;
  const a = neg ? -v : v;
  const whole = a / 1_000_000n;
  const frac = (a % 1_000_000n).toString().padStart(USDC_DECIMALS, "0");
  return `${neg ? "-" : ""}${whole.toString()}.${frac}`;
}
