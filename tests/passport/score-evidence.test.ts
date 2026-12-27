import { describe, expect, test } from "bun:test";
import { EARLY_SAMPLE_MAX, computeScoreEvidence, formatAgo, sampleLabel, type EvidenceInput } from "../../src/passport/scoreEvidence";
import type { PassportRow } from "../../src/passport/compute";

const NOW = 1_800_000_000;                 // a fixed "now" (unix seconds): the helper never reads a clock
const H = 3_600, D = 86_400;

/** MOCK rows in the exact shape the passport views return. Statuses: 0 proposed, 1 active, 2 paused, 3 completed, 4 reclaimed, 5 cancelled. */
let nextId = 1n;
const row = (over: Partial<PassportRow> = {}): PassportRow => ({
  streamId: nextId++, funder: "0x00000000000000000000000000000000000000f1", status: 3, selfFunded: false, totalAmount: 1_000_000n,
  livenessEarned: 999_999n, livenessRefund: 1n, trancheEarnedNow: 0n, trancheRefundedNow: 0n, unresolvedNow: 0n, agentEarnedNow: 999_999n,
  durationSecs: 60n, startTime: BigInt(NOW - 10 * D), settledAt: BigInt(NOW - 10 * D + 60), outcome: 0, activeElapsedAtSettle: 60n, fullDuration: true,
  taskId: 0n, tagged: false, category: 0, proposedBlock: 1n, settledBlock: 2n, taggedBlock: 0n, ...over,
});
const stats0 = { successfulStreams: 0n, failedStreams: 0n, milestonesPassed: 0n, milestonesFailed: 0n, disputesLost: 0n, disputesWon: 0n };
const snap = (over: Partial<EvidenceInput["snapshot"]> = {}): EvidenceInput["snapshot"] =>
  ({ scoreInitialized: true, score: 400n, tier: "Silver", stats: stats0, registeredAt: BigInt(NOW - 30 * D), ...over });
const ev = (over: Partial<EvidenceInput> = {}) => computeScoreEvidence({ snapshot: snap(), rows: [], now: NOW, ...over });
const jobs = (n: number) => Array.from({ length: n }, () => row());

describe("sample size", () => {
  test("the labels are exact: none, early (1 to 4), established (5 or more)", () => {
    expect(EARLY_SAMPLE_MAX).toBe(4);
    expect(sampleLabel(0)).toBe("No completed jobs yet");
    for (const n of [1, 2, 3, 4]) expect(sampleLabel(n)).toBe(`Early sample (${n} completed)`);
    for (const n of [5, 6, 10, 250]) expect(sampleLabel(n)).toBe(`Established (${n} completed)`);
    expect(sampleLabel(-1)).toBe("No completed jobs yet");
  });
  test("an agent with no jobs and the default 400 score: no jobs, no disputes, nothing checked, and the score stays a starting value", () => {
    const e = ev();
    expect(e.completedJobs).toBe(0);
    expect(e.sampleLabel).toBe("No completed jobs yet");
    expect(e.disputes).toEqual({ tracked: true, total: 0, won: 0, lost: 0, endedEarly: 0, cancelledProposals: 0, failedStreams: 0, label: "No disputes recorded" });
    expect(e.responseTimeMs).toBeNull();
    expect(e.responseTimeLabel).toBe("Not checked");
    expect(e.scoreState).toEqual({ kind: "baseline", score: 400n });             // passed through, never changed by evidence
    expect(e.partial).toBe(false);
    expect(e.completedNotCounted).toBe(0);
  });
  test("a new agent with 2 jobs is an early sample", () => {
    const e = ev({ rows: jobs(2) });
    expect(e.completedJobs).toBe(2);
    expect(e.sampleLabel).toBe("Early sample (2 completed)");
  });
  test("the edge between early and established is exactly 5", () => {
    expect(ev({ rows: jobs(4) }).sampleLabel).toBe("Early sample (4 completed)");
    expect(ev({ rows: jobs(5) }).sampleLabel).toBe("Established (5 completed)");
  });
  test("an established agent with 10 jobs", () => {
    const e = ev({ rows: jobs(10), snapshot: snap({ score: 430n, stats: { ...stats0, successfulStreams: 3n } }) });
    expect(e.completedJobs).toBe(10);
    expect(e.sampleLabel).toBe("Established (10 completed)");
    expect(e.scoreState).toEqual({ kind: "earned", score: 430n, tier: "Silver" });
  });
  test("only counted jobs are jobs: self-funded, early-settled and tiny streams are completed streams but not jobs", () => {
    const e = ev({ rows: [row(), row({ selfFunded: true }), row({ fullDuration: false }), row({ totalAmount: 500_000n }), row({ status: 4 }), row({ status: 5 }), row({ status: 1 }), row({ status: 0 })] });
    expect(e.completedJobs).toBe(1);
    expect(e.sampleLabel).toBe("Early sample (1 completed)");
    expect(e.completedNotCounted).toBe(3);                                           // the three completed streams that do not count
  });
  test("when only the newest streams were read, the count is flagged as a minimum", () => {
    expect(ev({ rows: jobs(3), complete: false }).partial).toBe(true);
    expect(ev({ rows: jobs(3), complete: true }).partial).toBe(false);
    expect(ev({ rows: jobs(3) }).partial).toBe(false);
  });
});

