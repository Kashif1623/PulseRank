// Event logs of one contract, read page by page from the chain explorer (Blockscout). The public RPCs only allow tiny
// block ranges, and the explorer returns block time and transaction hash with each log. Every item is later decoded
// with the contract ABI, so a wrong or invented item cannot become a fact: it simply fails to decode.
import type { Hex } from "viem";
import { EXPLORER_API } from "./history";

export interface ExplorerLog {
  blockNumber: bigint;
  /** Unix seconds. */
  timestamp: number;
  index: number;
  txHash: Hex;
  topics: Hex[];
  data: Hex;
}

interface RawLog { block_number?: unknown; block_timestamp?: unknown; index?: unknown; transaction_hash?: unknown; topics?: unknown; data?: unknown }

const HEX = /^0x[0-9a-fA-F]*$/;

export function parseExplorerLog(r: RawLog): ExplorerLog | null {
  const block = Number(r.block_number);
  const index = Number(r.index);
  const ts = typeof r.block_timestamp === "string" ? Date.parse(r.block_timestamp) / 1000 : NaN;
  if (!Number.isSafeInteger(block) || block < 0 || !Number.isSafeInteger(index)) return null;
  if (typeof r.transaction_hash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(r.transaction_hash)) return null;
  if (!Array.isArray(r.topics) || r.topics.length === 0 || r.topics.length > 4) return null;
  // The explorer pads the list with null up to four entries ([topic0, agentId, null, null]). Those are not topics.
  let end = r.topics.length;
  while (end > 0 && r.topics[end - 1] === null) end--;
  const real = r.topics.slice(0, end);
  if (real.length === 0) return null;
  const topics = real.filter((t): t is string => typeof t === "string" && /^0x[0-9a-fA-F]{64}$/.test(t));
  if (topics.length !== real.length) return null;
  const data = typeof r.data === "string" && HEX.test(r.data) ? r.data : "0x";
  return {
    blockNumber: BigInt(block), timestamp: Number.isFinite(ts) ? Math.floor(ts) : 0, index,
    txHash: r.transaction_hash as Hex, topics: topics as Hex[], data: data as Hex,
  };
}

export interface LogPage { logs: ExplorerLog[]; complete: boolean; unavailable?: string }

/**
 * Newest first. Stops when `stop` says so (for example once the agent's own registration was seen), when the explorer
 * has no more pages (complete), or after `maxPages` (not complete).
 */
export async function fetchAddressLogs(opts: {
  chainId: number; address: string; fetchImpl?: typeof fetch; maxPages?: number; timeoutMs?: number;
  stop?: (pageLogs: ExplorerLog[]) => boolean;
}): Promise<LogPage> {
  const base = EXPLORER_API[opts.chainId];
  if (!base) return { logs: [], complete: false, unavailable: "No explorer is configured for this chain." };
  const f = opts.fetchImpl ?? fetch;
  const maxPages = opts.maxPages ?? 20;
  const all: ExplorerLog[] = [];
  let params: Record<string, unknown> | null = {};
  for (let page = 0; page < maxPages; page++) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params ?? {})) if (typeof v === "string" || typeof v === "number") qs.set(k, String(v));
    const url = `${base}/addresses/${opts.address}/logs${qs.toString() ? `?${qs}` : ""}`;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), opts.timeoutMs ?? 8000);
    let json: { items?: RawLog[]; next_page_params?: Record<string, unknown> | null };
    try {
      const res = await f(url, { signal: ctl.signal, credentials: "omit", referrerPolicy: "no-referrer", headers: { accept: "application/json" } });
      if (!res.ok) return { logs: all, complete: false, unavailable: `The explorer answered ${res.status}.` };
      json = (await res.json()) as typeof json;
    } catch (e) {
      return { logs: all, complete: false, unavailable: e instanceof Error ? e.message : "The explorer could not be reached." };
    } finally { clearTimeout(timer); }
    const items = Array.isArray(json.items) ? json.items : [];
    const parsed = items.map(parseExplorerLog).filter((l): l is ExplorerLog => l !== null);
    all.push(...parsed);
    if (opts.stop?.(parsed)) return { logs: all, complete: true };
    if (!json.next_page_params) return { logs: all, complete: true };
    params = json.next_page_params;
  }
  return { logs: all, complete: false };
}
