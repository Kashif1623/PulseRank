// Builds the "Valid8 Clearance Receipts" block: look up the receipts where the agent's wallets are the payer, and check each
// signature HERE against Valid8's published keys. Read-only; it never touches a score. A receipt that is missing, unreadable,
// for another wallet or fails its signature is simply "none": the page never shows an error for it.
import { fetchJwks, lookupByWallet, receiptVerifyUrl, type Valid8Deps } from "./api";
import { MAX_RECEIPTS_PER_AGENT, VALID8_RECEIPT_NOTES, type ReceiptCandidate, type ReceiptLookup } from "./config";
import { isReceiptExpired, verifyClearanceSignature } from "./verify";

export type Decision = "allow" | "deny" | "review";

export interface SignedReceipt {
  status: "signed";
  id: string;
  note?: string;
  receiptHash: string | null;
  decision: Decision | null;
  issuedAt: string | null;
  expiresAt: string | null;
  /** How long this receipt was valid, from its own signed times. Valid8 issues 30 seconds up to days. */
  lifetimeSecs: number | null;
  /** The payment window has closed. By design: the signature and the check result stay valid. */
  expired: boolean;
  keyId: string | null;
  /** The receipt's own network, as signed (for example eip155:8453). Never relabelled. */
  network: string | null;
  ofac: string | null;
  verifyUrl: string;
}
export interface MissingReceipt { status: "none"; id: string; reason: "not_found" | "unavailable" | "key_unavailable" | "bad_signature" | "wrong_wallet" }
export type ReceiptItem = SignedReceipt | MissingReceipt;

export interface Valid8Block { items: ReceiptItem[]; signed: SignedReceipt[]; checked: number }

export interface LoadContext { chainId: number; agentId: bigint; wallets: readonly string[] }
export interface LoadDeps extends Valid8Deps { lookup?: ReceiptLookup }

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : null);
const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 && v.length < 400 ? v : null);

export function describeSigned(id: string, receipt: Rec, keyId: string | null, nowMs: number): SignedReceipt {
  const policy = rec(receipt.policy);
  const d = policy?.decision;
  const standing = rec(receipt.standing);
  const payment = rec(receipt.payment);
  const issuedAt = str(receipt.issuedAt);
  const expiresAt = str(receipt.expiresAt);
  return {
    status: "signed",
    id,
    note: VALID8_RECEIPT_NOTES[id],
    receiptHash: str(receipt.receiptHash),
    decision: d === "allow" || d === "deny" || d === "review" ? d : null,
    issuedAt,
    expiresAt,
    lifetimeSecs: lifetimeSecs(issuedAt, expiresAt),
    expired: isReceiptExpired(expiresAt, nowMs),
    keyId,
    network: str(payment?.network),
    ofac: str(standing?.ofacStatus),
    verifyUrl: receiptVerifyUrl(id),
  };
}

/** How long a receipt was valid, in whole seconds. Null when either time cannot be read. */
export function lifetimeSecs(issuedAt: string | null, expiresAt: string | null): number | null {
  const a = issuedAt ? Date.parse(issuedAt) : NaN, b = expiresAt ? Date.parse(expiresAt) : NaN;
  return Number.isFinite(a) && Number.isFinite(b) && b >= a ? Math.round((b - a) / 1000) : null;
}

/** "30 seconds", "5 minutes", "1 hour", "1 day", "7 days": the largest unit that divides the lifetime evenly. */
export function formatLifetime(secs: number | null): string | null {
  if (secs === null || !Number.isFinite(secs) || secs < 0) return null;
  const units: [number, string][] = [[86400, "day"], [3600, "hour"], [60, "minute"], [1, "second"]];
  for (const [size, name] of units) {
    if (secs >= size && secs % size === 0) { const n = secs / size; return `${n} ${name}${n === 1 ? "" : "s"}`; }
  }
  return `${secs} seconds`;
}

/** "2026-12-31 16:34 UTC", or null when the time cannot be read. */
export function formatUtc(iso: string | null): string | null {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? `${new Date(t).toISOString().slice(0, 16).replace("T", " ")} UTC` : null;
}

const NETWORK_NAMES: Record<string, string> = { "eip155:8453": "Base mainnet", "eip155:84532": "Base Sepolia (test network)" };

/** The receipt's real network in words, always with its CAIP-2 id. An unknown network is shown as the id alone. */
export function networkLabel(caip2: string | null): string | null {
  if (!caip2) return null;
  const name = NETWORK_NAMES[caip2];
  return name ? `${name}, ${caip2}` : caip2;
}

const payerOf = (receipt: Rec): string | null => str(rec(receipt.payment)?.payer)?.toLowerCase() ?? null;

/** Newest first by the receipt's own issue time; ties keep the order they were found in. */
function issuedMs(c: ReceiptCandidate): number {
  const t = Date.parse(str(rec(c.receipt)?.issuedAt) ?? "");
  return Number.isFinite(t) ? t : 0;
}

export async function loadValid8Receipts(ctx: LoadContext, deps: LoadDeps = {}): Promise<Valid8Block> {
  let found: readonly ReceiptCandidate[] = [];
  try { found = await (deps.lookup ?? ((c) => lookupByWallet(c, deps)))({ chainId: ctx.chainId, agentId: ctx.agentId, wallets: ctx.wallets }); } catch { found = []; }

  // One entry per receipt (the owner's and the payout wallet's answers can overlap), newest first, at most 10 per agent.
  const seen = new Set<string>();
  const unique = found.filter((c) => (seen.has(c.id) ? false : (seen.add(c.id), true)));
  const candidates = unique.map((c, i) => ({ c, i })).sort((x, y) => issuedMs(y.c) - issuedMs(x.c) || x.i - y.i).map((x) => x.c).slice(0, MAX_RECEIPTS_PER_AGENT);
  if (candidates.length === 0) return { items: [], signed: [], checked: 0 };

  const wallets = new Set(ctx.wallets.map((w) => w.toLowerCase()));
  const now = deps.now ?? Date.now;
  const jwks = await fetchJwks(deps);

  const items = candidates.map((c): ReceiptItem => {
    try {
      const receipt = rec(c.receipt);
      if (!receipt || receipt.receiptId !== c.id) return { status: "none", id: c.id, reason: "not_found" };
      const payer = payerOf(receipt);
      if (!payer || !wallets.has(payer)) return { status: "none", id: c.id, reason: "wrong_wallet" };
      if (!jwks) return { status: "none", id: c.id, reason: "key_unavailable" };
      const check = verifyClearanceSignature(receipt, jwks);
      if (!check.valid) return { status: "none", id: c.id, reason: check.reason === "key_not_published" ? "key_unavailable" : "bad_signature" };
      return describeSigned(c.id, receipt, check.keyId, now());
    } catch {
      return { status: "none", id: c.id, reason: "unavailable" };
    }
  });
  const signed = items.filter((i): i is SignedReceipt => i.status === "signed");
  return { items, signed, checked: items.length };
}