describe("disputes, early endings and cancellations", () => {
  test("disputes come from the score module's counters, with the outcome", () => {
    const d = ev({ snapshot: snap({ stats: { ...stats0, disputesWon: 1n, disputesLost: 2n } }) }).disputes;
    expect(d).toMatchObject({ tracked: true, total: 3, won: 1, lost: 2 });
    expect(d.label).toBe("3 disputes: 1 won, 2 lost");
    expect(ev({ snapshot: snap({ stats: { ...stats0, disputesLost: 1n } }) }).disputes.label).toBe("1 dispute: 0 won, 1 lost");
  });
  test("reclaimed and cancelled streams are reported beside disputes, never counted as disputes", () => {
    const e = ev({ rows: [row(), row({ status: 4 }), row({ status: 4 }), row({ status: 5 }), row({ status: 5 }), row({ status: 5 })] });
    expect(e.disputes).toMatchObject({ total: 0, endedEarly: 2, cancelledProposals: 3 });
    expect(e.disputes.label).toBe("No disputes recorded · 2 ended early (reclaim or timeout) · 3 proposals cancelled before starting");
    expect(e.completedJobs).toBe(1);                                                   // neither kind adds a job
  });
  test("a failed stream recorded by the score module is mentioned, with a singular and a plural", () => {
    expect(ev({ snapshot: snap({ stats: { ...stats0, failedStreams: 1n } }) }).disputes.label).toBe("No disputes recorded · 1 failed stream recorded by the score module");
    expect(ev({ snapshot: snap({ stats: { ...stats0, failedStreams: 3n } }) }).disputes.label).toContain("3 failed streams recorded");
    expect(ev({ rows: [row({ status: 5 })] }).disputes.label).toBe("No disputes recorded · 1 proposal cancelled before starting");
  });
  test("everything together reads clearly", () => {
    const e = ev({ rows: [row({ status: 4 }), row({ status: 5 })], snapshot: snap({ stats: { ...stats0, disputesWon: 2n, disputesLost: 1n, failedStreams: 1n } }) });
    expect(e.disputes.label).toBe("3 disputes: 2 won, 1 lost · 1 ended early (reclaim or timeout) · 1 proposal cancelled before starting · 1 failed stream recorded by the score module");
  });
  test("a contract with no dispute counters says so instead of claiming zero", () => {
    const e = ev({ disputesTracked: false, rows: [row({ status: 4 })] });
    expect(e.disputes).toEqual({ tracked: false, total: null, won: null, lost: null, endedEarly: 1, cancelledProposals: 0, failedStreams: 0, label: "Not tracked on this contract" });
  });
  test("an agent the score module has never seen has no recorded disputes (tracked, none recorded)", () => {
    expect(ev({ snapshot: snap({ scoreInitialized: false, score: 0n }) }).disputes.label).toBe("No disputes recorded");
    expect(ev({ snapshot: snap({ scoreInitialized: false, score: 0n }) }).scoreState).toEqual({ kind: "uninitialized" });
  });
});

describe("response time", () => {
  test("a measured answer gives milliseconds, rounded", () => {
    expect(ev({ healthCheck: { state: "reachable", ms: 123 } })).toMatchObject({ responseTimeMs: 123, responseTimeLabel: "123 ms" });
    expect(ev({ healthCheck: { state: "reachable", ms: 87.6 } })).toMatchObject({ responseTimeMs: 88, responseTimeLabel: "88 ms" });
    expect(ev({ healthCheck: { state: "reachable", ms: 0 } })).toMatchObject({ responseTimeMs: 0, responseTimeLabel: "0 ms" });
  });
  test("no check run (nothing, null or undefined) is 'Not checked', never a number", () => {
    for (const hc of [undefined, null]) expect(ev({ healthCheck: hc })).toMatchObject({ responseTimeMs: null, responseTimeLabel: "Not checked" });
    expect(ev()).toMatchObject({ responseTimeMs: null, responseTimeLabel: "Not checked" });
  });
  test("an unreachable endpoint has no latency and says so honestly", () => {
    expect(ev({ healthCheck: { state: "unreachable" } })).toMatchObject({ responseTimeMs: null, responseTimeLabel: "Unreachable / CORS blocked — verify directly" });
  });
  test("a nonsense latency is not shown", () => {
    for (const ms of [Number.NaN, -5, Number.POSITIVE_INFINITY]) expect(ev({ healthCheck: { state: "reachable", ms } })).toMatchObject({ responseTimeMs: null, responseTimeLabel: "Not checked" });
  });
});

