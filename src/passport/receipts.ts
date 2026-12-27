// Receipt slips, CSV export and the share badge. Everything here only re-states what the chain recorded;
// nothing is added, rounded or guessed, and every number comes with the block and transaction it came from.
import { CATEGORY_NAMES, formatUsdcAmount, roundingDust, type Bucket, type ClassifiedRow } from "./compute";
import type { HeartbeatRow } from "./heartbeats";
import { PASSPORT_BASE_URL, addressLink, txLink } from "./proofLinks";
import type { RowProof } from "./proofs";

export const BUCKET_LABELS: Record<Bucket, string> = {
  verified: "Counted", settledEarly: "Settled before the full duration", belowThreshold: "Below the minimum size",
  selfFunded: "Self-funded (owner, operator or payout address)", reclaimed: "Ended early or timed out", running: "Running now",
  proposed: "Waiting for the agent", cancelled: "Cancelled before starting",
};
const OUTCOME: Record<number, string> = { 0: "Proposed", 1: "Active", 2: "Paused", 3: "Completed", 4: "Reclaimed", 5: "Cancelled" };

export interface ReceiptContext {
  chainId: number; chainName: string; isTestnet: boolean;
  agentId: bigint; agentName: string; owner: string; core: string; passportUrl: string;
  /** The agent's Score Evidence when the slip was made, so a printed receipt is not read without its sample size. */
  evidence?: { sample: string; disputes: string; responseTime: string; recency: string };
}
export interface ReceiptTimes { proposedAt?: number; settledAt?: number }
export interface ReceiptLine { label: string; value: string; href?: string }
export interface ReceiptSlipData {
  title: string;
  subtitle: string;
  lines: ReceiptLine[];
  txs: { label: string; hash: string; href: string; block: string; at?: string }[];
  notes: string[];
  passportUrl: string;
}

const usdc = (v: bigint) => `${formatUsdcAmount(v)} USDC`;
export const utc = (sec: number): string => new Date(sec * 1000).toISOString().replace("T", " ").replace(/\.\d{3}Z$/, " UTC");

/** The readable name of a work label ("Research"), never the raw code. */
export function categoryLabel(code: number): string {
  return CATEGORY_NAMES[code] ?? `Unknown label (${code})`;
}

