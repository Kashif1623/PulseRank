// Local checks of Valid8 receipts: Ed25519 signatures against the issuer's published JWKS. Pure (no network), so it is tested
// with Valid8's own conformance vectors and a real receipt.
import { ed25519 } from "@noble/curves/ed25519";
import { hexToBytes, sha256, toBytes } from "viem";
import { canonicalJsonV1, canonicalizeJcs } from "./jcs";


type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);

function b64urlToBytes(s: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) return null;
  try {
    const pad = "=".repeat((4 - (s.length % 4)) % 4);
    const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch { return null; }
}
const bytesToB64url = (b: Uint8Array): string => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** The one published Ed25519 key with this kid, as 32 raw bytes. Null when it is missing, duplicated, of another type or not canonical. */
export function findPublishedKey(jwks: unknown, kid: unknown): Uint8Array | null {
  if (!isRec(jwks) || !Array.isArray(jwks.keys) || typeof kid !== "string") return null;
  const matches = jwks.keys.filter((k) => isRec(k) && k.kid === kid);
  if (matches.length !== 1) return null;
  const jwk = matches[0] as Rec;
  if (jwk.kty !== "OKP" || jwk.crv !== "Ed25519" || typeof jwk.x !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(jwk.x)) return null;
  const raw = b64urlToBytes(jwk.x);
  return raw && raw.length === 32 && bytesToB64url(raw) === jwk.x ? raw : null;
}

function edVerify(pub: Uint8Array, message: Uint8Array, sig: Uint8Array): boolean {
  try { return sig.length === 64 && pub.length === 32 && ed25519.verify(sig, message, pub); } catch { return false; }
}

// ── Mode 1 receipt-first (x402 PR #4953): Ed25519 over the raw 32-byte digest = sha256(JCS(receipt without "signature")) ──────

export type Mode1SignatureResult = "SIGNATURE_VALID" | "NOT_CANONICAL" | "MISSING_ALGORITHM" | "WRONG_ALGORITHM" | "KEY_NOT_PUBLISHED" | "BAD_SIGNATURE";

const absent = (v: unknown) => v === undefined || v === null || v === "";

/** Only the signature part of Mode 1 (digest, algorithm, published key, signature). Payment binding is out of scope here. */
export function verifyMode1Signature(receipt: unknown, jwks: unknown): Mode1SignatureResult {
  if (!isRec(receipt)) return "NOT_CANONICAL";
  const { signature, ...unsigned } = receipt;
  let digest: Uint8Array;
  try { digest = hexToBytes(sha256(toBytes(canonicalizeJcs(unsigned)))); } catch { return "NOT_CANONICAL"; }
  if (absent(receipt.alg)) return "MISSING_ALGORITHM";
  if (receipt.alg !== "Ed25519") return "WRONG_ALGORITHM";
  const key = findPublishedKey(jwks, receipt.keyId);
  if (!key) return "KEY_NOT_PUBLISHED";
  if (typeof signature !== "string" || !/^0x[0-9a-f]{128}$/.test(signature)) return "BAD_SIGNATURE";
  return edVerify(key, digest, hexToBytes(signature as `0x${string}`)) ? "SIGNATURE_VALID" : "BAD_SIGNATURE";
}

// ── Pre-Settlement Clearance Receipt (the object /api/x402/clearance/verify returns) ─────────────────────────────────────

export type ClearanceFailure =
  | "receipt_malformed" | "signature_missing" | "key_not_published" | "receipt_hash_mismatch" | "signature_malformed" | "signature_invalid";

export interface ClearanceSignatureCheck { valid: boolean; reason: ClearanceFailure | null; keyId: string | null }

/** sha256 of the canonical receipt without "signature" and "receiptHash". */
export function clearanceReceiptHash(receipt: Rec): string {
  const { signature: _s, receiptHash: _h, ...unsigned } = receipt;
  return sha256(toBytes(canonicalJsonV1(unsigned)));
}

export function verifyClearanceSignature(receipt: unknown, jwks: unknown): ClearanceSignatureCheck {
  if (!isRec(receipt)) return { valid: false, reason: "receipt_malformed", keyId: null };
  const sig = receipt.signature;
  if (!isRec(sig) || sig.algorithm !== "Ed25519" || typeof sig.value !== "string") return { valid: false, reason: "signature_missing", keyId: null };
  const keyId = typeof sig.keyId === "string" ? sig.keyId : null;
  const key = findPublishedKey(jwks, keyId);
  if (!key) return { valid: false, reason: "key_not_published", keyId };
  if (typeof receipt.receiptHash === "string" && receipt.receiptHash && clearanceReceiptHash(receipt).toLowerCase() !== receipt.receiptHash.toLowerCase()) {
    return { valid: false, reason: "receipt_hash_mismatch", keyId };
  }
  const bytes = b64urlToBytes(sig.value);
  if (!bytes) return { valid: false, reason: "signature_malformed", keyId };
  const { signature: _drop, ...unsigned } = receipt;
  return edVerify(key, toBytes(canonicalJsonV1(unsigned)), bytes)
    ? { valid: true, reason: null, keyId }
    : { valid: false, reason: "signature_invalid", keyId };
}

/** Expired when expiresAt is missing, unreadable or not after "now". */
export function isReceiptExpired(expiresAt: unknown, nowMs: number): boolean {
  const t = typeof expiresAt === "string" ? Date.parse(expiresAt) : NaN;
  return !Number.isFinite(t) || t <= nowMs;
}

