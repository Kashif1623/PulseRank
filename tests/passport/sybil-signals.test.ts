import { describe, expect, test } from "bun:test";
import {
  MIN_DIVERSE_WALLETS, REPEAT_DECAY, computeSybilSignals, concentrationNote, counterpartyDiversity, countedJobWallets,
  decayWeight, endpointUptime, repeatRaterDecay, uniqueCounterparties,
} from "../../src/passport/sybilSignals";
import type { PassportRow } from "../../src/passport/compute";

/** MOCK wallets: 40 hex digits each, so they are valid addresses. */
const w = (n: number): string => `0x${n.toString(16).padStart(40, "0")}`;
const many = (wallet: string, n: number): string[] => Array.from({ length: n }, () => wallet);
const distinct = (n: number): string[] => Array.from({ length: n }, (_, i) => w(i + 1));

describe("no counterparties", () => {
  test("nothing yet: zeros, a plain sentence, and no made-up numbers", () => {
    expect(uniqueCounterparties([])).toBe(0);
    expect(concentrationNote([])).toBe("No counterparties yet");
    expect(repeatRaterDecay([])).toEqual({ rawCount: 0, effectiveWeightedCount: 0 });
    expect(endpointUptime([])).toEqual({ checks: 0, uptimePct: null, label: "No uptime checks yet" });
    expect(counterpartyDiversity([]).level).toBe("none");
  });
  test("the whole bundle for an agent with no rows is empty, not invented", () => {
    expect(computeSybilSignals({ rows: [] })).toEqual({
      uniqueCounterparties: 0, concentrationNote: "No counterparties yet", diversity: "none",
      repeatRaterDecay: { rawCount: 0, effectiveWeightedCount: 0 },
      endpointUptime: { checks: 0, uptimePct: null, label: "No uptime checks yet" },
    });
  });
});

describe("one wallet doing the same job again and again", () => {
  const five = many(w(1), 5);
  test("it is one counterparty, and it is called a single-client history", () => {
    expect(uniqueCounterparties(five)).toBe(1);
    expect(concentrationNote(five)).toBe("Single-client history (1 wallet)");
    expect(concentrationNote(many(w(1), 1))).toBe("Single-client history (1 wallet)");
  });
  test("5 repeat jobs are 5 raw but only 1.94 effective: repeats are discounted 1, 0.5, 0.25, 0.125, 0.0625", () => {
    expect([1, 2, 3, 4, 5].map(decayWeight)).toEqual([1, 0.5, 0.25, 0.125, 0.0625]);
    expect(REPEAT_DECAY).toBe(0.5);
    expect(repeatRaterDecay(five)).toEqual({ rawCount: 5, effectiveWeightedCount: 1.94 });
    expect(repeatRaterDecay(many(w(1), 1))).toEqual({ rawCount: 1, effectiveWeightedCount: 1 });
    expect(repeatRaterDecay(many(w(1), 2))).toEqual({ rawCount: 2, effectiveWeightedCount: 1.5 });
    expect(repeatRaterDecay(many(w(1), 3))).toEqual({ rawCount: 3, effectiveWeightedCount: 1.75 });
  });
  test("however often one wallet comes back it can never be worth more than 2", () => {
    expect(repeatRaterDecay(many(w(1), 50)).effectiveWeightedCount).toBe(2);
    expect(repeatRaterDecay(many(w(1), 50)).rawCount).toBe(50);
    expect(repeatRaterDecay(many(w(1), 5000)).effectiveWeightedCount).toBe(2);
  });
  test("ten different wallets plus one wallet that returns ten times: the returning wallet adds about 2, not 10", () => {
    const list = [...Array.from({ length: 10 }, (_, i) => w(100 + i)), ...many(w(1), 10)];
    expect(repeatRaterDecay(list)).toEqual({ rawCount: 20, effectiveWeightedCount: 12 });   // 10 + 1.998 rounds to 12
    expect(concentrationNote(list)).toBe("Diverse (11 unique wallets)");                    // 10 of 20 jobs is 50%, under the 60% line
  });
});