export function buildReceipt(c: ClassifiedRow, proof: RowProof | undefined, ctx: ReceiptContext, times: ReceiptTimes = {}): ReceiptSlipData {
  const r = c.row;
  const settled = r.status === 3 || r.status === 4;
  const lines: ReceiptLine[] = [
    { label: "Agent", value: `${ctx.agentName} (#${ctx.agentId.toString()})`, href: ctx.passportUrl },
    { label: "Network", value: `${ctx.chainName}${ctx.isTestnet ? " (test network, test tokens)" : ""}` },
    { label: "Stream", value: `#${r.streamId.toString()}`, href: addressLink(ctx.chainId, ctx.core) },
    { label: "Funder", value: r.funder, href: addressLink(ctx.chainId, r.funder) },
    { label: "Agent owner wallet", value: ctx.owner, href: addressLink(ctx.chainId, ctx.owner) },
    { label: "Stream size", value: usdc(r.totalAmount) },
    { label: "Outcome", value: OUTCOME[r.status] ?? `Status ${r.status}` },
    { label: "Counted on the passport as", value: BUCKET_LABELS[c.bucket] },
  ];
  if (ctx.evidence) {
    lines.push({ label: "Agent record when printed", value: ctx.evidence.sample });
    lines.push({ label: "Disputes and outcomes", value: ctx.evidence.disputes });
    lines.push({ label: "Response time", value: ctx.evidence.responseTime });
    lines.push({ label: "Last activity", value: ctx.evidence.recency });
  }
  if (settled) {
    lines.push({ label: "Credited to the agent", value: usdc(r.agentEarnedNow) });
    const dust = roundingDust(r);
    lines.push({ label: dust > 0n ? "Rounding dust returned to funder" : "Unspent, returned to funder", value: usdc(r.livenessRefund) });
    if (dust > 0n) lines.push({ label: "About that amount", value: "The stream pays by the second and the rate rounds down, so the last few millionths of a USDC go back to the funder. The agent was credited every second of the full duration." });
    if (r.status === 3) lines.push({ label: "Time counted", value: `${r.activeElapsedAtSettle.toString()} of ${r.durationSecs.toString()} seconds${r.fullDuration ? " (full duration)" : ""}` });
  } else {
    lines.push({ label: "Duration", value: `${r.durationSecs.toString()} seconds` });
  }
  if (r.startTime > 0n) lines.push({ label: "Started", value: utc(Number(r.startTime)) });
  if (settled && r.settledAt > 0n) lines.push({ label: settled && r.status === 4 ? "Ended" : "Settled", value: utc(Number(r.settledAt)) });
  if (r.tagged) lines.push({ label: r.selfFunded ? "Work label (self-funded)" : "Work label (set by the client)", value: categoryLabel(r.category) });
  if (c.milestonesOpen) lines.push({ label: "Milestone money still undecided", value: usdc(r.unresolvedNow) });

  const txs: ReceiptSlipData["txs"] = [];
  const add = (label: string, hash: string | undefined, block: bigint, at?: number) => {
    if (hash) txs.push({ label, hash, href: txLink(ctx.chainId, hash), block: block.toString(), at: at ? utc(at) : undefined });
  };
  add("Funded", proof?.proposedTx, r.proposedBlock, times.proposedAt);
  add(proof?.settledEvent === "StreamReclaimed" ? "Reclaimed" : "Settled", proof?.settledTx, r.settledBlock, times.settledAt ?? (r.settledAt > 0n ? Number(r.settledAt) : undefined));
  add("Client label", proof?.taggedTx, r.taggedBlock);

  return {
    title: `Stream receipt #${r.streamId.toString()}`,
    subtitle: `${ctx.agentName} on ${ctx.chainName}`,
    lines, txs,
    notes: [
      "This slip restates what the chain recorded for this stream. It is accounting, not proof that the work was delivered.",
      "Scan the code or open the link to check the same numbers live on the passport.",
    ],
    passportUrl: ctx.passportUrl,
  };
}

// ── CSV ────────────────────────────────────────────────────────────────────

export type Cell = string | number | bigint | boolean | null | undefined;

