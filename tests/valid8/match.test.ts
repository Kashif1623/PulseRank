import { beforeEach, describe, expect, test } from "bun:test";
import { clearValid8Cache } from "../../src/valid8/api";
import { MAX_FUNDER_WALLETS, loadValid8ForFunders, type SignedReceipt } from "../../src/valid8/load";
import { MATCH_RULE, MATCH_SKEW_SECS, MATCH_WINDOW_SECS, matchStreams, receiptMatchesStream } from "../../src/valid8/match";
import { OWNER, OTHER, fakeFetch, id, item, mint, type Pages } from "./mint";

const FUNDER = "0x00000000000000000000000000000000000000f1";
const FUNDER2 = "0x00000000000000000000000000000000000000f2";
const PAYOUT = "0x00000000000000000000000000000000000000Bb";
const AGENT = [OWNER, PAYOUT];
const START = 1_800_000_000;                                       // unix seconds
const iso = (sec: number) => new Date(sec * 1000).toISOString();
const sr = (over: Partial<SignedReceipt> = {}): SignedReceipt => ({
  status: "signed", id: id(1), receiptHash: "0x1", decision: "allow", issuedAt: iso(START - 3600), expiresAt: iso(START - 3570), lifetimeSecs: 30, expired: true,
  keyId: "k", network: "eip155:84532", payer: FUNDER.toLowerCase(), payTo: OWNER.toLowerCase(), ofac: null, verifyUrl: "https://x", ...over,
});
const stream = (over: Partial<{ streamId: bigint; funder: string; startTime: bigint }> = {}) => ({ streamId: 7n, funder: FUNDER, startTime: BigInt(START), ...over });

beforeEach(() => clearValid8Cache());

describe("the matching rule", () => {
  test("it is said in one line on the page", () => {
    expect(MATCH_RULE).toBe("A Valid8 receipt is shown beside a stream only when its payer is the stream's funder, its payee is this agent's wallet, its network is the stream's network, and it was issued within 24 hours before the stream opened.");
    expect(MATCH_RULE).not.toContain("\n");
    expect(MATCH_WINDOW_SECS).toBe(86400);
  });
  test("a receipt that fits every part matches", () => {
    expect(receiptMatchesStream(sr(), stream(), AGENT, 84532)).toBe(true);
  });
  test("the payee may be the owner or the payout wallet, in any letter case", () => {
    expect(receiptMatchesStream(sr({ payTo: PAYOUT.toLowerCase() }), stream(), AGENT, 84532)).toBe(true);
    expect(receiptMatchesStream(sr({ payTo: OWNER.toLowerCase() }), stream(), [OWNER.toUpperCase().replace("0X", "0x")], 84532)).toBe(true);
  });
  test("each part is needed: payer, payee, network, time", () => {
    expect(receiptMatchesStream(sr({ payer: FUNDER2.toLowerCase() }), stream(), AGENT, 84532)).toBe(false);      // not this stream's funder
    expect(receiptMatchesStream(sr({ payer: null }), stream(), AGENT, 84532)).toBe(false);
    expect(receiptMatchesStream(sr({ payTo: OTHER }), stream(), AGENT, 84532)).toBe(false);                     // paid someone else
    expect(receiptMatchesStream(sr({ payTo: null }), stream(), AGENT, 84532)).toBe(false);
    expect(receiptMatchesStream(sr({ network: "eip155:8453" }), stream(), AGENT, 84532)).toBe(false);           // Base mainnet receipt, Base Sepolia stream
    expect(receiptMatchesStream(sr({ network: null }), stream(), AGENT, 84532)).toBe(false);
    expect(receiptMatchesStream(sr({ network: "eip155:84532" }), stream(), AGENT, 5042002)).toBe(false);         // stream on Arc Testnet
    expect(receiptMatchesStream(sr({ issuedAt: null }), stream(), AGENT, 84532)).toBe(false);
    expect(receiptMatchesStream(sr({ issuedAt: "soon" }), stream(), AGENT, 84532)).toBe(false);
  });
  test("'shortly before': up to 24 hours before the stream opened, and a minute of clock difference after", () => {
    const at = (secBefore: number) => sr({ issuedAt: iso(START - secBefore) });
    expect(receiptMatchesStream(at(0), stream(), AGENT, 84532)).toBe(true);
    expect(receiptMatchesStream(at(MATCH_WINDOW_SECS), stream(), AGENT, 84532)).toBe(true);
    expect(receiptMatchesStream(at(MATCH_WINDOW_SECS + 1), stream(), AGENT, 84532)).toBe(false);
    expect(receiptMatchesStream(at(-MATCH_SKEW_SECS), stream(), AGENT, 84532)).toBe(true);
    expect(receiptMatchesStream(at(-MATCH_SKEW_SECS - 1), stream(), AGENT, 84532)).toBe(false);                 // issued after the stream opened
  });
  test("a stream that never opened cannot match", () => {
    expect(receiptMatchesStream(sr(), stream({ startTime: 0n }), AGENT, 84532)).toBe(false);
  });
});

