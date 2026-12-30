import { describe, expect, test } from "bun:test";
import { describeScore } from "../../src/passport/compute";
import { disputeTiming, formatDuration, computeScoreEvidence, type DisputeRecord } from "../../src/passport/scoreEvidence";

const T0 = 1_800_000_000;
const H = 3_600, D = 86_400;
const done = (openedAfter: number, tookSecs: number): DisputeRecord => ({ openedAt: T0 + openedAfter, resolvedAt: T0 + openedAfter + tookSecs });
const openOne = (openedAfter = 0): DisputeRecord => ({ openedAt: T0 + openedAfter, resolvedAt: null });

describe("disputeTiming: no data", () => {
  test("no disputes says 'No disputes yet', never a zero time", () => {
    const t = disputeTiming([]);
    expect(t).toEqual({ total: 0, resolved: 0, open: 0, skipped: 0, medianSecs: null, slowestSecs: null, label: "No disputes yet" });
    expect(t.label).not.toMatch(/0s|median/);
  });
  test("only open disputes: counted, no median or slowest, no invented time", () => {
    const t = disputeTiming([openOne(), openOne(10)]);
    expect(t).toMatchObject({ total: 2, resolved: 0, open: 2, medianSecs: null, slowestSecs: null, label: "2 disputes, none resolved yet" });
    expect(disputeTiming([openOne()]).label).toBe("1 dispute, none resolved yet");
  });
});

describe("disputeTiming: median and slowest", () => {
  test("one resolved dispute: median and slowest are its own time", () => {
    const t = disputeTiming([done(0, 2 * H + 5 * 60)]);
    expect(t).toMatchObject({ total: 1, resolved: 1, open: 0, medianSecs: 2 * H + 300, slowestSecs: 2 * H + 300 });
    expect(t.label).toBe("1 dispute · 1 resolved · median 2h 5m · slowest 2h 5m");
  });
  test("odd count: the middle value, whatever the input order", () => {
    const t = disputeTiming([done(0, 9 * H), done(5, 1 * H), done(9, 3 * H)]);
    expect(t.medianSecs).toBe(3 * H);
    expect(t.slowestSecs).toBe(9 * H);
  });
  test("even count: the two middle values averaged, rounded down to a whole second", () => {
    expect(disputeTiming([done(0, 100), done(1, 200), done(2, 300), done(3, 400)]).medianSecs).toBe(250);
    expect(disputeTiming([done(0, 10), done(1, 11)]).medianSecs).toBe(10);   // 10.5 rounds down
  });
  test("open disputes are counted in the total but never enter the median or slowest", () => {
    const t = disputeTiming([done(0, H), done(1, 3 * H), openOne(2), openOne(3)]);
    expect(t).toMatchObject({ total: 4, resolved: 2, open: 2, medianSecs: 2 * H, slowestSecs: 3 * H });
    expect(t.label).toBe("4 disputes · 2 resolved · median 2h · slowest 3h");
  });
  test("resolved in the same second is a real zero-length resolution and is kept", () => {
    const t = disputeTiming([done(0, 0)]);
    expect(t).toMatchObject({ total: 1, resolved: 1, medianSecs: 0, slowestSecs: 0 });
  });
  test("the input list is not modified", () => {
    const list = [done(0, 300), done(1, 100)];
    const copy = JSON.parse(JSON.stringify(list));
    disputeTiming(list);
    expect(list).toEqual(copy);
  });
});

describe("disputeTiming: unreadable data is left out, never guessed", () => {
  test("resolved before it opened, zero, negative, NaN or infinite times are skipped and reported", () => {
    const bad: DisputeRecord[] = [
      { openedAt: T0 + 100, resolvedAt: T0 },            // out of order
      { openedAt: 0, resolvedAt: T0 },                   // no opening time
      { openedAt: -5, resolvedAt: null },
      { openedAt: Number.NaN, resolvedAt: T0 },
      { openedAt: T0, resolvedAt: Number.POSITIVE_INFINITY },
      { openedAt: T0, resolvedAt: 0 },                   // 0 is "unknown", not a time
    ];
    const t = disputeTiming([...bad, done(0, H)]);
    expect(t).toMatchObject({ total: 1, resolved: 1, open: 0, skipped: 6, medianSecs: H, slowestSecs: H });
    expect(t.label).toBe("1 dispute · 1 resolved · median 1h · slowest 1h · 6 records with unreadable times left out");
  });
  test("only unreadable records: still 'No disputes yet', with the skipped count kept separate", () => {
    const t = disputeTiming([{ openedAt: 0, resolvedAt: null }]);
    expect(t).toMatchObject({ total: 0, skipped: 1, medianSecs: null, slowestSecs: null });
    expect(t.label.startsWith("No disputes yet")).toBe(true);
  });
});

describe("formatDuration", () => {
  test("seconds, minutes, hours and days, whole units rounded down", () => {
    expect(formatDuration(0)).toBe("0s");
    expect(formatDuration(59)).toBe("59s");
    expect(formatDuration(60)).toBe("1m");
    expect(formatDuration(3_599)).toBe("59m");
    expect(formatDuration(H)).toBe("1h");
    expect(formatDuration(H + 59)).toBe("1h");
    expect(formatDuration(2 * H + 5 * 60)).toBe("2h 5m");
    expect(formatDuration(D - 1)).toBe("23h 59m");
    expect(formatDuration(D)).toBe("1d");
    expect(formatDuration(D + 4 * H + 59 * 60)).toBe("1d 4h");
    expect(formatDuration(-10)).toBe("0s");
  });
});

describe("the score is untouched", () => {
  test("computeScoreEvidence returns the same result as before: no timing field, same score state and dispute counts", () => {
    const stats = { successfulStreams: 0n, failedStreams: 0n, milestonesPassed: 0n, milestonesFailed: 0n, disputesLost: 1n, disputesWon: 2n };
    const snapshot = { scoreInitialized: true, score: 400n, tier: "Silver", stats, registeredAt: BigInt(T0 - D) };
    const e = computeScoreEvidence({ snapshot, rows: [], now: T0 });
    expect("disputeTiming" in e).toBe(false);
    expect(e.scoreState).toEqual(describeScore(snapshot));
    expect(e.disputes).toMatchObject({ total: 3, won: 2, lost: 1 });
  });
});
