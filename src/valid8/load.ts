// Builds the "Valid8 Clearance Receipts" block: look up the known receipts for an agent, fetch each, and check its Ed25519 signature
// HERE against Valid8's published keys. Read-only; it never touches a score. A receipt that is missing, unreadable, for another wallet
// or fails its signature is simply "none": the page never shows an error for it.
import { fetchJwks, fetchReceipt, receiptVerifyUrl, type Valid8Deps } from "./api";
import { lookupConfiguredReceipts, MAX_RECEIPTS_PER_AGENT, type KnownReceipt, type ReceiptLookup } from "./config";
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
  /** Receipts last about 30 seconds, so a stored one is almost always expired. That is normal, not a failure. */
  expired: boolean;
  keyId: string | null;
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

export function describeSigned(known: KnownReceipt, receipt: Rec, keyId: string | null, nowMs: number): SignedReceipt {
  const policy = rec(receipt.policy);
  const d = policy?.decision;
  const standing = rec(receipt.standing);
  const payment = rec(receipt.payment);
  const expiresAt = str(receipt.expiresAt);
  return {
    status: "signed",
    id: known.id,
    note: known.note,
    receiptHash: str(receipt.receiptHash),
    decision: d === "allow" || d === "deny" || d === "review" ? d : null,
    issuedAt: str(receipt.issuedAt),
    expiresAt,
    expired: isReceiptExpired(expiresAt, nowMs),
    keyId,
    network: str(payment?.network),
    ofac: str(standing?.ofacStatus),
    verifyUrl: receiptVerifyUrl(known.id),
  };
}

/** How long a receipt was valid, in whole seconds. Null when either time cannot be read. */
export function lifetimeSecs(issuedAt: string | null, expiresAt: string | null): number | null {
  const a = issuedAt ? Date.parse(issuedAt) : NaN, b = expiresAt ? Date.parse(expiresAt) : NaN;
  return Number.isFinite(a) && Number.isFinite(b) && b >= a ? Math.round((b - a) / 1000) : null;
}

/** "2026-12-31 16:34 UTC", or null when the time cannot be read. */
export function formatUtc(iso: string | null): string | null {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? `${new Date(t).toISOString().slice(0, 16).replace("T", " ")} UTC` : null;
}

const payerOf = (receipt: Rec): string | null => str(rec(receipt.payment)?.payer)?.toLowerCase() ?? null;

export async function loadValid8Receipts(ctx: LoadContext, deps: LoadDeps = {}): Promise<Valid8Block> {
  let known: readonly KnownReceipt[] = [];
  try { known = (await (deps.lookup ?? lookupConfiguredReceipts)({ chainId: ctx.chainId, agentId: ctx.agentId, wallets: ctx.wallets })).slice(0, MAX_RECEIPTS_PER_AGENT); } catch { known = []; }
  if (known.length === 0) return { items: [], signed: [], checked: 0 };

  const wallets = new Set(ctx.wallets.map((w) => w.toLowerCase()));
  const now = deps.now ?? Date.now;
  const jwks = await fetchJwks(deps);

  const items = await Promise.all(known.map(async (k): Promise<ReceiptItem> => {
    try {
      const got = await fetchReceipt(k.id, deps);
      if (got.status === "missing") return { status: "none", id: k.id, reason: "not_found" };
      if (got.status === "error") return { status: "none", id: k.id, reason: "unavailable" };
      const receipt = rec(got.receipt);
      if (!receipt || receipt.receiptId !== k.id) return { status: "none", id: k.id, reason: "not_found" };
      const payer = payerOf(receipt);
      if (!payer || !wallets.has(payer)) return { status: "none", id: k.id, reason: "wrong_wallet" };
      if (!jwks) return { status: "none", id: k.id, reason: "key_unavailable" };
      const check = verifyClearanceSignature(receipt, jwks);
      if (!check.valid) return { status: "none", id: k.id, reason: check.reason === "key_not_published" ? "key_unavailable" : "bad_signature" };
      return describeSigned(k, receipt, check.keyId, now());
    } catch {
      return { status: "none", id: k.id, reason: "unavailable" };
    }
  }));
  const signed = items.filter((i): i is SignedReceipt => i.status === "signed");
  return { items, signed, checked: items.length };
}
