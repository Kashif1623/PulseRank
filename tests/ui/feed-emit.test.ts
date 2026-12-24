import { afterAll, describe, expect, test } from "bun:test";

// feedScan reads and writes localStorage; give it a small in-memory one, and put the previous one back afterwards
// (other test files define theirs the same way).
const store = new Map<string, string>();
const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) },
});
afterAll(() => { if (previous) Object.defineProperty(globalThis, "localStorage", previous); });
const feed = await import("../../src/feedScan");

describe("a first visit shows the shipped history at once", () => {
  test("snapshot events reach the screen before any new block is read, and the scan then ends in 'done'", async () => {
    store.clear();
    const snapshot = {
      version: 1, generatedAt: "test", addresses: feed.poolAddresses(), fromBlock: "100", toBlock: "5000",
      events: [{ id: "sa-0xabc-1", kind: "task", label: "Stream #1 Activated", detail: "d", ts: 5_000, positive: true, blockNumber: "4000", logIndex: 1 }],
    };
    let getLogsCalls = 0;
    const client = {
      getBlockNumber: async () => 5_100n,
      getBlock: async () => ({ timestamp: 1_800_000_000n }),
      getLogs: async () => { getLogsCalls++; return []; },
    };
    const seen: { calls: number; ids: string[]; phase: string }[] = [];
    const off = feed.subscribeScan((events, progress) => { if (events.length > 0) seen.push({ calls: getLogsCalls, ids: events.map((e) => e.id), phase: progress.phase }); });
    await feed.runFeedScan(client as never, { snapshot, retryPauseMs: 0 });
    let last: { phase: string; complete: boolean } = { phase: "?", complete: false };
    const off2 = feed.subscribeScan((_e, p) => { last = p; });
    off(); off2();

    expect(seen.length).toBeGreaterThan(0);
    expect(seen[0].ids).toContain("sa-0xabc-1");
    expect(seen[0].calls).toBe(0);                      // shown before a single log request was made
    expect(getLogsCalls).toBe(1);                       // then only the 100 new blocks were read, in one request
    expect(last.phase).toBe("done");                    // and the scan really ends
  });
});
