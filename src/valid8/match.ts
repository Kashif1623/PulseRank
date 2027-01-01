// Which Valid8 receipt cleared which stream. A pure rule, so it can be tested and explained in one line.
import type { SignedReceipt } from "./load";

/** A receipt counts for a stream only if it was issued up to this long before the stream opened. */
export const MATCH_WINDOW_SECS = 24 * 3600;
/** Clocks differ a little: a receipt issued this many seconds after the stream opened still counts as "just before". */
export const MATCH_SKEW_SECS = 60;

export const MATCH_RULE = "A Valid8 receipt is shown beside a stream only when its payer is the stream's funder, its payee is this agent's wallet, its network is the stream's network, and it was issued within 24 hours before the stream opened.";

export interface MatchStream { streamId: bigint; funder: string; startTime: bigint }

const lower = (s: string | null | undefined) => (s ? s.toLowerCase() : "");

/** Every condition of the rule, for one receipt and one stream. A stream that never opened (start 0) cannot match. */
export function receiptMatchesStream(r: SignedReceipt, s: MatchStream, agentWallets: readonly string[], chainId: number): boolean {
  if (s.startTime <= 0n) return false;
  if (!r.payer || r.payer !== lower(s.funder)) return false;
  if (!r.payTo || !agentWallets.some((w) => lower(w) === r.payTo)) return false;
  if (r.network !== `eip155:${chainId}`) return false;
  const issued = r.issuedAt ? Date.parse(r.issuedAt) / 1000 : NaN;
  if (!Number.isFinite(issued)) return false;
  const start = Number(s.startTime);
  return issued <= start + MATCH_SKEW_SECS && issued >= start - MATCH_WINDOW_SECS;
}

/**
 * One receipt per stream, and one stream per receipt: each stream takes the matching receipt issued closest before it opened,
 * and a receipt that already cleared another stream is not used twice. Keys are stream ids as text.
 */
export function matchStreams(streams: readonly MatchStream[], receipts: readonly SignedReceipt[], agentWallets: readonly string[], chainId: number): Map<string, SignedReceipt> {
  const out = new Map<string, SignedReceipt>();
  const used = new Set<string>();
  // Oldest stream first so an early receipt is not taken by a later stream with the same funder.
  const order = [...streams].sort((a, b) => (a.startTime < b.startTime ? -1 : a.startTime > b.startTime ? 1 : 0));
  for (const s of order) {
    const start = Number(s.startTime);
    const best = receipts
      .filter((r) => !used.has(r.id) && receiptMatchesStream(r, s, agentWallets, chainId))
      .sort((a, b) => Math.abs(start - Date.parse(a.issuedAt ?? "") / 1000) - Math.abs(start - Date.parse(b.issuedAt ?? "") / 1000))[0];
    if (best) { out.set(s.streamId.toString(), best); used.add(best.id); }
  }
  return out;
}
