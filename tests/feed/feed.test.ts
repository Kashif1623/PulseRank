// M1 (how many RPC requests a visit makes) and M5 (order, dates and the loading message of the Live Event Feed).
import { beforeEach, describe, expect, test } from "bun:test";

const store = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  },
});
import shipped from "../../src/feedSnapshot.json";
const feed = await import("../../src/feedScan");
const { formatFeedTime, feedStatusText } = await import("../../src/feedFormat");
type FeedEvent = import("../../src/ActivityFeed").FeedEvent;

const COVER_KEY = "pulserank_feed_cover_v2";
const setCoverage = (from: bigint, to: bigint) =>
  store.set(COVER_KEY, JSON.stringify({ from: from.toString(), to: to.toString(), set: feed.poolSignature() }));

interface Call { address: unknown; from: bigint; to: bigint }
function fakeClient(latest: bigint, logsFor: (from: bigint, to: bigint) => unknown[] = () => [], failTimes = 0) {
  const calls: Call[] = [];
  let blockCalls = 0, numberCalls = 0, fails = failTimes;
  const client = {
    getBlockNumber: async () => { numberCalls++; return latest; },
    getBlock: async ({ blockNumber }: { blockNumber: bigint }) => { blockCalls++; return { timestamp: 1_790_000_000n + blockNumber / 2n }; },
    getLogs: async (a: { address: unknown; fromBlock: bigint; toBlock: bigint }) => {
      calls.push({ address: a.address, from: a.fromBlock, to: a.toBlock });
      if (fails > 0) { fails--; throw new Error("rate limit exceeded"); }
      return logsFor(a.fromBlock, a.toBlock);
    },
  };
  return { client: client as never, calls, stats: () => ({ blockCalls, numberCalls }) };
}
const hb = (block: bigint, idx: number, streamId: bigint, timestamp: bigint) => ({
  eventName: "HeartbeatSent", args: { streamId, timestamp, newEarned: 0n, missedHeartbeats: 0n },
  blockNumber: block, transactionHash: `0x${block.toString(16).padStart(8, "0")}${idx.toString(16).padStart(56, "0")}`, logIndex: idx,
});
const OPTS = { retryPauseMs: 0, snapshot: null };

beforeEach(() => store.clear());

describe("M5 order, dates, loading message", () => {
  const ev = (id: string, block: bigint | undefined, idx: number | undefined, ts: number): FeedEvent =>
    ({ id, kind: "heartbeat", label: id, detail: "", ts, positive: true, blockNumber: block, logIndex: idx });

  test("strictly by block number, then log index, newest first, whatever the timestamps say", () => {
    const a = ev("a", 100n, 1, 9_000);   // older block, newer timestamp
    const b = ev("b", 100n, 5, 1_000);
    const c = ev("c", 99n, 9, 99_000);
    const d = ev("d", 101n, 0, 1);
    expect(feed.mergeEvents([a, b, c, d], []).map(e => e.id)).toEqual(["d", "b", "a", "c"]);
    expect([c, b, d, a].sort(feed.compareFeedEvents).map(e => e.id)).toEqual(["d", "b", "a", "c"]);
  });
  test("events without a block come after chain events and fall back to time", () => {
    const chain = ev("chain", 5n, 0, 1);
    const x = ev("x", undefined, undefined, 50);
    const y = ev("y", undefined, undefined, 90);
    expect([x, chain, y].sort(feed.compareFeedEvents).map(e => e.id)).toEqual(["chain", "y", "x"]);
  });
  test("duplicates are dropped and the first copy wins", () => {
    const first = ev("same", 10n, 1, 1);
    const out = feed.mergeEvents([first], [{ ...first, label: "other" }]);
    expect(out).toHaveLength(1);
    expect(out[0].label).toBe("same");
  });

  test("dates come with the time", () => {
    const t = Date.UTC(2026, 11, 23, 14, 5, 9);
    expect(formatFeedTime(t, { timeZone: "UTC", nowMs: t })).toBe("Dec 23, 14:05:09");
    expect(formatFeedTime(t, { timeZone: "UTC", nowMs: Date.UTC(2027, 0, 5) })).toBe("Dec 23, 2026, 14:05:09");
  });

  test("the loading message is gone once the history is finished", () => {
    const base = { coveredFrom: 1n, latest: 2n, daysLoaded: 40 };
    expect(feedStatusText({ ...base, phase: "recent", complete: false })).toBe("Scanning recent blocks…");
    expect(feedStatusText({ ...base, phase: "backfill", complete: false })).toContain("Loading older history…");
    expect(feedStatusText({ ...base, phase: "done", complete: true })).toBeNull();
    expect(feedStatusText({ ...base, phase: "done", complete: false })).toBe("Showing the last 40 days of activity.");
    expect(feedStatusText({ ...base, phase: "done", complete: false })).not.toContain("Loading");
  });
});

