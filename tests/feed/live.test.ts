// M1: new events come from ONE shared poller (one block-number read, plus one getLogs for all contracts only when
// blocks arrived). The six useWatchContractEvent watchers are gone: Arc's RPC has no eth_newFilter.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const store = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) },
});
const { pollLiveOnce, MAX_LIVE_RANGE } = await import("../../src/liveFeed");
const { poolAddresses } = await import("../../src/feedScan");

function client(heads: bigint[], logs: unknown[] = []) {
  const calls: { address: unknown; from: bigint; to: bigint }[] = [];
  let i = 0, numberCalls = 0, failNext = false;
  return {
    c: {
      getBlockNumber: async () => { numberCalls++; return heads[Math.min(i++, heads.length - 1)]; },
      getBlock: async () => ({ timestamp: 1_790_000_000n }),
      getLogs: async (a: { address: unknown; fromBlock: bigint; toBlock: bigint }) => {
        calls.push({ address: a.address, from: a.fromBlock, to: a.toBlock });
        if (failNext) { failNext = false; throw new Error("boom"); }
        return logs;
      },
    } as never,
    calls, numberCalls: () => numberCalls, failOnce: () => { failNext = true; },
  };
}
const activated = (block: bigint, idx: number) => ({
  eventName: "StreamActivated", args: { streamId: 7n, startTime: 1n }, blockNumber: block, transactionHash: `0x${"ab".repeat(32)}`, logIndex: idx,
});

describe("shared live poller", () => {
  test("the first tick only remembers the head: no log request", async () => {
    const k = client([1000n]);
    const state = { last: null as bigint | null };
    expect(await pollLiveOnce(k.c, state)).toEqual([]);
    expect(state.last).toBe(1000n);
    expect(k.calls).toHaveLength(0);
  });
  test("no new block means no log request", async () => {
    const k = client([1000n, 1000n]);
    const state = { last: null as bigint | null };
    await pollLiveOnce(k.c, state);
    expect(await pollLiveOnce(k.c, state)).toEqual([]);
    expect(k.calls).toHaveLength(0);
    expect(k.numberCalls()).toBe(2);
  });
  test("new blocks cost ONE getLogs for all contracts, over exactly the new range", async () => {
    const k = client([1000n, 1010n], [activated(1005n, 3)]);
    const state = { last: null as bigint | null };
    await pollLiveOnce(k.c, state);
    const events = await pollLiveOnce(k.c, state);
    expect(k.calls).toHaveLength(1);
    expect(k.calls[0].from).toBe(1001n);
    expect(k.calls[0].to).toBe(1010n);
    expect((k.calls[0].address as string[]).length).toBe(poolAddresses().length);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ label: "Stream #7 Activated", blockNumber: 1005n, logIndex: 3 });
    expect(state.last).toBe(1010n);
  });
  test("a failed read is retried over the same range on the next tick", async () => {
    const k = client([1000n, 1010n, 1020n], [activated(1005n, 0)]);
    const state = { last: null as bigint | null };
    await pollLiveOnce(k.c, state);
    k.failOnce();
    await expect(pollLiveOnce(k.c, state)).rejects.toThrow();
    expect(state.last).toBe(1000n);
    await pollLiveOnce(k.c, state);
    expect(k.calls[1].from).toBe(1001n);
    expect(k.calls[1].to).toBe(1020n);
  });
  test("a long gap is capped: live only reads the newest blocks, the scanner reads history", async () => {
    const k = client([1000n, 1000n + 50_000n]);
    const state = { last: null as bigint | null };
    await pollLiveOnce(k.c, state);
    await pollLiveOnce(k.c, state);
    expect(k.calls[0].to - k.calls[0].from + 1n).toBe(MAX_LIVE_RANGE);
  });
});

describe("no per-event filter watchers", () => {
  const read = (p: string) => readFileSync(resolve(import.meta.dirname, "../../src", p), "utf8");
  test("the feed no longer uses useWatchContractEvent", () => {
    expect(read("ActivityFeed.tsx")).not.toContain("useWatchContractEvent");
    expect(read("ActivityFeed.tsx")).toContain("subscribeLive");
  });
  test("nothing else in the app opens event filters", () => {
    for (const f of ["App.tsx", "StreamCard.tsx", "useAgentLive.ts", "AiWidget.tsx", "AiInspector.tsx"]) {
      expect(read(f)).not.toContain("useWatchContractEvent");
      expect(read(f)).not.toContain("watchContractEvent");
    }
  });
  test("Arc Mainnet declares Multicall3 so wagmi batches a page's reads into one eth_call", () => {
    const cfg = read("config.ts");
    expect(cfg).toContain("multicall3: { address: '0xcA11bde05977b3631167028862bE2a173976CA11'");
  });
  test("idle polling: nothing in the app refreshes faster than every 30 s, except the short wait for a payout after settling", () => {
    const files = ["App.tsx", "StreamCard.tsx", "singleStream.ts", "useFundStream.ts", "useAgentLive.ts", "AiInspector.tsx", "ProtocolStatus.tsx", "v3/useAgentStatusV3.ts", "ActivityFeed.tsx"];
    const fast: string[] = [];
    for (const f of files) {
      for (const m of read(f).matchAll(/refetchInterval:\s*([\d_]+)/g)) {
        const ms = Number(m[1].replace(/_/g, ""));
        if (ms < 30_000) fast.push(`${f}:${ms}`);
      }
    }
    expect(fast).toEqual(["StreamCard.tsx:6000"]);
  });
  test("the stream list is read every 30 s, not every 15 s", () => {
    expect(read("useAgentLive.ts")).toContain("refetchInterval: 30_000");
    expect(read("useAgentLive.ts")).not.toContain("refetchInterval: 15_000");
  });
  test("each leaderboard row no longer polls three contracts of its own", () => {
    const ins = read("AiInspector.tsx");
    expect(ins).not.toContain('functionName: "agentStreams"');
    expect(ins).not.toContain('functionName: "isTimedOut"');
    expect(ins).not.toContain('functionName: "getStream"');
    expect(ins.match(/useReadContract\(/g)?.length).toBe(1); // only the agent's score
    expect(ins).toContain("useAgentLive");
  });
});
