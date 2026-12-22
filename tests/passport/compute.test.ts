import { describe, expect, test } from "bun:test";
import {
  classifyRow, computeVerifiedWork, describeScore, formatUsdcAmount, MIN_VERIFIED_AMOUNT, STATUS,
  type PassportRow,
} from "../../src/passport/compute";

const A = "0x00000000000000000000000000000000000000a1";
const B = "0x00000000000000000000000000000000000000b2";
const C = "0x00000000000000000000000000000000000000c3";

function row(over: Partial<PassportRow> = {}): PassportRow {
  return {
    streamId: 1n, funder: A, status: STATUS.Completed, selfFunded: false, totalAmount: 10_000_000n,
    livenessEarned: 10_000_000n, livenessRefund: 0n, trancheEarnedNow: 0n, trancheRefundedNow: 0n, unresolvedNow: 0n,
    agentEarnedNow: 10_000_000n, durationSecs: 3600n, startTime: 1000n, settledAt: 4600n, outcome: 0,
    activeElapsedAtSettle: 3600n, fullDuration: true, taskId: 0n, tagged: false, category: 0, proposedBlock: 1n, settledBlock: 2n, taggedBlock: 0n, ...over,
  };
}

describe("a brand-new agent", () => {
  test("has no rows, no verified work, and every number is zero (nothing is invented)", () => {
    const w = computeVerifiedWork([]);
    expect(w.isNewAgent).toBe(true);
    expect(w.noVerifiedWork).toBe(true);
    expect(w.verifiedStreams).toBe(0);
    expect(w.verifiedUsdc).toBe(0n);
    expect(w.uniqueClients).toBe(0);
    expect(w.clients).toEqual([]);
    expect(w.categories).toEqual([]);
    expect(w.topClientShare).toBe(0);
    expect(w.concentrated).toBe(false);
    for (const b of Object.values(w.buckets)) expect(b).toEqual({ streams: 0, usdc: 0n });
  });
});

describe("classification: Completed alone is never success", () => {
  test("full duration, external, big enough: verified", () => {
    expect(classifyRow(row()).bucket).toBe("verified");
  });
  test("an early settle is shown but never counted", () => {
    expect(classifyRow(row({ fullDuration: false, activeElapsedAtSettle: 100n })).bucket).toBe("settledEarly");
  });
  test("below the dust filter is excluded and still counted in its own bucket", () => {
    expect(classifyRow(row({ totalAmount: MIN_VERIFIED_AMOUNT - 1n })).bucket).toBe("belowThreshold");
    expect(classifyRow(row({ totalAmount: MIN_VERIFIED_AMOUNT })).bucket).toBe("verified");
  });
  test("zero credited earnings can never be verified", () => {
    expect(classifyRow(row({ agentEarnedNow: 0n })).bucket).toBe("belowThreshold");
  });
  test("reclaimed (timeout or voluntary) is an unfinished record, not a success", () => {
    expect(classifyRow(row({ status: STATUS.Reclaimed, fullDuration: false })).bucket).toBe("reclaimed");
  });
  test("cancelled, proposed, active and paused are not work", () => {
    expect(classifyRow(row({ status: STATUS.Cancelled })).bucket).toBe("cancelled");
    expect(classifyRow(row({ status: STATUS.Proposed })).bucket).toBe("proposed");
    expect(classifyRow(row({ status: STATUS.Active })).bucket).toBe("running");
    expect(classifyRow(row({ status: STATUS.Paused })).bucket).toBe("running");
  });
  test("self-funded is excluded in every settled and running state", () => {
    for (const status of [STATUS.Active, STATUS.Paused, STATUS.Completed, STATUS.Reclaimed]) {
      expect(classifyRow(row({ status, selfFunded: true })).bucket).toBe("selfFunded");
    }
    // but a never-started stream is just cancelled or proposed, not "self-funded work"
    expect(classifyRow(row({ status: STATUS.Cancelled, selfFunded: true })).bucket).toBe("cancelled");
  });
});