/** One CSV field (RFC 4180). Text that a spreadsheet would run as a formula gets a leading apostrophe. */
export function csvEscape(cell: Cell): string {
  if (cell === null || cell === undefined) return "";
  if (typeof cell === "number" || typeof cell === "bigint" || typeof cell === "boolean") return String(cell);
  let s = cell;
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(header: readonly string[], rows: readonly (readonly Cell[])[]): string {
  return [header, ...rows].map((r) => r.map(csvEscape).join(",")).join("\r\n") + "\r\n";
}

const STREAM_HEADER = [
  "chain_id", "chain", "agent_id", "agent_name", "stream_id", "outcome", "counted_as", "funder", "self_funded",
  "stream_size_usdc", "credited_usdc", "returned_usdc", "rounding_dust_usdc", "duration_secs", "active_secs_at_settle", "full_duration",
  "started_utc", "settled_utc", "funded_block", "settled_block", "funded_tx", "settled_tx", "funded_tx_link", "settled_tx_link", "client_label_category",
] as const;

/** Settled streams only (Completed or Reclaimed): the ones with a recorded outcome. */
export function streamsCsv(rows: readonly ClassifiedRow[], proofs: ReadonlyMap<string, RowProof>, ctx: ReceiptContext): string {
  const settled = rows.filter((c) => c.row.status === 3 || c.row.status === 4);
  return toCsv(STREAM_HEADER, settled.map((c) => {
    const r = c.row;
    const p = proofs.get(r.streamId.toString());
    return [
      ctx.chainId, ctx.chainName, ctx.agentId, ctx.agentName, r.streamId, OUTCOME[r.status] ?? r.status, BUCKET_LABELS[c.bucket], r.funder, r.selfFunded ? "yes" : "no",
      formatUsdcAmount(r.totalAmount), formatUsdcAmount(r.agentEarnedNow), formatUsdcAmount(r.livenessRefund), formatUsdcAmount(roundingDust(r)), r.durationSecs,
      r.status === 3 ? r.activeElapsedAtSettle : "", r.status === 3 ? (r.fullDuration ? "yes" : "no") : "",
      r.startTime > 0n ? utc(Number(r.startTime)) : "", r.settledAt > 0n ? utc(Number(r.settledAt)) : "",
      r.proposedBlock, r.settledBlock, p?.proposedTx ?? "", p?.settledTx ?? "",
      p?.proposedTx ? txLink(ctx.chainId, p.proposedTx) : "", p?.settledTx ? txLink(ctx.chainId, p.settledTx) : "",
      r.tagged ? r.category : "",
    ];
  }));
}

const HEARTBEAT_HEADER = ["chain_id", "chain", "agent_id", "agent_name", "stream_id", "kind", "time_utc", "block", "log_index", "tx", "tx_link"] as const;

export function heartbeatsCsv(beats: readonly HeartbeatRow[], ctx: ReceiptContext): string {
  return toCsv(HEARTBEAT_HEADER, beats.map((b) => [
    ctx.chainId, ctx.chainName, ctx.agentId, ctx.agentName, b.streamId, b.kind === "initial" ? "initial (stream start, no score)" : "regular",
    b.timestamp > 0 ? utc(b.timestamp) : "", b.block, b.index, b.txHash, txLink(ctx.chainId, b.txHash),
  ]));
}

/** Runs `fn` over items with at most `limit` in flight (the public RPCs allow only a few requests per second). */
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
  return out;
}

// ── Share badge ────────────────────────────────────────────────────────────

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
/** A name that is safe inside HTML and Markdown: plain letters, digits and a few separators. */
export function badgeName(name: string, agentId: bigint | string): string {
  const cleaned = name.replace(/[^A-Za-z0-9 ._-]/g, "").replace(/\s+/g, " ").trim().slice(0, 32);
  return cleaned || `Agent #${agentId.toString()}`;
}

/** The network name, cleaned the same way, so nothing in the label can end a Markdown link early. */
const badgeNetwork = (n: string): string => n.replace(/[^A-Za-z0-9 ._-]/g, "").replace(/\s+/g, " ").trim().slice(0, 32) || "network";

/**
 * Link snippets for a README or website. They carry no numbers: the badge is only a link, so the stats a visitor
 * sees are always the live ones on the passport, never a stale copy.
 */
export function badgeSnippets(p: { chainId: number; agentId: bigint; agentName: string; chainName: string; base?: string }): { url: string; html: string; markdown: string; text: string } {
  const url = `${(p.base ?? PASSPORT_BASE_URL).replace(/\/+$/, "")}/agent/${p.chainId}/${p.agentId.toString()}`;
  const label = `PulseRank Passport: ${badgeName(p.agentName, p.agentId)} (${badgeNetwork(p.chainName)})`;
  return {
    url,
    html: `<a href="${escapeHtml(url)}" target="_blank" rel="noopener" style="display:inline-block;padding:4px 12px;border-radius:999px;background:#0284c7;color:#ffffff;font:600 12px/1.5 system-ui,sans-serif;text-decoration:none">${escapeHtml(label)}</a>`,
    // The name and network were reduced to plain letters, digits and . _ - so the label needs no escaping.
    markdown: `[${label}](${url})`,
    text: `${label} - ${url}`,
  };
}