describe("different wallets", () => {
  test("5 distinct wallets: no decay at all, and the diversity is stated", () => {
    const five = distinct(5);
    expect(uniqueCounterparties(five)).toBe(5);
    expect(repeatRaterDecay(five)).toEqual({ rawCount: 5, effectiveWeightedCount: 5 });
    expect(concentrationNote(five)).toBe("Diverse (5 unique wallets)");
  });
  test("8 distinct wallets read as the specified example", () => {
    expect(concentrationNote(distinct(8))).toBe("Diverse (8 unique wallets)");
  });
  test("one wallet with most of the jobs is concentrated, with both numbers shown", () => {
    const list = [...many(w(1), 5), w(2)];                                                  // 2 wallets across 6 jobs, the top one at 83%
    expect(concentrationNote(list)).toBe("Concentrated (2 wallets across 6 jobs)");
    expect(counterpartyDiversity(list)).toMatchObject({ level: "concentrated", unique: 2, total: 6 });
    expect(repeatRaterDecay(list)).toEqual({ rawCount: 6, effectiveWeightedCount: 2.94 });  // 1.9375 + 1
  });
  test("the 60% line is the same one the passport's concentration pill uses", () => {
    expect(counterpartyDiversity([...many(w(1), 3), ...many(w(2), 1), ...many(w(3), 1)]).level).toBe("concentrated");   // 3 of 5 is exactly 60%
    expect(counterpartyDiversity([...many(w(1), 2), ...many(w(2), 2), w(3)]).level).toBe("diverse");                     // 2 of 5 is 40%
  });
  test("a few jobs, or only two wallets, are not called diverse", () => {
    expect(concentrationNote([w(1), w(2)])).toBe("Too few jobs to judge diversity (2 wallets across 2 jobs)");
    expect(concentrationNote([w(1), w(1), w(2), w(2)])).toBe("Limited diversity (2 wallets across 4 jobs)");
    expect(MIN_DIVERSE_WALLETS).toBe(3);
    expect(concentrationNote([w(1), w(2), w(3)])).toBe("Diverse (3 unique wallets)");
  });
});

describe("what counts as a wallet", () => {
  test("upper and lower case are the same wallet", () => {
    const a = "0x00000000000000000000000000000000000000aB";
    expect(uniqueCounterparties([a, a.toLowerCase(), a.toUpperCase().replace("0X", "0x")])).toBe(1);
    expect(repeatRaterDecay([a, a.toLowerCase()])).toEqual({ rawCount: 2, effectiveWeightedCount: 1.5 });
  });
  test("blanks and things that are not addresses are ignored, never counted", () => {
    const list = ["", "  ", "not-an-address", "0x123", w(1), w(2)];
    expect(uniqueCounterparties(list)).toBe(2);
    expect(repeatRaterDecay(list).rawCount).toBe(2);
  });
  test("the order does not matter", () => {
    const list = [w(1), w(2), w(1), w(3), w(1), w(2)];
    const shuffled = [w(2), w(1), w(3), w(1), w(2), w(1)];
    expect(repeatRaterDecay(shuffled)).toEqual(repeatRaterDecay(list));
    expect(concentrationNote(shuffled)).toBe(concentrationNote(list));
  });
  test("it is pure: the input is not changed", () => {
    const list = Object.freeze([w(1), w(1), w(2)]) as readonly string[];
    repeatRaterDecay(list); concentrationNote(list); uniqueCounterparties(list);
    expect(list).toEqual([w(1), w(1), w(2)]);
  });
});