describe("totals", () => {
  const rows = [
    row({ streamId: 1n, funder: A, agentEarnedNow: 10_000_000n, tagged: true, category: 2 }),
    row({ streamId: 2n, funder: A, agentEarnedNow: 5_000_000n, totalAmount: 5_000_000n, tagged: true, category: 2 }),
    row({ streamId: 3n, funder: B, agentEarnedNow: 5_000_000n, totalAmount: 5_000_000n }), // untagged
    row({ streamId: 4n, funder: C, selfFunded: true, agentEarnedNow: 99_000_000n, totalAmount: 99_000_000n }),
    row({ streamId: 5n, funder: B, fullDuration: false }),
    row({ streamId: 6n, funder: B, status: STATUS.Reclaimed, fullDuration: false, agentEarnedNow: 1_000_000n }),
    row({ streamId: 7n, funder: B, status: STATUS.Active }),
  ];
  const w = computeVerifiedWork(rows);

  test("only external, full-duration, big-enough streams count", () => {
    expect(w.verifiedStreams).toBe(3);
    expect(w.verifiedUsdc).toBe(20_000_000n);
  });
  test("self-funded money is kept apart and never added to verified USDC", () => {
    expect(w.buckets.selfFunded).toEqual({ streams: 1, usdc: 99_000_000n });
    expect(w.verifiedUsdc).toBe(20_000_000n);
  });
  test("unique clients are distinct funder wallets, case-insensitive", () => {
    expect(w.uniqueClients).toBe(2);
    const again = computeVerifiedWork([row({ funder: A }), row({ streamId: 2n, funder: A.toUpperCase().replace("0X", "0x") })]);
    expect(again.uniqueClients).toBe(1);
  });
  test("clients are sorted by USDC with shares that add up to 1", () => {
    expect(w.clients[0].funder).toBe(A);
    expect(w.clients[0].usdc).toBe(15_000_000n);
    expect(w.clients[0].share).toBeCloseTo(0.75, 4);
    expect(w.clients.reduce((s, c) => s + c.share, 0)).toBeCloseTo(1, 3);
    expect(w.topClientShare).toBeCloseTo(0.75, 4);
    expect(w.concentrated).toBe(true);
  });
  test("categories come only from client tags; untagged stays untagged", () => {
    const research = w.categories.find((c) => c.category === 2);
    const untagged = w.categories.find((c) => c.category === null);
    expect(research).toEqual({ category: 2, name: "Research", streams: 2, usdc: 15_000_000n });
    expect(untagged).toEqual({ category: null, name: "Untagged", streams: 1, usdc: 5_000_000n });
    expect(w.categories.find((c) => c.name === "General")).toBeUndefined();
  });
  test("a single client is shown as one client, not flagged as concentrated", () => {
    const one = computeVerifiedWork([row({ funder: A }), row({ streamId: 2n, funder: A })]);
    expect(one.uniqueClients).toBe(1);
    expect(one.concentrated).toBe(false);
  });
  test("every classified row keeps its raw row so the page can show the audit trail", () => {
    expect(w.rows.length).toBe(rows.length);
    expect(w.rows[3].bucket).toBe("selfFunded");
    expect(w.rows.map((r) => r.row.streamId)).toEqual(rows.map((r) => r.streamId));
  });
  test("open milestones are surfaced so a figure that can still move is labelled", () => {
    const open = computeVerifiedWork([row({ unresolvedNow: 3_000_000n })]);
    expect(open.verifiedStreams).toBe(1);
    expect(open.verifiedWithOpenMilestones).toBe(1);
  });
});

describe("score honesty", () => {
  const zero = { successfulStreams: 0n, failedStreams: 0n, milestonesPassed: 0n, milestonesFailed: 0n, disputesLost: 0n, disputesWon: 0n };
  test("an agent the score module never saw has no score and no tier", () => {
    expect(describeScore({ scoreInitialized: false, score: 0n, tier: "Bronze", stats: zero })).toEqual({ kind: "uninitialized" });
  });
  test("400 with no recorded outcome is a baseline, never an earned tier", () => {
    expect(describeScore({ scoreInitialized: true, score: 400n, tier: "Silver", stats: zero })).toEqual({ kind: "baseline", score: 400n });
  });
  test("a recorded outcome makes it an earned score with its tier", () => {
    const s = describeScore({ scoreInitialized: true, score: 430n, tier: "Silver", stats: { ...zero, successfulStreams: 1n } });
    expect(s).toEqual({ kind: "earned", score: 430n, tier: "Silver" });
  });
});

describe("usdc formatting", () => {
  test("is exact and never uses floating point", () => {
    expect(formatUsdcAmount(0n)).toBe("0.000000");
    expect(formatUsdcAmount(1n)).toBe("0.000001");
    expect(formatUsdcAmount(199_999n)).toBe("0.199999");
    expect(formatUsdcAmount(12_340_000n)).toBe("12.340000");
    expect(formatUsdcAmount(123_456_789_123_456n)).toBe("123456789.123456");
  });
});