describe("matching many streams", () => {
  test("each stream takes its own receipt, and a receipt is never used twice", () => {
    const s1 = stream({ streamId: 1n, startTime: BigInt(START) });
    const s2 = stream({ streamId: 2n, startTime: BigInt(START + 7200) });
    const r1 = sr({ id: id(11), issuedAt: iso(START - 600) });
    const r2 = sr({ id: id(12), issuedAt: iso(START + 7200 - 600) });
    const m = matchStreams([s2, s1], [r2, r1], AGENT, 84532);
    expect(m.get("1")?.id).toBe(id(11));
    expect(m.get("2")?.id).toBe(id(12));
    const one = matchStreams([s1, s2], [r1], AGENT, 84532);
    expect(one.size).toBe(1);                                                      // the second stream gets none
    expect(one.get("1")?.id).toBe(id(11));
  });
  test("the receipt issued closest before the stream wins", () => {
    const near = sr({ id: id(21), issuedAt: iso(START - 60) });
    const far = sr({ id: id(22), issuedAt: iso(START - 5000) });
    expect(matchStreams([stream()], [far, near], AGENT, 84532).get("7")?.id).toBe(id(21));
  });
  test("no receipts, or none that fit, match nothing", () => {
    expect(matchStreams([stream()], [], AGENT, 84532).size).toBe(0);
    expect(matchStreams([stream()], [sr({ network: "eip155:8453" })], AGENT, 84532).size).toBe(0);
  });
});

describe("the funder wallets' receipts", () => {
  const f = FUNDER.toLowerCase(), f2 = FUNDER2.toLowerCase();
  test("each distinct funder is asked once (payer receipts, 10 at most), all read-only GETs", async () => {
    const pages: Pages = { [f]: { items: [item(mint({ id: id(1), payer: FUNDER, payTo: OWNER }))] }, [f2]: { items: [item(mint({ id: id(2), payer: FUNDER2, payTo: OWNER }))] } };
    const fx = fakeFetch(pages);
    const r = await loadValid8ForFunders([FUNDER, FUNDER.toUpperCase().replace("0X", "0x"), FUNDER2], { fetchImpl: fx.impl });
    expect(r.map((x) => x.id).sort()).toEqual([id(1), id(2)].sort());
    const w = fx.calls.filter((c) => c.url.includes("/by-wallet"));
    expect(w.map((c) => new URL(c.url).searchParams.get("address")).sort()).toEqual([f, f2].sort());
    for (const c of w) { const q = new URL(c.url).searchParams; expect(q.get("role")).toBe("payer"); expect(q.get("limit")).toBe("10"); }
    expect(fx.calls.every((c) => c.method === "GET")).toBe(true);
  });
  test("at most 8 funder wallets are asked, and a server that keeps paging is stopped at 3 pages per wallet", async () => {
    const many = Array.from({ length: 12 }, (_, i) => `0x${(i + 1).toString(16).padStart(40, "0")}`);
    const fx = fakeFetch({});
    await loadValid8ForFunders(many, { fetchImpl: fx.impl });
    expect(MAX_FUNDER_WALLETS).toBe(8);
    expect(fx.calls.filter((c) => c.url.includes("/by-wallet")).length).toBe(8);
    clearValid8Cache();
    const endless = fakeFetch({ [f]: { items: [], nextCursor: "c" }, [`${f}#c`]: { items: [], nextCursor: "c" } });
    await loadValid8ForFunders([FUNDER], { fetchImpl: endless.impl });
    expect(endless.calls.filter((c) => c.url.includes("/by-wallet")).length).toBeLessThanOrEqual(3);
  });
  test("newest first, at most 10 per wallet, a repeated receipt once, bad or foreign receipts dropped", async () => {
    const mk = (n: number) => mint({ id: id(100 + n), payer: FUNDER, payTo: OWNER, issuedAt: iso(START + n * 60) });
    const all = Array.from({ length: 13 }, (_, i) => mk(i));
    const bad = mk(50); bad.policy.decision = "deny";                                     // edited after signing
    const foreign = mint({ id: id(300), payer: OTHER, payTo: OWNER });                    // payer is not a funder we asked about
    const fx = fakeFetch({ [f]: { items: [...all, all[0], bad, foreign].map(item) } });
    const r = await loadValid8ForFunders([FUNDER], { fetchImpl: fx.impl });
    expect(r).toHaveLength(10);
    expect(r[0].id).toBe(id(112));
    expect(r.some((x) => x.id === id(150) || x.id === id(300))).toBe(false);
  });
  test("a failed lookup, a failed key request or no funder gives no receipt and no error", async () => {
    expect(await loadValid8ForFunders([], { fetchImpl: fakeFetch().impl })).toEqual([]);
    expect(await loadValid8ForFunders(["nope"], { fetchImpl: fakeFetch().impl })).toEqual([]);
    expect(await loadValid8ForFunders([FUNDER], { fetchImpl: fakeFetch({ [f]: { items: [item(mint({ id: id(1), payer: FUNDER }))] } }, undefined, () => true).impl })).toEqual([]);
    clearValid8Cache();
    expect(await loadValid8ForFunders([FUNDER], { lookup: async () => { throw new Error("down"); } })).toEqual([]);
  });
  test("end to end: a stream funded by a cleared funder shows that receipt, others show none", async () => {
    const good = mint({ id: id(1), payer: FUNDER, payTo: OWNER, network: "eip155:84532", issuedAt: iso(START - 1800) });
    const wrongNet = mint({ id: id(2), payer: FUNDER2, payTo: OWNER, network: "eip155:8453", issuedAt: iso(START - 1800) });
    const fx = fakeFetch({ [f]: { items: [item(good)] }, [f2]: { items: [item(wrongNet)] } });
    const receipts = await loadValid8ForFunders([FUNDER, FUNDER2], { fetchImpl: fx.impl });
    const m = matchStreams([stream({ streamId: 1n }), stream({ streamId: 2n, funder: FUNDER2 })], receipts, AGENT, 84532);
    expect([...m.keys()]).toEqual(["1"]);
    expect(m.get("1")?.network).toBe("eip155:84532");
  });
});
