// "Pre-PulseRank Onchain Activity": what the agent's owner wallet did BEFORE it registered.
// The source is a public Blockscout explorer index, which is third-party data, so the page labels it
// "explorer-indexed" and every item links to the explorer for the reader to check. If the explorer cannot
// answer, the result is "unavailable": it is never turned into zeros.
import { addressLink, txLink } from "./proofLinks";

/** Public Blockscout REST bases. Arc mainnet is intentionally absent until V3 is deployed there. */
export const EXPLORER_API: Record<number, string> = {
  84532: "https://base-sepolia.blockscout.com/api/v2",
  5042002: "https://explorer.testnet.arc.io/api/v2",
};

export interface PreRegTx {
  hash: string;
  timestamp: number; // unix seconds
  method: string | null;
  toName: string | null;
  toIsContract: boolean;
  toAddress: string | null;
  /** The transaction created a contract (it has no recipient). */
  isCreation: boolean;
  url: string;
}

export type PreRegistrationHistory =
  | { status: "unsupported"; reason: string }
  | { status: "unavailable"; reason: string }
  | {
      status: "ok";
      /** No transaction at all before registration (explorer-indexed). */
      empty: boolean;
      firstTxAt: number | null;
      /** Oldest transactions before registration, oldest first (at most `limit`). */
      sample: PreRegTx[];
      /** True when the sample reaches the end of pre-registration activity; false means "there is more". */
      sampleIsComplete: boolean;
      distinctContractsInSample: number;
      /** Lifetime counts from the explorer; they include activity AFTER registration. */
      lifetimeTxCount: number | null;
      addressUrl: string;
    };

type FetchLike = (url: string) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

interface RawTx {
  hash?: string;
  timestamp?: string;
  method?: string | null;
  to?: { hash?: string; is_contract?: boolean; name?: string | null } | null;
}

function toNum(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && /^\d+$/.test(v)) return Number(v);
  return null;
}

export async function fetchPreRegistrationHistory(opts: {
  chainId: number;
  owner: string;
  /** Registration time, unix seconds (from the registry). */
  registeredAt: number;
  limit?: number;
  fetchImpl?: FetchLike;
}): Promise<PreRegistrationHistory> {
  const base = EXPLORER_API[opts.chainId];
  if (!base) return { status: "unsupported", reason: "No public explorer index is configured for this chain." };
  const limit = opts.limit ?? 10;
  const f: FetchLike = opts.fetchImpl ?? ((u) => fetch(u));
  const addr = encodeURIComponent(opts.owner);
  try {
    const [countersRes, txRes] = await Promise.all([
      f(`${base}/addresses/${addr}/counters`),
      // Oldest first, so the earliest activity is what a reader sees first.
      f(`${base}/addresses/${addr}/transactions?sort=block_number&order=asc`),
    ]);
    if (!txRes.ok) return { status: "unavailable", reason: `Explorer answered HTTP ${txRes.status}.` };
    const txJson = (await txRes.json()) as { items?: RawTx[]; next_page_params?: unknown };
    if (!Array.isArray(txJson.items)) return { status: "unavailable", reason: "Explorer returned an unexpected answer." };
    let lifetime: number | null = null;
    if (countersRes.ok) {
      const cj = (await countersRes.json()) as { transactions_count?: unknown };
      lifetime = toNum(cj.transactions_count);
    }

    const parsed: PreRegTx[] = [];
    for (const t of txJson.items) {
      if (typeof t.hash !== "string" || typeof t.timestamp !== "string") continue;
      const ts = Math.floor(Date.parse(t.timestamp) / 1000);
      if (!Number.isFinite(ts)) continue;
      parsed.push({
        hash: t.hash,
        timestamp: ts,
        method: t.method ?? null,
        toName: t.to?.name ?? null,
        toIsContract: t.to?.is_contract === true,
        toAddress: t.to?.hash ?? null,
        isCreation: t.to == null,
        url: txLink(opts.chainId, t.hash),
      });
    }
    parsed.sort((a, b) => a.timestamp - b.timestamp);
    const before = parsed.filter((t) => t.timestamp < opts.registeredAt);
    // The first page is a window of the OLDEST activity. If it still has a next page and every row in it
    // predates registration, there may be more pre-registration activity than what we show.
    const hasMorePages = txJson.next_page_params != null;
    const sampleIsComplete = !(hasMorePages && before.length === parsed.length);
    const contracts = new Set(before.filter((t) => t.toIsContract && t.toAddress).map((t) => (t.toAddress as string).toLowerCase()));
    return {
      status: "ok",
      empty: before.length === 0 && sampleIsComplete,
      firstTxAt: before.length > 0 ? before[0].timestamp : null,
      sample: before.slice(0, limit),
      sampleIsComplete,
      distinctContractsInSample: contracts.size,
      lifetimeTxCount: lifetime,
      addressUrl: addressLink(opts.chainId, opts.owner),
    };
  } catch (e) {
    return { status: "unavailable", reason: e instanceof Error ? e.message : "Explorer request failed." };
  }
}