describe("M1 snapshot and coverage", () => {
  const addresses = () => feed.poolAddresses();
  const snap = (over: Record<string, unknown> = {}) => ({
    version: 1, generatedAt: "x", addresses: addresses(), fromBlock: "100", toBlock: "5000",
    events: [{ id: "sa-0xabc-1", kind: "task", label: "Stream #1 Activated", detail: "d", ts: 5, positive: true, blockNumber: "4000", logIndex: 1 }], ...over,
  });

  test("a valid snapshot is accepted; a different contract list, bad range or bad events are refused", () => {
    expect(feed.validateSnapshot(snap())).not.toBeNull();
    expect(feed.validateSnapshot(snap({ addresses: [addresses()[0]] }))).toBeNull();
    expect(feed.validateSnapshot(snap({ fromBlock: "9000" }))).toBeNull();
    expect(feed.validateSnapshot(snap({ events: [{ id: "nohash", blockNumber: "1" }] }))).toBeNull();
    expect(feed.validateSnapshot(snap({ version: 2 }))).toBeNull();
    expect(feed.validateSnapshot(null)).toBeNull();
  });
  test("first visit: the snapshot fills the cache and marks its block range as read", () => {
    const cov = feed.seedFromSnapshot(snap());
    expect(cov).toEqual({ from: 100n, to: 5000n });
    expect(feed.loadCoverage()).toEqual({ from: 100n, to: 5000n });
    expect(feed.loadCachedEvents().map(e => e.id)).toEqual(["sa-0xabc-1"]);
  });
  test("a later visit keeps its own, newer coverage", () => {
    setCoverage(100n, 9000n);
    expect(feed.seedFromSnapshot(snap())).toEqual({ from: 100n, to: 9000n });
  });
  test("a snapshot for another contract list is ignored", () => {
    expect(feed.seedFromSnapshot(snap({ addresses: [addresses()[0]] }))).toBeNull();
    expect(store.has(COVER_KEY)).toBe(false);
  });
  test("the snapshot shipped with the app matches the current contracts (run `bun run feed:snapshot` after a redeploy)", async () => {
    const shipped = (await import("../../src/feedSnapshot.json")).default;
    const ok = feed.validateSnapshot(shipped);
    expect(ok).not.toBeNull();
    expect(BigInt(ok!.fromBlock)).toBe(feed.POOL_FLOOR);
  });
});

describe("M1 the shipped snapshot", () => {
  test("a brand-new visitor starts from the snapshot file: only the blocks after it are read (3 requests for 20,000 blocks), and its history is shown at once", async () => {
    const snap = shipped as { toBlock: string; events: unknown[] };
    const toBlock = BigInt(snap.toBlock);
    const { client, calls } = fakeClient(toBlock + 20_000n);
    await feed.runFeedScan(client, { retryPauseMs: 0 });          // default: the snapshot that ships with the app
    expect(calls).toHaveLength(3);
    expect(calls[0].from).toBe(toBlock + 1n);
    expect(feed.loadCachedEvents().length).toBe(snap.events.length);
    let progress: Parameters<typeof feedStatusText>[0] | undefined;
    const unsubscribe = feed.subscribeScan((_events, p) => { progress = p; });
    unsubscribe();
    expect(progress?.complete).toBe(true);
    expect(feedStatusText(progress!)).toBeNull();
  });
});

