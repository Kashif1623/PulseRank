// V3 stream events as Live Event Feed rows. Pure: explorer logs in, feed events out. Every log is decoded with the V3 event ABI
// (signatures copied from contracts/v3/PulseStreamV3.sol and pinned by a test), so a log that is not one of these events is
// skipped instead of being guessed at. Test networks only: each event carries the version "V3" and the network's name.
import { decodeEventLog, formatUnits, parseAbi } from "viem";
import type { FeedEvent } from "../ActivityFeed";
import type { ExplorerLog } from "../passport/explorerLogs";

export const V3_FEED_ABI = parseAbi([
  "event StreamProposed(uint256 indexed streamId, address indexed funder, uint256 indexed agentId, uint256 totalAmount, uint64 durationSecs, uint8 mode, uint16 livenessBps, uint256 agentBond)",
  "event StreamActivated(uint256 indexed streamId, address indexed bondPayer, address payout, uint256 startTime, uint256 heartbeatInterval, uint256 gracePeriod, bool selfFunded)",
  "event HeartbeatSent(uint256 indexed streamId, uint256 timestamp, uint256 earnedAmount, bytes32 statusHash)",
  "event StreamCompleted(uint256 indexed streamId, uint256 earned, uint256 refund, bool fullDuration)",
  "event StreamReclaimed(uint256 indexed streamId, address indexed caller, uint256 earned, uint256 refund)",
  "event StreamTimedOut(uint256 indexed streamId, address indexed keeper, uint256 earned, uint256 penalty, uint256 bondSlashed, uint256 bounty, uint256 refund)",
  "event StreamCancelled(uint256 indexed streamId)",
  "event TrancheRefunded(uint256 indexed streamId, uint256 indexed idx, uint256 amount)",
  "event PayoutClaimed(address indexed recipient, uint256 amount)",
]);

/** The six things a reader cares about, plus the two ways a stream can end badly. */
export type V3Stage = "proposed" | "accepted" | "heartbeat" | "settled" | "claimed" | "refunded" | "reclaimed" | "timed-out";

export interface V3FeedEvent extends FeedEvent { version: "V3"; network: string; stage: V3Stage; txHash: string }

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const usdc = (v: bigint, decimals: number) => `${Number(formatUnits(v, decimals)).toLocaleString("en-US", { maximumFractionDigits: 6 })} USDC`;

export interface DecodeCtx { chainId: number; network: string; usdcDecimals: number }

/** One log to one feed row, or null when it is not a feed event. */
export function decodeV3Log(log: ExplorerLog, ctx: DecodeCtx): V3FeedEvent | null {
  let ev: { eventName: string; args: Record<string, unknown> };
  try {
    ev = decodeEventLog({ abi: V3_FEED_ABI, topics: log.topics as [`0x${string}`, ...`0x${string}`[]], data: log.data });
  } catch { return null; }
  const a = ev.args;
  const id = (a.streamId as bigint | undefined)?.toString();
  const u = (k: string) => usdc(a[k] as bigint, ctx.usdcDecimals);
  const base = { id: `v3-${ctx.chainId}-${log.txHash}-${log.index}`, ts: log.timestamp * 1000, blockNumber: log.blockNumber, logIndex: log.index, version: "V3" as const, network: ctx.network, txHash: log.txHash };
  const row = (stage: V3Stage, kind: FeedEvent["kind"], positive: boolean, label: string, detail: string): V3FeedEvent => ({ ...base, stage, kind, positive, label, detail });
  switch (ev.eventName) {
    case "StreamProposed": return row("proposed", "task", true, `Stream #${id} proposed`, `${u("totalAmount")} for agent #${(a.agentId as bigint).toString()} from ${short(a.funder as string)}`);
    case "StreamActivated": return row("accepted", "task", true, `Stream #${id} accepted`, a.selfFunded ? "Self-funded stream started" : "Agent accepted the stream");
    case "HeartbeatSent": return row("heartbeat", "heartbeat", true, `Heartbeat OK — Stream #${id}`, `${u("earnedAmount")} earned so far`);
    case "StreamCompleted": return row("settled", "completed", true, `Stream #${id} settled`, `${u("earned")} to the agent${(a.refund as bigint) > 0n ? `, ${u("refund")} refunded to the funder` : ""}${a.fullDuration ? "" : " (ended early)"}`);
    case "StreamReclaimed": return row("reclaimed", "reclaimed", false, `Stream #${id} reclaimed`, `${u("earned")} to the agent, ${u("refund")} refunded to the funder`);
    case "StreamTimedOut": return row("timed-out", "reclaimed", false, `Stream #${id} timed out`, `No heartbeat in time. ${u("refund")} refunded to the funder`);
    case "StreamCancelled": return row("refunded", "completed", true, `Stream #${id} cancelled`, "Proposal withdrawn; the escrow went back to the funder");
    case "TrancheRefunded": return row("refunded", "completed", true, `Stream #${id} tranche refunded`, `${u("amount")} refunded`);
    case "PayoutClaimed": return row("claimed", "completed", true, "Payout claimed", `${u("amount")} withdrawn by ${short(a.recipient as string)}`);
    default: return null;
  }
}

/** Newest first. Events are ordered by block, then position in the block; explorer pages already come newest first. */
export function decodeV3Logs(logs: readonly ExplorerLog[], ctx: DecodeCtx, limit = 60): V3FeedEvent[] {
  const out: V3FeedEvent[] = [];
  const seen = new Set<string>();
  for (const l of logs) {
    const e = decodeV3Log(l, ctx);
    if (e && !seen.has(e.id)) { seen.add(e.id); out.push(e); }
  }
  out.sort((x, y) => (x.blockNumber === y.blockNumber ? (y.logIndex ?? 0) - (x.logIndex ?? 0) : x.blockNumber! < y.blockNumber! ? 1 : -1));
  return out.slice(0, limit);
}

// ── Filter and merge ─────────────────────────────────────────────────────────────────────────────────────────────────

export type FeedFilter = "all" | "v2" | "v3";
export const FEED_FILTERS: readonly { id: FeedFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "v2", label: "V2.3 Mainnet" },
  { id: "v3", label: "V3 Testnet" },
];

/** The feed filter that matches the shared version choice. */
export const filterForVersion = (v: "v2" | "v3"): FeedFilter => v;

/** V2.3 and V3 rows in one list, newest first by time. Block numbers of different chains cannot be compared, so time decides. */
export function mergeFeeds<A extends { ts: number }, B extends { ts: number }>(a: readonly A[], b: readonly B[]): (A | B)[] {
  return [...a.map((e, i) => ({ e: e as A | B, i })), ...b.map((e, i) => ({ e: e as A | B, i: a.length + i }))]
    .sort((x, y) => y.e.ts - x.e.ts || x.i - y.i)
    .map((x) => x.e);
}