describe("recency", () => {
  test("formatAgo: just now, minutes, hours, days, months, years", () => {
    const f = (secsAgo: number) => formatAgo(NOW - secsAgo, NOW);
    expect(f(0)).toBe("just now");
    expect(f(59)).toBe("just now");
    expect(f(60)).toBe("1m ago");
    expect(f(H - 1)).toBe("59m ago");
    expect(f(H)).toBe("1h ago");
    expect(f(3 * H + 20 * 60)).toBe("3h ago");
    expect(f(D - 1)).toBe("23h ago");
    expect(f(D)).toBe("1d ago");
    expect(f(2 * D + 5 * H)).toBe("2d ago");
    expect(f(29 * D)).toBe("29d ago");
    expect(f(30 * D)).toBe("1mo ago");
    expect(f(200 * D)).toBe("6mo ago");
    expect(f(365 * D)).toBe("1y ago");
    expect(f(800 * D)).toBe("2y ago");
    expect(formatAgo(NOW + 500, NOW)).toBe("just now");                              // a skewed clock never says "in the future"
  });
  test("a newest heartbeat gives 'Active 3h ago'", () => {
    const e = ev({ liveness: { lastHeartbeatAt: NOW - 3 * H - 120 }, rows: [row()] });
    expect(e.recencyLabel).toBe("Active 3h ago");
    expect(e.lastActiveAt).toBe(NOW - 3 * H - 120);
    expect(e.lastActiveSource).toBe("heartbeat");
  });
  test("with no heartbeat the newest stream start or settlement is used: 'Active 2d ago'", () => {
    const e = ev({ rows: [row({ startTime: BigInt(NOW - 9 * D), settledAt: BigInt(NOW - 9 * D + 60) }), row({ startTime: BigInt(NOW - 2 * D - 100), settledAt: BigInt(NOW - 2 * D - 40) })] });
    expect(e.recencyLabel).toBe("Active 2d ago");
    expect(e.lastActiveSource).toBe("stream");
    expect(e.lastActiveAt).toBe(NOW - 2 * D - 40);
  });
  test("the newest of heartbeat, stream and registration wins; waiting and cancelled proposals are not the agent's activity", () => {
    const old = row({ startTime: BigInt(NOW - 5 * D), settledAt: BigInt(NOW - 5 * D + 60) });
    const waiting = row({ status: 0, startTime: 0n, settledAt: 0n });
    const cancelled = row({ status: 5, startTime: 0n, settledAt: BigInt(NOW - 60) });      // a cancel receipt is a recent timestamp, but it was the funder acting
    const e = ev({ rows: [old, waiting, cancelled], liveness: { lastHeartbeatAt: 0 } });
    expect(e.lastActiveAt).toBe(NOW - 5 * D + 60);
    expect(e.recencyLabel).toBe("Active 4d ago");
    expect(ev({ rows: [old], liveness: { lastHeartbeatAt: NOW - 30 } }).recencyLabel).toBe("Active just now");
  });
  test("an agent that only registered is not called active", () => {
    const e = ev({ snapshot: snap({ registeredAt: BigInt(NOW - 3 * H) }) });
    expect(e.recencyLabel).toBe("Registered 3h ago, no streams yet");
    expect(e.lastActiveSource).toBe("registration");
    expect(e.lastActiveAt).toBe(NOW - 3 * H);
  });
  test("nothing at all: 'No onchain activity yet', and no timestamp", () => {
    const e = ev({ snapshot: snap({ registeredAt: 0n }), rows: [], liveness: { lastHeartbeatAt: 0 } });
    expect(e.recencyLabel).toBe("No onchain activity yet");
    expect(e.lastActiveAt).toBeNull();
    expect(e.lastActiveSource).toBeNull();
    expect(ev({ snapshot: snap({ registeredAt: 0n }), rows: [row({ status: 0, startTime: 0n, settledAt: 0n }), row({ status: 5, startTime: 0n })] }).recencyLabel).toBe("No onchain activity yet");
  });
  test("it follows the clock it is given, not the real one", () => {
    const input = { snapshot: snap(), rows: [row()], liveness: { lastHeartbeatAt: NOW - H } };
    expect(computeScoreEvidence({ ...input, now: NOW }).recencyLabel).toBe("Active 1h ago");
    expect(computeScoreEvidence({ ...input, now: NOW + 4 * H }).recencyLabel).toBe("Active 5h ago");
  });
});

describe("it is pure", () => {
  test("same input, same output, and the input is not changed", () => {
    const rows = Object.freeze([row(), row({ status: 4 })]) as readonly PassportRow[];
    const input = Object.freeze({ snapshot: Object.freeze(snap()), rows, now: NOW, healthCheck: Object.freeze({ state: "reachable", ms: 50 } as const), liveness: Object.freeze({ lastHeartbeatAt: NOW - 100 }) });
    const a = computeScoreEvidence(input);
    const b = computeScoreEvidence(input);
    expect(b).toEqual(a);
    expect(rows).toHaveLength(2);
  });
  test("there are no made-up values: every field comes from the input or is an honest 'unknown'", () => {
    const e = ev();
    expect(Object.keys(e).sort()).toEqual(["completedJobs", "completedNotCounted", "disputes", "lastActiveAt", "lastActiveSource", "partial", "recencyLabel", "responseTimeLabel", "responseTimeMs", "sampleLabel", "scoreState"]);
  });
});