describe("M1 how many requests a visit makes", () => {
  test("a returning or snapshot visitor reads only the new blocks: 3 requests for 20,000 blocks, one per range for ALL contracts", async () => {
    const latest = feed.POOL_FLOOR + 5_000_000n;
    setCoverage(feed.POOL_FLOOR, latest - 20_000n);
    const { client, calls, stats } = fakeClient(latest);
    await feed.runFeedScan(client, OPTS);
    expect(calls).toHaveLength(3);
    for (const c of calls) {
      expect(Array.isArray(c.address)).toBe(true);
      expect((c.address as string[]).length).toBe(feed.poolAddresses().length);
      expect(c.from).toBeGreaterThan(latest - 20_000n);
    }
    expect(stats().numberCalls).toBe(1);
    expect(stats().blockCalls).toBeLessThanOrEqual(2); // the head's time, nothing per range
  });
  test("an up-to-date visitor makes no log request at all", async () => {
    const latest = feed.POOL_FLOOR + 3_000_000n;
    setCoverage(feed.POOL_FLOOR, latest);
    const { client, calls } = fakeClient(latest);
    await feed.runFeedScan(client, OPTS);
    expect(calls).toHaveLength(0);
  });
  test("the old design needed one request per contract per range; this needs one per range", async () => {
    const latest = feed.POOL_FLOOR + 40_000n; // 5 ranges of at most 9,000 blocks
    const { client, calls } = fakeClient(latest);
    await feed.runFeedScan(client, OPTS);
    expect(calls).toHaveLength(5);
    expect(feed.poolAddresses().length).toBeGreaterThan(1);
  });
  test("history that finishes clears the loading state", async () => {
    const latest = feed.POOL_FLOOR + 40_000n;
    const seen: string[] = [];
    const un = feed.subscribeScan((_, p) => seen.push(`${p.phase}:${p.complete}`));
    await feed.runFeedScan(fakeClient(latest).client, OPTS);
    un();
    expect(seen.at(-1)).toBe("done:true");
    expect(seen.some(s => s.startsWith("retrying"))).toBe(false);
  });
  test("a rate-limited RPC pauses the scan without losing what was read, and the next visit resumes", async () => {
    const latest = feed.POOL_FLOOR + 27_000n;
    const first = fakeClient(latest, () => [], 99);
    await feed.runFeedScan(first.client, OPTS);
    expect(feed.loadCoverage()).toBeNull(); // nothing was read, so nothing is claimed as read
    const second = fakeClient(latest);
    await feed.runFeedScan(second.client, OPTS);
    expect(feed.loadCoverage()!.from).toBe(feed.POOL_FLOOR);
  });
  test("a rate limit is waited out with the SAME range: ranges are never split into more requests", async () => {
    const latest = feed.POOL_FLOOR + 8_000n;
    const k = fakeClient(latest, () => [], 2); // two 429s, then it works
    await feed.runFeedScan(k.client, OPTS);
    expect(k.calls).toHaveLength(3);
    expect(new Set(k.calls.map(c => `${c.from}-${c.to}`)).size).toBe(1);
    expect(feed.loadCoverage()!.from).toBe(feed.POOL_FLOOR);
  });
  test("isRateLimited recognises 429s however they are wrapped, and nothing else", () => {
    expect(feed.isRateLimited(new Error("rate limit exceeded"))).toBe(true);
    expect(feed.isRateLimited(new Error("Request failed with status 429"))).toBe(true);
    expect(feed.isRateLimited({ message: "x", cause: { code: -32005 } })).toBe(true);
    expect(feed.isRateLimited({ shortMessage: "Too Many Requests" })).toBe(true);
    expect(feed.isRateLimited(new Error("query returned more than 10000 results"))).toBe(false);
    expect(feed.isRateLimited(new Error("block range is too large"))).toBe(false);
    expect(feed.isRateLimited(null)).toBe(false);
  });
  test("events from the scan are saved in block order, not time order", async () => {
    const latest = feed.POOL_FLOOR + 9_000n;
    const mid = feed.POOL_FLOOR + 100n;
    const { client } = fakeClient(latest, () => [hb(mid, 1, 1n, 5_000_000_000n), hb(mid, 5, 2n, 1_000_000_000n), hb(mid - 1n, 9, 3n, 9_000_000_000n)]);
    await feed.runFeedScan(client, OPTS);
    expect(feed.loadCachedEvents().map(e => e.logIndex)).toEqual([5, 1, 9]);
  });
});
