// Mock-API tests: a REAL Peach response (captured read-only) is replayed through the real SDK and our checks.
// Tampered copies must be rejected. Time is pinned to the capture time because the signed plan has a deadline.
import { afterAll, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Address } from "viem";
import { requestQuote } from "../../src/peach/client";
import { PEACH_V2_ROUTER } from "../../src/peach/constants";
import { PeachSwapError } from "../../src/peach/errors";

interface Fixture { owner: Address; amountIn: string; slippageBps: number; requestUrl: string; response: { code: number; data: Record<string, unknown> & { quote_ts: number; contracts: { execution_router: string }; tx: { to: string; data: string; amount_out_min: string } } } }
const fx = JSON.parse(readFileSync(resolve(import.meta.dirname, "fixtures/quote-eurc-usdc.json"), "utf8")) as Fixture;
const order = { owner: fx.owner, amountIn: BigInt(fx.amountIn), slippageBps: fx.slippageBps };
const OLD_HOST_ROUTER = "0x9e31fe1de3ee8bb6b44a9cbfac92438a962172ae";

const clone = (): Fixture["response"] => JSON.parse(JSON.stringify(fx.response)) as Fixture["response"];
const reply = (body: unknown, status = 200): typeof fetch =>
  (async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
const codeOf = async (fetchImpl: typeof fetch, o = order): Promise<string> => {
  try { await requestQuote(o, { fetchImpl }); return "no error"; } catch (e) { return e instanceof PeachSwapError ? e.code : `other: ${(e as Error).message}`; }
};

beforeAll(() => setSystemTime(new Date(fx.response.data.quote_ts + 1_000)));
afterAll(() => setSystemTime());

describe("a genuine captured quote", () => {
  test("is parsed and described", async () => {
    const q = await requestQuote(order, { fetchImpl: reply(fx.response) });
    expect(q.validated.router).toBe(PEACH_V2_ROUTER);
    expect(q.validated.spender).toBe(PEACH_V2_ROUTER);
    expect(q.validated.amountIn).toBe(1_000_000n);
    expect(q.validated.minAmountOut).toBe(BigInt(fx.response.data.tx.amount_out_min));
    expect(q.validated.minAmountOut < q.validated.expectAmountOut).toBe(true);
    expect(q.validated.providers.length).toBeGreaterThan(0);
  });
  test("is requested from the pinned host with the right query and no API key", async () => {
    let seen = "";
    let headers: HeadersInit | undefined;
    const spy = (async (url: string, init?: RequestInit) => { seen = url; headers = init?.headers; return new Response(JSON.stringify(fx.response), { status: 200 }); }) as unknown as typeof fetch;
    await requestQuote(order, { fetchImpl: spy });
    expect(seen.startsWith("https://api.peach.ag/arc/router/allowance/swap?")).toBe(true);
    expect(seen).toContain("chain_id=5042");
    expect(seen.toLowerCase()).toContain(`executor=${fx.owner.toLowerCase()}`);
    expect(seen).toContain("amount=1000000");
    expect(seen.toLowerCase()).not.toContain("apikey");
    expect(JSON.stringify(headers ?? {}).toLowerCase()).not.toContain("api-key");
    expect(JSON.stringify(headers ?? {}).toLowerCase()).not.toContain("authorization");
  });
});

describe("tampered responses are rejected", () => {
  test("an invalid router address (the old host's 0x9e31...) is rejected as INVALID_ROUTER", async () => {
    const r = clone();
    r.data.contracts.execution_router = OLD_HOST_ROUTER;
    r.data.tx.to = OLD_HOST_ROUTER;
    expect(await codeOf(reply(r))).toBe("INVALID_ROUTER");
  });
  test("only the transaction target changed is rejected", async () => {
    const r = clone();
    r.data.tx.to = "0x1111111111111111111111111111111111111111";
    expect(await codeOf(reply(r))).not.toBe("no error");
  });
  test("calldata that sends the output to someone else is rejected", async () => {
    const r = clone();
    const mine = fx.owner.slice(2).toLowerCase();
    const attacker = "3333333333333333333333333333333333333333";
    r.data.tx.data = r.data.tx.data.toLowerCase().split(mine).join(attacker);
    expect(r.data.tx.data).not.toContain(mine);
    expect(await codeOf(reply(r))).not.toBe("no error");
  });
  test("a quote for another wallet is rejected", async () => {
    expect(await codeOf(reply(fx.response), { ...order, owner: "0x2222222222222222222222222222222222222222" })).not.toBe("no error");
  });
  test("a quote for another amount is rejected", async () => {
    expect(await codeOf(reply(fx.response), { ...order, amountIn: 2_000_000n })).not.toBe("no error");
  });
  test("an expired quote is rejected", async () => {
    setSystemTime(new Date(fx.response.data.quote_ts + 10 * 60_000));
    try { expect(await codeOf(reply(fx.response))).not.toBe("no error"); } finally { setSystemTime(new Date(fx.response.data.quote_ts + 1_000)); }
  });
});

describe("API and network failures are reported plainly", () => {
  test("HTTP 500", async () => expect(["API_ERROR", "NETWORK"]).toContain(await codeOf(reply({ code: 500, message: "boom" }, 500))));
  test("a JSON error body", async () => expect(await codeOf(reply({ code: 400, message: "bad request" }))).toBe("API_ERROR"));
  test("a body that is not JSON", async () => expect(await codeOf(reply("<html>nope</html>"))).not.toBe("no error"));
  test("the network failing", async () => {
    const down = (async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch;
    expect(await codeOf(down)).toBe("NETWORK");
  });
  test("bad input never reaches the API", async () => {
    let called = false;
    const spy = (async () => { called = true; return new Response("{}"); }) as unknown as typeof fetch;
    expect(await codeOf(spy, { ...order, amountIn: 0n })).toBe("INVALID_INPUT");
    expect(await codeOf(spy, { ...order, slippageBps: 5_000 })).toBe("SLIPPAGE_TOO_HIGH");
    expect(called).toBe(false);
  });
});
