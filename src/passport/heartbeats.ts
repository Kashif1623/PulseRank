// Heartbeats of an agent's streams, read from the core's HeartbeatSent events through the explorer.
import { decodeEventLog, parseAbi, type Hex } from "viem";
import { fetchAddressLogs, type ExplorerLog } from "./explorerLogs";
import { heartbeatKind } from "../v3/status";

const HEARTBEAT_ABI = parseAbi(["event HeartbeatSent(uint256 indexed streamId, uint256 timestamp, uint256 earnedAmount, bytes32 statusHash)"]);

export interface HeartbeatRow {
  streamId: bigint;
  /** Unix seconds, as written by the contract in the event. */
  timestamp: number;
  earnedAmount: bigint;
  /** "initial" is the one recorded when the stream started; it earns no score. */
  kind: "initial" | "regular";
  block: bigint;
  index: number;
  txHash: Hex;
}

export function decodeHeartbeatLog(log: ExplorerLog): HeartbeatRow | null {
  try {
    const d = decodeEventLog({ abi: HEARTBEAT_ABI, data: log.data, topics: log.topics as [Hex, ...Hex[]] });
    const a = d.args;
    return { streamId: a.streamId, timestamp: Number(a.timestamp), earnedAmount: a.earnedAmount, kind: heartbeatKind(a.statusHash), block: log.blockNumber, index: log.index, txHash: log.txHash };
  } catch { return null; }
}

export interface AgentHeartbeats { rows: HeartbeatRow[]; complete: boolean; unavailable?: string }

/** Newest first. `complete` is false when the explorer stopped answering or there were more pages than allowed. */
export async function fetchAgentHeartbeats(opts: {
  chainId: number; core: string; streamIds: ReadonlySet<bigint>; fetchImpl?: typeof fetch; maxPages?: number;
}): Promise<AgentHeartbeats> {
  const page = await fetchAddressLogs({ chainId: opts.chainId, address: opts.core, fetchImpl: opts.fetchImpl, maxPages: opts.maxPages ?? 30 });
  const rows = page.logs.map(decodeHeartbeatLog).filter((r): r is HeartbeatRow => r !== null && opts.streamIds.has(r.streamId))
    .sort((a, b) => (a.block === b.block ? b.index - a.index : a.block > b.block ? -1 : 1));
  return { rows, complete: page.complete, unavailable: page.unavailable };
}
