import { beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { ed25519 } from "@noble/curves/ed25519";
import { toBytes } from "viem";
import { byWalletUrl, clearValid8Cache, fetchWalletPage, MAX_WALLET_PAGES, VALID8_JWKS_URL } from "../../src/valid8/api";
import { MAX_RECEIPTS_PER_AGENT, RECEIPT_ID, VALID8_RECEIPT_NOTES, type ReceiptLookup } from "../../src/valid8/config";
import { canonicalJsonV1 } from "../../src/valid8/jcs";
import { describeSigned, formatLifetime, formatUtc, lifetimeSecs, loadValid8Receipts, networkLabel } from "../../src/valid8/load";
import { clearanceReceiptHash } from "../../src/valid8/verify";

const j = (f: string) => JSON.parse(readFileSync(new URL(`./fixtures/${f}`, import.meta.url), "utf8"));
const realJwks = j("jwks.json");
const byWallet4 = j("by-wallet-agent4.json");   // Valid8's real answer for agent 84532:4's wallet: two receipts, both eip155:8453

const OWNER = "0x9dD4F35Db441DE4aD0a23e4862F273aB80737730";
const PAYOUT = "0x00000000000000000000000000000000000000Bb";
const OTHER = "0x00000000000000000000000000000000000000aa";
const ctx = { chainId: 84532, agentId: 4n, wallets: [OWNER, OWNER] };
const NOW = Date.parse("2027-01-01T12:00:00Z");

// ── receipts we sign ourselves (a test key), so Base Sepolia, long lifetimes and bad receipts can be tested ───────────────
const priv = ed25519.utils.randomPrivateKey();
const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const testJwks = { keys: [{ kty: "OKP", crv: "Ed25519", kid: "test-key", x: b64u(ed25519.getPublicKey(priv)) }] };
/** A receipt object as the tests build and edit it. */
interface TestReceipt { receiptId: string; issuedAt: string; expiresAt: string; receiptHash?: string; payment: { network: string; payer: string; payTo: string; amount: string }; standing: { status: string; ofacStatus: string }; policy: { decision: string }; signature?: { algorithm: string; keyId: string; value: string } }
interface Mint { id: string; network?: string; payer?: string; issuedAt?: string; ttl?: number; decision?: string }
function mint(o: Mint): TestReceipt {
  const issued = Date.parse(o.issuedAt ?? "2026-12-31T10:00:00Z");
  const receipt: TestReceipt = {
    receiptSchemaVersion: "1", receiptId: o.id, issuedAt: new Date(issued).toISOString(), expiresAt: new Date(issued + (o.ttl ?? 30) * 1000).toISOString(),
    payment: { network: o.network ?? "eip155:84532", payer: (o.payer ?? OWNER).toLowerCase(), payTo: OTHER, amount: "1000" },
    standing: { status: "allow", ofacStatus: "not_detected" }, policy: { decision: o.decision ?? "allow" },
  };
  receipt.receiptHash = clearanceReceiptHash(receipt);
  receipt.signature = { algorithm: "Ed25519", keyId: "test-key", value: b64u(ed25519.sign(toBytes(canonicalJsonV1(receipt)), priv)) };
  return receipt;
}
const item = (r: TestReceipt) => ({ receiptId: r.receiptId, issuedAt: r.issuedAt, network: r.payment.network, decision: r.policy.decision, receipt: r });
const id = (n: number) => `v8clr_${n.toString(16).padStart(24, "0")}`;

interface Call { url: string; method: string }
interface Pages { [key: string]: { items: unknown[]; nextCursor?: string | null } }
/** key is "<wallet lower>" or "<wallet lower>#<cursor>" */
function fakeFetch(opts: { pages?: Pages; jwks?: unknown; jwksStatus?: number; walletStatus?: number; walletBody?: string; throwOnWallet?: boolean } = {}) {
  const calls: Call[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: init?.method ?? "GET" });
    if (url === VALID8_JWKS_URL) return new Response(JSON.stringify(opts.jwks ?? realJwks), { status: opts.jwksStatus ?? 200 });
    if (url.startsWith("https://quicksilveralgo.com/api/x402/clearance/by-wallet")) {
      if (opts.throwOnWallet) throw new Error("offline");
      if (opts.walletBody !== undefined) return new Response(opts.walletBody, { status: opts.walletStatus ?? 200 });
      if (opts.walletStatus && opts.walletStatus !== 200) return new Response(JSON.stringify({ error: "rate_limited" }), { status: opts.walletStatus });
      const u = new URL(url);
      const key = u.searchParams.get("address") + (u.searchParams.get("cursor") ? `#${u.searchParams.get("cursor")}` : "");
      const page = opts.pages?.[key] ?? { items: [] };
      return new Response(JSON.stringify({ ok: true, items: page.items, limit: 10, role: "payer", nextCursor: page.nextCursor ?? null, lookup: "free" }), { status: 200 });
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  return { impl, calls };
}
beforeEach(() => clearValid8Cache());

describe("agent 84532:4: Valid8's real answer for its wallet", () => {
  const pages = { [OWNER.toLowerCase()]: { items: byWallet4.items } };
  test("both receipts are verified here, newest first, each with its real network (eip155:8453, Base mainnet)", async () => {
    const f = fakeFetch({ pages });
    const b = await loadValid8Receipts(ctx, { fetchImpl: f.impl, now: () => NOW });
    expect(b.signed.map((r) => r.id)).toEqual(["v8clr_59aaa1637a5b8a29acc226e5", "v8clr_f7b1606f42e0c8b645e1a334"]);
    for (const r of b.signed) {
      expect(r).toMatchObject({ status: "signed", network: "eip155:8453", decision: "allow", keyId: "v8clr_070800ab3b1ac135", lifetimeSecs: 30, expired: true });
      expect(networkLabel(r.network)).toBe("Base mainnet, eip155:8453");
      expect(networkLabel(r.network)).not.toMatch(/sepolia/i);
    }
  });
  test("the demo note stays on the receipt PulseRank requested, and only on that one", async () => {
    const b = await loadValid8Receipts(ctx, { fetchImpl: fakeFetch({ pages }).impl, now: () => NOW });
    expect(b.signed.find((r) => r.id === "v8clr_f7b1606f42e0c8b645e1a334")!.note).toBe(VALID8_RECEIPT_NOTES.v8clr_f7b1606f42e0c8b645e1a334);
    expect(b.signed.find((r) => r.id === "v8clr_59aaa1637a5b8a29acc226e5")!.note).toBeUndefined();
  });
  test("one wallet (owner = payout) is asked once, for payer receipts, 10 at most, with read-only GETs", async () => {
    const f = fakeFetch({ pages });
    await loadValid8Receipts(ctx, { fetchImpl: f.impl, now: () => NOW });
    const wallet = f.calls.filter((c) => c.url.includes("/by-wallet"));
    expect(wallet).toHaveLength(1);
    const u = new URL(wallet[0].url);
    expect(u.origin + u.pathname).toBe("https://quicksilveralgo.com/api/x402/clearance/by-wallet");
    expect(Object.fromEntries(u.searchParams)).toEqual({ address: OWNER.toLowerCase(), role: "payer", limit: "10" });
    expect(f.calls.every((c) => c.method === "GET")).toBe(true);
    expect(f.calls.every((c) => c.url.startsWith("https://quicksilveralgo.com/api/x402/clearance/by-wallet?") || c.url === VALID8_JWKS_URL)).toBe(true);
    expect(f.calls.some((c) => /issue|authorize|precheck|receipts\b|x402\/(?!clearance\/by-wallet)/.test(c.url.replace("https://quicksilveralgo.com/api/x402/clearance/by-wallet", "")))).toBe(false);
  });
});

describe("receipts for Base Sepolia (eip155:84532) and longer lifetimes", () => {
  test("a Base Sepolia receipt shows its own network; mainnet ones keep theirs; nothing is relabelled", async () => {
    const sep = mint({ id: id(1), network: "eip155:84532", issuedAt: "2026-12-31T11:00:00Z" });
    const main = mint({ id: id(2), network: "eip155:8453", issuedAt: "2026-12-31T10:00:00Z" });
    const f = fakeFetch({ jwks: testJwks, pages: { [OWNER.toLowerCase()]: { items: [item(sep), item(main)] } } });
    const b = await loadValid8Receipts(ctx, { fetchImpl: f.impl, now: () => NOW });
    expect(b.signed.map((r) => [r.id, r.network])).toEqual([[id(1), "eip155:84532"], [id(2), "eip155:8453"]]);
    expect(networkLabel("eip155:84532")).toBe("Base Sepolia (test network), eip155:84532");
    expect(networkLabel("eip155:8453")).toBe("Base mainnet, eip155:8453");
    expect(networkLabel("eip155:137")).toBe("eip155:137");
    expect(networkLabel(null)).toBeNull();
  });
  test("each receipt's own lifetime decides if its payment window is still open", async () => {
    const day = mint({ id: id(3), ttl: 86400, issuedAt: "2027-01-01T06:00:00Z" });      // open until Jan 2, 06:00
    const short = mint({ id: id(4), ttl: 30, issuedAt: "2027-01-01T06:00:00Z" });
    const f = fakeFetch({ jwks: testJwks, pages: { [OWNER.toLowerCase()]: { items: [item(day), item(short)] } } });
    const b = await loadValid8Receipts(ctx, { fetchImpl: f.impl, now: () => NOW });
    const byId = Object.fromEntries(b.signed.map((r) => [r.id, r]));
    expect(byId[id(3)]).toMatchObject({ lifetimeSecs: 86400, expired: false });
    expect(byId[id(4)]).toMatchObject({ lifetimeSecs: 30, expired: true });
  });
  test("deny and review decisions are kept, and are still 'verified' because the signature is", async () => {
    const f = fakeFetch({ jwks: testJwks, pages: { [OWNER.toLowerCase()]: { items: [item(mint({ id: id(5), decision: "deny" })), item(mint({ id: id(6), decision: "review" }))] } } });
    const b = await loadValid8Receipts(ctx, { fetchImpl: f.impl, now: () => NOW });
    expect(b.signed.map((r) => r.decision).sort()).toEqual(["deny", "review"]);
  });
});

describe("wallets, duplicates and the limit of 10", () => {
  test("owner and payout are both asked once each; a receipt that comes back twice is shown once", async () => {
    const a = mint({ id: id(1), issuedAt: "2026-12-31T10:00:00Z" });
    const both = mint({ id: id(2), payer: OWNER, issuedAt: "2026-12-31T11:00:00Z" });
    const p = mint({ id: id(3), payer: PAYOUT, issuedAt: "2026-12-31T12:00:00Z" });
    const f = fakeFetch({ jwks: testJwks, pages: { [OWNER.toLowerCase()]: { items: [item(both), item(a)] }, [PAYOUT.toLowerCase()]: { items: [item(p), item(both)] } } });
    const b = await loadValid8Receipts({ ...ctx, wallets: [OWNER, PAYOUT, OWNER.toUpperCase().replace("0X", "0x"), PAYOUT] }, { fetchImpl: f.impl, now: () => NOW });
    expect(f.calls.filter((c) => c.url.includes("/by-wallet")).map((c) => new URL(c.url).searchParams.get("address")).sort()).toEqual([OWNER.toLowerCase(), PAYOUT.toLowerCase()].sort());
    expect(b.signed.map((r) => r.id)).toEqual([id(3), id(2), id(1)]);          // newest first, no repeat
  });
  test("at most 10 receipts per agent, the newest ten", async () => {
    const many = Array.from({ length: 15 }, (_, i) => mint({ id: id(100 + i), issuedAt: new Date(Date.parse("2026-12-01T00:00:00Z") + i * 3600_000).toISOString() }));
    const f = fakeFetch({ jwks: testJwks, pages: { [OWNER.toLowerCase()]: { items: many.map(item), nextCursor: "more" } } });
    const b = await loadValid8Receipts(ctx, { fetchImpl: f.impl, now: () => NOW });
    expect(MAX_RECEIPTS_PER_AGENT).toBe(10);
    expect(b.signed).toHaveLength(10);
    expect(b.signed[0].id).toBe(id(114));
    expect(b.signed[9].id).toBe(id(105));
    expect(f.calls.filter((c) => c.url.includes("/by-wallet"))).toHaveLength(1);      // a full first page: no cursor is followed
  });
  test("a cursor is followed only while the list is short, and never more than a few pages", async () => {
    const r = (n: number) => item(mint({ id: id(200 + n), issuedAt: new Date(Date.parse("2026-12-01T00:00:00Z") + n * 3600_000).toISOString() }));
    const f = fakeFetch({ jwks: testJwks, pages: { [OWNER.toLowerCase()]: { items: [r(3), r(2)], nextCursor: "c1" }, [`${OWNER.toLowerCase()}#c1`]: { items: [r(1)], nextCursor: null } } });
    const b = await loadValid8Receipts(ctx, { fetchImpl: f.impl, now: () => NOW });
    expect(b.signed.map((s) => s.id)).toEqual([id(203), id(202), id(201)]);
    const w = f.calls.filter((c) => c.url.includes("/by-wallet"));
    expect(w).toHaveLength(2);
    expect(new URL(w[1].url).searchParams.get("cursor")).toBe("c1");
    // a server that never stops paging cannot make the page send more than MAX_WALLET_PAGES requests
    clearValid8Cache();
    const endless = fakeFetch({ jwks: testJwks, pages: Object.fromEntries(["", "#c", "#c"].map((s, i) => [`${OWNER.toLowerCase()}${i === 0 ? "" : s}`, { items: [], nextCursor: "c" }])) });
    await loadValid8Receipts(ctx, { fetchImpl: endless.impl, now: () => NOW });
    expect(endless.calls.filter((c) => c.url.includes("/by-wallet")).length).toBeLessThanOrEqual(MAX_WALLET_PAGES);
  });
});

describe("no signal: invalid, foreign and failed", () => {
  const w = OWNER.toLowerCase();
  test("a receipt with a bad signature is dropped, the good ones stay", async () => {
    const good = mint({ id: id(1) });
    const tampered = mint({ id: id(2) }); tampered.policy.decision = "deny";
    const badSig = mint({ id: id(3) }); badSig.signature.value = "AAAA" + badSig.signature.value.slice(4);
    const b = await loadValid8Receipts(ctx, { fetchImpl: fakeFetch({ jwks: testJwks, pages: { [w]: { items: [item(good), item(tampered), item(badSig)] } } }).impl, now: () => NOW });
    expect(b.signed.map((r) => r.id)).toEqual([id(1)]);
    expect(b.items.filter((i) => i.status === "none").map((i) => (i as { reason: string }).reason).sort()).toEqual(["bad_signature", "bad_signature"]);
  });
  test("a receipt for another wallet is dropped, even with a perfect signature", async () => {
    const foreign = mint({ id: id(4), payer: OTHER });
    const b = await loadValid8Receipts(ctx, { fetchImpl: fakeFetch({ jwks: testJwks, pages: { [w]: { items: [item(foreign)] } } }).impl, now: () => NOW });
    expect(b.signed).toHaveLength(0);
    expect(b.items[0]).toMatchObject({ reason: "wrong_wallet" });
  });
  test("an item whose id does not match its receipt, or that has no receipt, is dropped", async () => {
    const r = mint({ id: id(5) });
    const b = await loadValid8Receipts(ctx, { fetchImpl: fakeFetch({ jwks: testJwks, pages: { [w]: { items: [{ ...item(r), receiptId: id(6) }, { receiptId: id(7) }, "junk", null, { receiptId: "../../x", receipt: r }] } } }).impl, now: () => NOW });
    expect(b.signed).toHaveLength(0);
  });
  test("a key Valid8 does not publish, or no key list at all, shows nothing as valid", async () => {
    const r = mint({ id: id(8) });
    const pages = { [w]: { items: [item(r)] } };
    expect((await loadValid8Receipts(ctx, { fetchImpl: fakeFetch({ pages }).impl, now: () => NOW })).signed).toHaveLength(0);   // the real key list does not contain the test key
    clearValid8Cache();
    expect((await loadValid8Receipts(ctx, { fetchImpl: fakeFetch({ pages, jwks: testJwks, jwksStatus: 503 }).impl, now: () => NOW })).signed).toHaveLength(0);
  });
  test("failed requests give an empty block and never throw: offline, 429, 500, garbage, wrong shape, too large", async () => {
    const cases: Parameters<typeof fakeFetch>[0][] = [
      { throwOnWallet: true }, { walletStatus: 429 }, { walletStatus: 500 }, { walletBody: "<html>", walletStatus: 200 },
      { walletBody: JSON.stringify({ ok: true, items: "nope" }) }, { walletBody: JSON.stringify([1, 2]) }, { walletBody: "x".repeat(2_000_000) },
    ];
    for (const o of cases) {
      clearValid8Cache();
      const b = await loadValid8Receipts(ctx, { fetchImpl: fakeFetch(o).impl, now: () => NOW });
      expect(b).toEqual({ items: [], signed: [], checked: 0 });
    }
  });
  test("a wallet that fails does not hide the other wallet's receipts", async () => {
    const r = mint({ id: id(9), payer: PAYOUT });
    const f = fakeFetch({ jwks: testJwks, pages: { [PAYOUT.toLowerCase()]: { items: [item(r)] } } });
    const impl = (async (u: RequestInfo | URL, i?: RequestInit) => (String(u).includes(`address=${OWNER.toLowerCase()}`) ? new Response("no", { status: 500 }) : f.impl(u, i))) as typeof fetch;
    const b = await loadValid8Receipts({ ...ctx, wallets: [OWNER, PAYOUT] }, { fetchImpl: impl, now: () => NOW });
    expect(b.signed.map((s) => s.id)).toEqual([id(9)]);
  });
  test("an agent with no wallet address makes no request", async () => {
    const f = fakeFetch();
    expect(await loadValid8Receipts({ ...ctx, wallets: ["", "not-an-address"] }, { fetchImpl: f.impl })).toEqual({ items: [], signed: [], checked: 0 });
    expect(f.calls).toEqual([]);
  });
  test("no receipts found means no key request either", async () => {
    const f = fakeFetch({ pages: {} });
    await loadValid8Receipts(ctx, { fetchImpl: f.impl });
    expect(f.calls.every((c) => c.url.includes("/by-wallet"))).toBe(true);
  });
});

describe("caching and the seam for another source", () => {
  test("answers are reused for five minutes, and a failure is retried sooner", async () => {
    const pages = { [OWNER.toLowerCase()]: { items: byWallet4.items } };
    const f = fakeFetch({ pages });
    let t = NOW;
    await loadValid8Receipts(ctx, { fetchImpl: f.impl, now: () => t });
    const n = f.calls.length;
    t += 60_000;
    await loadValid8Receipts(ctx, { fetchImpl: f.impl, now: () => t });
    expect(f.calls.length).toBe(n);
    t += 5 * 60_000;
    await loadValid8Receipts(ctx, { fetchImpl: f.impl, now: () => t });
    expect(f.calls.length).toBeGreaterThan(n);
    clearValid8Cache();
    const bad = fakeFetch({ walletStatus: 500 });
    let u = NOW;
    await fetchWalletPage(OWNER, {}, { fetchImpl: bad.impl, now: () => u });
    u += 90_000;
    await fetchWalletPage(OWNER, {}, { fetchImpl: bad.impl, now: () => u });
    expect(bad.calls).toHaveLength(2);                                   // the error was remembered for a minute, not five
  });
  test("another lookup can be passed in, and its receipts are checked the same way", async () => {
    const r = mint({ id: id(10) });
    const lookup: ReceiptLookup = async () => [{ id: id(10), receipt: r }];
    const b = await loadValid8Receipts(ctx, { fetchImpl: fakeFetch({ jwks: testJwks }).impl, now: () => NOW, lookup });
    expect(b.signed).toHaveLength(1);
    expect((await loadValid8Receipts(ctx, { lookup: async () => { throw new Error("down"); } })).signed).toEqual([]);
  });
  test("ids are validated and the lookup URL is built from the address only", () => {
    expect(RECEIPT_ID.test(id(1))).toBe(true);
    expect(RECEIPT_ID.test("v8clr_x?y=1")).toBe(false);
    expect(byWalletUrl(OWNER, { limit: 10 })).toBe(`https://quicksilveralgo.com/api/x402/clearance/by-wallet?address=${OWNER.toLowerCase()}&role=payer&limit=10`);
    expect(byWalletUrl(OWNER, { cursor: "a b&c" })).toContain("cursor=a+b%26c");
  });
});

describe("what is shown about a receipt", () => {
  test("lifetime words: the largest unit that divides evenly", () => {
    expect([30, 300, 3600, 86400, 604800, 90, 5400, 1, 172800].map(formatLifetime)).toEqual(["30 seconds", "5 minutes", "1 hour", "1 day", "7 days", "90 seconds", "90 minutes", "1 second", "2 days"]);
    expect(formatLifetime(null)).toBeNull();
    expect(formatLifetime(-5)).toBeNull();
  });
  test("lifetime and UTC text come from the receipt's own times", () => {
    expect(lifetimeSecs("2026-12-31T16:34:12.000Z", "2026-12-31T16:34:42.000Z")).toBe(30);
    expect(lifetimeSecs("2026-12-31T00:00:00Z", "2027-01-07T00:00:00Z")).toBe(604800);
    expect(lifetimeSecs(null, "2026-12-31T16:34:42.000Z")).toBeNull();
    expect(lifetimeSecs("2026-12-31T16:34:42.000Z", "2026-12-31T16:34:12.000Z")).toBeNull();
    expect(formatUtc("2026-12-31T22:50:15.000Z")).toBe("2026-12-31 22:50 UTC");
    expect(formatUtc("nope")).toBeNull();
  });
  test("describeSigned: unreadable times give no lifetime and count as closed, an unknown decision is left out", () => {
    const r = describeSigned("v8clr_abcdef12", { issuedAt: "x", expiresAt: "y", policy: { decision: "maybe" }, payment: { network: "eip155:84532" } }, "k", NOW);
    expect(r).toMatchObject({ lifetimeSecs: null, expired: true, decision: null, network: "eip155:84532" });
  });
});