describe("endpoint uptime", () => {
  const up = { state: "reachable" } as const;
  const down = { state: "unreachable" } as const;
  test("no checks: it says so, and there is no percentage", () => {
    const u = endpointUptime([]);
    expect(u.checks).toBe(0);
    expect(u.uptimePct).toBeNull();
    expect(u.label).toBe("No uptime checks yet");
  });
  test("all checks answered: 100%", () => {
    expect(endpointUptime([up, up, up])).toEqual({ checks: 3, uptimePct: 100, label: "100% uptime (3 of 3 checks)" });
    expect(endpointUptime([up])).toEqual({ checks: 1, uptimePct: 100, label: "100% uptime (1 of 1 check)" });
  });
  test("some checks failed: the real share, one decimal", () => {
    expect(endpointUptime([up, up, down])).toEqual({ checks: 3, uptimePct: 66.7, label: "66.7% uptime (2 of 3 checks)" });
    expect(endpointUptime([up, down])).toEqual({ checks: 2, uptimePct: 50, label: "50% uptime (1 of 2 checks)" });
    expect(endpointUptime([up, down, down, down, down, down, down, down])).toMatchObject({ checks: 8, uptimePct: 12.5 });
  });
  test("every check failed: 0%, which is a real answer and not 'no data'", () => {
    expect(endpointUptime([down, down])).toEqual({ checks: 2, uptimePct: 0, label: "0% uptime (0 of 2 checks)" });
  });
  test("the response time of a check does not matter, and anything that is not a check is ignored", () => {
    const withMs = [{ state: "reachable", ms: 12 }, { state: "reachable", ms: 900 }] as const;
    expect(endpointUptime(withMs)).toMatchObject({ checks: 2, uptimePct: 100 });
    const junk = [up, { state: "pending" }, null, undefined, {}, down] as unknown as { state: "reachable" | "unreachable" }[];
    expect(endpointUptime(junk)).toMatchObject({ checks: 2, uptimePct: 50 });
    expect(endpointUptime([{ state: "pending" }] as unknown as { state: "reachable" }[])).toMatchObject({ checks: 0, uptimePct: null });
  });
});

describe("worked out from real passport rows", () => {
  const row = (over: Partial<PassportRow> = {}): PassportRow => ({
    streamId: 1n, funder: w(1), status: 3, selfFunded: false, totalAmount: 1_000_000n, livenessEarned: 999_999n, livenessRefund: 1n, trancheEarnedNow: 0n,
    trancheRefundedNow: 0n, unresolvedNow: 0n, agentEarnedNow: 999_999n, durationSecs: 60n, startTime: 1n, settledAt: 2n, outcome: 0, activeElapsedAtSettle: 60n,
    fullDuration: true, taskId: 0n, tagged: false, category: 0, proposedBlock: 1n, settledBlock: 2n, taggedBlock: 0n, ...over,
  });
  test("only counted jobs give counterparties: self-funded, early, tiny, cancelled and running streams do not", () => {
    const rows = [
      row({ funder: w(1) }), row({ funder: w(2) }),
      row({ funder: w(3), selfFunded: true }), row({ funder: w(4), fullDuration: false }), row({ funder: w(5), totalAmount: 500_000n }),
      row({ funder: w(6), status: 5 }), row({ funder: w(7), status: 1 }), row({ funder: w(8), status: 4 }),
    ];
    expect(countedJobWallets(rows)).toEqual([w(1), w(2)]);
    expect(computeSybilSignals({ rows })).toMatchObject({ uniqueCounterparties: 2, concentrationNote: "Too few jobs to judge diversity (2 wallets across 2 jobs)" });
  });
  test("one funder paying for five jobs is one counterparty, with the repeats discounted", () => {
    const s = computeSybilSignals({ rows: Array.from({ length: 5 }, () => row()) });
    expect(s.uniqueCounterparties).toBe(1);
    expect(s.concentrationNote).toBe("Single-client history (1 wallet)");
    expect(s.repeatRaterDecay).toEqual({ rawCount: 5, effectiveWeightedCount: 1.94 });
    expect(s.endpointUptime.uptimePct).toBeNull();
  });
  test("recorded health checks feed the uptime; none recorded means none shown", () => {
    const rows = [row()];
    expect(computeSybilSignals({ rows, healthChecks: [{ state: "reachable" }, { state: "unreachable" }] }).endpointUptime).toMatchObject({ checks: 2, uptimePct: 50 });
    expect(computeSybilSignals({ rows }).endpointUptime.label).toBe("No uptime checks yet");
  });
  test("the smallest counted size can be changed, like everywhere else on the passport", () => {
    const rows = [row({ funder: w(1), totalAmount: 500_000n }), row({ funder: w(2), totalAmount: 500_000n })];
    expect(countedJobWallets(rows)).toEqual([]);
    expect(countedJobWallets(rows, 100_000n)).toEqual([w(1), w(2)]);
  });
});
