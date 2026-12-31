import { beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { clearValid8Cache, fetchReceipt, receiptVerifyUrl, VALID8_JWKS_URL } from "../../src/valid8/api";
import { lookupConfiguredReceipts, MAX_RECEIPTS_PER_AGENT, RECEIPT_ID, VALID8_KNOWN_RECEIPTS, type ReceiptLookup } from "../../src/valid8/config";
import { formatUtc, lifetimeSecs, loadValid8Receipts } from "../../src/valid8/load";

const j = (f: string) => JSON.parse(readFileSync(new URL(`./fixtures/${f}`, import.meta.url), "utf8"));
const real = j("real-clearance.json");
const jwks = j("jwks.json");
const served = j("verify-expired.json");

const OWNER = "0x9dD4F35Db441DE4aD0a23e4862F273aB80737730";
const OTHER = "0x00000000000000000000000000000000000000aa";
const ctx = { chainId: 84532, agentId: 4n, wallets: [OWNER, OWNER] };
const ID = real.receiptId as string;
const NOW = Date.parse("2026-12-31T17:00:00Z");

interface Call { url: string; method: string }
function fakeFetch(opts: { receipt?: unknown; status?: number; jwks?: unknown; jwksStatus?: number; throwOn?: string; body?: string } = {}) {
  const calls: Call[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: init?.method ?? "GET" });
    if (opts.throwOn && url.includes(opts.throwOn)) throw new Error("offline");
    if (url === VALID8_JWKS_URL) return new Response(JSON.stringify(opts.jwks ?? jwks), { status: opts.jwksStatus ?? 200 });
    if (url.startsWith("https://quicksilveralgo.com/api/x402/clearance/verify")) {
      if (opts.body !== undefined) return new Response(opts.body, { status: opts.status ?? 200 });
      const body = opts.receipt === undefined ? served : opts.receipt === null ? { valid: false, receipt: null, reasons: ["receipt_not_found"] } : { ...served, receipt: opts.receipt };
      return new Response(JSON.stringify(body), { status: opts.status ?? (opts.receipt === null ? 404 : 200) });
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  return { impl, calls };
}
beforeEach(() => clearValid8Cache());

describe("the receipt block", () => {
  test("agent 4 on Base Sepolia lists the one issued receipt, and no other agent has any", () => {
    expect(Object.keys(VALID8_KNOWN_RECEIPTS)).toEqual(["84532:4"]);
    expect(VALID8_KNOWN_RECEIPTS["84532:4"].map((r) => r.id)).toEqual([ID]);
    expect(RECEIPT_ID.test(ID)).toBe(true);
  });

  test("a real, expired receipt shows as signed and expired", async () => {
    const f = fakeFetch();
    const b = await loadValid8Receipts(ctx, { fetchImpl: f.impl, now: () => NOW });
    expect(b.signed).toHaveLength(1);
    const r = b.signed[0];
    expect(r).toMatchObject({ status: "signed", id: ID, decision: "allow", expired: true, keyId: "v8clr_070800ab3b1ac135", network: "eip155:8453", ofac: "not_detected", receiptHash: real.receiptHash });
    expect(r.verifyUrl).toBe(receiptVerifyUrl(ID));
  });

  test("the check happens here: a receipt whose body was edited is refused even though Valid8 served it", async () => {
    const edited = structuredClone(served.receipt);
    edited.policy.decision = "deny";
    const b = await loadValid8Receipts(ctx, { fetchImpl: fakeFetch({ receipt: edited }).impl, now: () => NOW });
    expect(b.signed).toHaveLength(0);
    expect(b.items[0]).toMatchObject({ status: "none", reason: "bad_signature" });
  });

  test("failures become 'none', never a throw: not found, offline, garbage, server error", async () => {
    const cases: Array<[string, Parameters<typeof fakeFetch>[0]]> = [
      ["not_found", { receipt: null }], ["unavailable", { throwOn: "clearance/verify" }], ["unavailable", { body: "<html>", status: 502 }], ["unavailable", { body: "x".repeat(300_000) }],
    ];
    for (const [reason, o] of cases) {
      clearValid8Cache();
      const b = await loadValid8Receipts(ctx, { fetchImpl: fakeFetch(o).impl, now: () => NOW });
      expect(b.signed).toHaveLength(0);
      expect(b.items[0].status).toBe("none");
      if (reason === "not_found") expect(b.items[0]).toMatchObject({ reason });
    }
  });

  test("without Valid8's keys nothing is shown as valid", async () => {
    const b = await loadValid8Receipts(ctx, { fetchImpl: fakeFetch({ jwksStatus: 503 }).impl, now: () => NOW });
    expect(b.signed).toHaveLength(0);
    expect(b.items[0]).toMatchObject({ status: "none", reason: "key_unavailable" });
    clearValid8Cache();
    const rotated = await loadValid8Receipts(ctx, { fetchImpl: fakeFetch({ jwks: { keys: [] } }).impl, now: () => NOW });
    expect(rotated.items[0]).toMatchObject({ reason: "key_unavailable" });
  });

  test("a receipt for another wallet is not shown on this agent", async () => {
    const b = await loadValid8Receipts({ ...ctx, wallets: [OTHER] }, { fetchImpl: fakeFetch().impl, now: () => NOW });
    expect(b.signed).toHaveLength(0);
    expect(b.items[0]).toMatchObject({ reason: "wrong_wallet" });
  });

  test("an answer for a different receipt id is not accepted", async () => {
    const other = structuredClone(served.receipt);
    other.receiptId = "v8clr_000000000000000000000000";
    const b = await loadValid8Receipts(ctx, { fetchImpl: fakeFetch({ receipt: other }).impl, now: () => NOW });
    expect(b.signed).toHaveLength(0);
  });

  test("an agent with no listed receipts makes no network call at all", async () => {
    const f = fakeFetch();
    const b = await loadValid8Receipts({ ...ctx, agentId: 99n }, { fetchImpl: f.impl });
    expect(b).toEqual({ items: [], signed: [], checked: 0 });
    expect(f.calls).toEqual([]);
  });

  test("only free GET calls to the two Valid8 hosts are ever made", async () => {
    const f = fakeFetch();
    await loadValid8Receipts(ctx, { fetchImpl: f.impl, now: () => NOW });
    expect(f.calls.length).toBeGreaterThan(0);
    for (const c of f.calls) {
      expect(c.method).toBe("GET");
      expect(c.url.startsWith("https://quicksilveralgo.com/api/x402/clearance/verify?receiptId=") || c.url === VALID8_JWKS_URL).toBe(true);
    }
  });

  test("answers are reused for five minutes and a failure is retried sooner", async () => {
    const f = fakeFetch();
    let t = NOW;
    await loadValid8Receipts(ctx, { fetchImpl: f.impl, now: () => t });
    const n = f.calls.length;
    t += 60_000;
    await loadValid8Receipts(ctx, { fetchImpl: f.impl, now: () => t });
    expect(f.calls.length).toBe(n);
    t += 5 * 60_000;
    await loadValid8Receipts(ctx, { fetchImpl: f.impl, now: () => t });
    expect(f.calls.length).toBeGreaterThan(n);
  });

  test("an id that is not a Valid8 id is never put in a URL", async () => {
    const f = fakeFetch();
    for (const bad of ["../../etc/passwd", "v8clr_x?y=1", "v8clr_", "", "v8clr_abc def"]) expect(await fetchReceipt(bad, { fetchImpl: f.impl })).toEqual({ status: "missing" });
    expect(f.calls).toEqual([]);
  });
});

describe("ready for a wallet lookup", () => {
  test("a different lookup function can be passed in, and its receipts are checked the same way", async () => {
    const lookup: ReceiptLookup = async (c) => (c.wallets.includes(OWNER) ? [{ id: ID, note: "found by wallet" }] : []);
    const f = fakeFetch();
    const b = await loadValid8Receipts({ ...ctx, agentId: 123n }, { fetchImpl: f.impl, now: () => NOW, lookup });
    expect(b.signed[0].note).toBe("found by wallet");
  });
  test("a lookup that throws gives an empty block", async () => {
    const b = await loadValid8Receipts(ctx, { lookup: async () => { throw new Error("down"); } });
    expect(b.signed).toEqual([]);
  });
  test("the lookup is capped", async () => {
    const many: ReceiptLookup = async () => Array.from({ length: 50 }, (_, i) => ({ id: `v8clr_${String(i).padStart(24, "0")}` }));
    const b = await loadValid8Receipts(ctx, { fetchImpl: fakeFetch({ receipt: null }).impl, lookup: many });
    expect(b.checked).toBe(MAX_RECEIPTS_PER_AGENT);
  });
  test("the default lookup reads the configured list", async () => {
    expect((await lookupConfiguredReceipts(ctx)).map((r) => r.id)).toEqual([ID]);
    expect(await lookupConfiguredReceipts({ ...ctx, chainId: 5042002 })).toEqual([]);
  });
});

describe("time helpers", () => {
  test("lifetime and UTC text", () => {
    expect(lifetimeSecs("2026-12-31T16:34:12.000Z", "2026-12-31T16:34:42.000Z")).toBe(30);
    expect(lifetimeSecs(null, "2026-12-31T16:34:42.000Z")).toBeNull();
    expect(lifetimeSecs("2026-12-31T16:34:42.000Z", "2026-12-31T16:34:12.000Z")).toBeNull();
    expect(formatUtc("2026-12-31T16:34:12.000Z")).toBe("2026-12-31 16:34 UTC");
    expect(formatUtc("nope")).toBeNull();
  });
});
