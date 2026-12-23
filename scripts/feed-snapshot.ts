// Writes src/feedSnapshot.json: every event of the watched contracts from their first deployment up to the
// current block. The app ships this file, so a new visitor only reads the blocks AFTER it instead of the whole
// history. Re-run it after a redeploy or when it gets old:  bun run feed:snapshot
// It only reads public chain data (one eth_getLogs per 9,000 blocks for all contracts together).
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createPublicClient, http } from "viem";
import { POOL_FLOOR, poolAddresses, runFeedScan, subscribeScan, compareFeedEvents, type ScanProgress } from "../src/feedScan";
import type { FeedEvent } from "../src/ActivityFeed";

const RPC = process.env.ARC_RPC_URL ?? "https://rpc.mainnet.arc.io";
const OUT = resolve(import.meta.dirname, "../src/feedSnapshot.json");

// bun has no localStorage: keep what was read in memory so a rerun resumes instead of starting over.
const mem = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
  value: { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) },
});

const client = createPublicClient({ transport: http(RPC, { timeout: 20_000 }) });
if ((await client.getChainId()) !== 5042) throw new Error("RPC is not Arc Mainnet (chain 5042)");

const events = new Map<string, FeedEvent>();
let progress: ScanProgress | undefined;
subscribeScan((_, p) => {
  progress = p;
  if (p.latest !== null && p.coveredFrom !== null) process.stdout.write(`\rcovered from block ${p.coveredFrom} of ${p.latest}   `);
});
// The public RPC rate-limits long scans; the scanner stops cleanly when that happens, so wait and continue.
for (let attempt = 1; attempt <= 40; attempt++) {
  await runFeedScan(client as never, { fullHistory: true, retryPauseMs: 1_500, parallel: 1, roundPauseMs: 550, onBatch: evs => evs.forEach(e => events.set(e.id, e)) });
  if (progress?.complete) break;
  console.log(`\nRPC is busy (attempt ${attempt}); waiting 20 s, then continuing from where it stopped…`);
  await new Promise(r => setTimeout(r, 20_000));
}
console.log();

if (!progress || !progress.complete || progress.latest === null) {
  throw new Error(`The scan did not finish (phase ${progress?.phase}). Nothing was written; run it again.`);
}
const sorted = [...events.values()].sort(compareFeedEvents);
const snapshot = {
  version: 1,
  generatedAt: new Date().toISOString(),
  addresses: poolAddresses(),
  fromBlock: POOL_FLOOR.toString(),
  toBlock: progress.latest.toString(),
  events: sorted.map(e => ({ ...e, blockNumber: e.blockNumber!.toString() })),
};
writeFileSync(OUT, JSON.stringify(snapshot, null, 1) + "\n");
console.log(`wrote ${sorted.length} events, blocks ${snapshot.fromBlock} to ${snapshot.toBlock}`);
