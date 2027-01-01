import { ed25519 } from "@noble/curves/ed25519";
import { toBytes } from "viem";
import { canonicalJsonV1 } from "../../src/valid8/jcs";
import { clearanceReceiptHash } from "../../src/valid8/verify";
import { VALID8_JWKS_URL } from "../../src/valid8/api";

export const OWNER = "0x9dD4F35Db441DE4aD0a23e4862F273aB80737730";
export const OTHER = "0x00000000000000000000000000000000000000aa";

// ── receipts we sign ourselves (a test key), so Base Sepolia, long lifetimes and bad receipts can be tested ───────────────
const priv = ed25519.utils.randomPrivateKey();
const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const testJwks = { keys: [{ kty: "OKP", crv: "Ed25519", kid: "test-key", x: b64u(ed25519.getPublicKey(priv)) }] };
/** A receipt object as the tests build and edit it. */
export interface TestReceipt { receiptId: string; issuedAt: string; expiresAt: string; receiptHash?: string; payment: { network: string; payer: string; payTo: string; amount: string }; standing: { status: string; ofacStatus: string }; policy: { decision: string }; signature?: { algorithm: string; keyId: string; value: string } }
export interface Mint { id: string; payTo?: string; network?: string; payer?: string; issuedAt?: string; ttl?: number; decision?: string }
export function mint(o: Mint): TestReceipt {
  const issued = Date.parse(o.issuedAt ?? "2026-12-31T10:00:00Z");
  const receipt: TestReceipt = {
    receiptSchemaVersion: "1", receiptId: o.id, issuedAt: new Date(issued).toISOString(), expiresAt: new Date(issued + (o.ttl ?? 30) * 1000).toISOString(),
    payment: { network: o.network ?? "eip155:84532", payer: (o.payer ?? OWNER).toLowerCase(), payTo: (o.payTo ?? OTHER).toLowerCase(), amount: "1000" },
    standing: { status: "allow", ofacStatus: "not_detected" }, policy: { decision: o.decision ?? "allow" },
  };
  receipt.receiptHash = clearanceReceiptHash(receipt);
  receipt.signature = { algorithm: "Ed25519", keyId: "test-key", value: b64u(ed25519.sign(toBytes(canonicalJsonV1(receipt)), priv)) };
  return receipt;
}
export const item = (r: TestReceipt) => ({ receiptId: r.receiptId, issuedAt: r.issuedAt, network: r.payment.network, decision: r.policy.decision, receipt: r });
export const id = (n: number) => `v8clr_${n.toString(16).padStart(24, "0")}`;


export interface Call { url: string; method: string }
/** key is "<wallet lower>" or "<wallet lower>#<cursor>" */
export interface Pages { [key: string]: { items: unknown[]; nextCursor?: string | null } }
export function fakeFetch(pages: Pages = {}, jwks: unknown = testJwks, failWallet?: (address: string) => boolean) {
  const calls: Call[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: init?.method ?? "GET" });
    if (url === VALID8_JWKS_URL) return new Response(JSON.stringify(jwks), { status: 200 });
    if (url.startsWith("https://quicksilveralgo.com/api/x402/clearance/by-wallet")) {
      const u = new URL(url);
      const address = u.searchParams.get("address") ?? "";
      if (failWallet?.(address)) return new Response("no", { status: 500 });
      const key = address + (u.searchParams.get("cursor") ? `#${u.searchParams.get("cursor")}` : "");
      const page = pages[key] ?? { items: [] };
      return new Response(JSON.stringify({ ok: true, items: page.items, limit: 10, role: "payer", nextCursor: page.nextCursor ?? null, lookup: "free" }), { status: 200 });
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  return { impl, calls };
}
