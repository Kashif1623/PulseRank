// Both directions, EURC -> USDC and USDC -> EURC, share one set of pinned checks. Quotes here are either a REAL
// response captured read-only (client part, below) or hand-built objects labelled MOCK. No swap is ever sent.
import { afterAll, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { decodeFunctionData, erc20Abi, getAddress, type Address } from "viem";
import { assertExactApproval, buildExactApproval } from "../../src/peach/approval";
import { requestQuote } from "../../src/peach/client";
import {
  DEFAULT_DIRECTION, DIRECTIONS, EURC_ADDRESS, PEACH_V2_ROUTER, USDC_ADDRESS, USDC_FEE_RESERVE, isDirection, type SwapDirection,
} from "../../src/peach/constants";
import { PeachSwapError } from "../../src/peach/errors";
import { parseTokenAmount, quoteInputState, validateOrder, validatePrepared, type PreparedLike, type SwapOrder } from "../../src/peach/validate";

const OWNER = getAddress("0x7BfEAfC7857C3b678F0beC15f9D25c26D4c08BA5");
const NOW = 1_800_000_000;
const OLD_HOST_ROUTER = getAddress("0x9e31fe1de3ee8bb6b44a9cbfac92438a962172ae");
const V1_ROUTER = getAddress("0x2528F319B7f0d4fa2B6E2d3FA48A0F8E5D4E01ED");   // the older Peach router: not the one we pin
const OTHER_TOKEN = getAddress("0x1111111111111111111111111111111111111111");

/** MOCK: a quote that is valid for the given direction. Tests change single fields of it. */
function mock(direction: SwapDirection, over: Partial<PreparedLike> = {}): PreparedLike {
  const { tokenIn, tokenOut } = DIRECTIONS[direction];
  const amountIn = 1_000_000n, expect_ = 935_236n, min = 930_559n;
  return {
    status: "TRANSACTION_READY", executionMode: "DIRECT_ALLOWANCE", isPartialFill: false, unfilledAmountIn: 0n,
    payer: OWNER, executor: OWNER, recipient: OWNER, tokenIn: tokenIn.address, tokenOut: tokenOut.address, nativeMode: 0,
    amountIn, expectAmountOut: expect_, customFeeBps: 0, executionRouterAddress: PEACH_V2_ROUTER, approvalSpender: PEACH_V2_ROUTER,
    tx: { to: PEACH_V2_ROUTER, data: "0x1234", value: 0n, amountOutMin: min },
    execution: { plan: {
      chainId: 5042n, router: PEACH_V2_ROUTER, payer: OWNER, executor: OWNER, recipient: OWNER, tokenIn: tokenIn.address, tokenOut: tokenOut.address,
      nativeMode: 0, amountIn, minAmountOut: min, expectedAmountOut: expect_, customFeeBps: 0n, deadline: BigInt(NOW + 120),
    } },
    paths: [{ provider: "MOCKPOOL" }],
    ...over,
  };
}
const order = (direction: SwapDirection, over: Partial<SwapOrder> = {}): SwapOrder => ({ owner: OWNER, amountIn: 1_000_000n, slippageBps: 50, direction, ...over });
const codeOf = (fn: () => unknown): string => { try { fn(); return "no error"; } catch (e) { return e instanceof PeachSwapError ? e.code : `other: ${(e as Error).message}`; } };

describe("the two directions are pinned", () => {
  test("exactly EURC <-> USDC at the pinned addresses, both 6 decimals", () => {
    expect(Object.keys(DIRECTIONS).sort()).toEqual(["EURC_TO_USDC", "USDC_TO_EURC"]);
    expect(DIRECTIONS.EURC_TO_USDC.tokenIn.address).toBe(EURC_ADDRESS);
    expect(DIRECTIONS.EURC_TO_USDC.tokenOut.address).toBe(USDC_ADDRESS);
    expect(DIRECTIONS.USDC_TO_EURC.tokenIn.address).toBe(USDC_ADDRESS);
    expect(DIRECTIONS.USDC_TO_EURC.tokenOut.address).toBe(EURC_ADDRESS);
    expect(EURC_ADDRESS).toBe("0xbEf5f6d51CB62b58e6A8f77868681825C6fe21c1");
    expect(USDC_ADDRESS).toBe("0x3600000000000000000000000000000000000000");
    for (const d of Object.values(DIRECTIONS)) { expect(d.tokenIn.decimals).toBe(6); expect(d.tokenOut.decimals).toBe(6); }
    expect(DEFAULT_DIRECTION).toBe("EURC_TO_USDC");
    expect(isDirection("USDC_TO_EURC")).toBe(true);
    expect(isDirection("EURC_TO_WETH")).toBe(false);
    expect(isDirection("toString")).toBe(false);                                    // not fooled by object prototype names
  });
  test("an unknown direction is refused, not guessed", () => {
    expect(codeOf(() => validateOrder(order("EURC_TO_WETH" as SwapDirection)))).toBe("INVALID_INPUT");
    expect(codeOf(() => validatePrepared(mock("EURC_TO_USDC"), order("__proto__" as SwapDirection), NOW))).toBe("INVALID_INPUT");
  });
});

describe("a valid quote passes in both directions", () => {
  for (const d of ["EURC_TO_USDC", "USDC_TO_EURC"] as const) {
    test(d, () => {
      const q = validatePrepared(mock(d), order(d), NOW);
      expect(q.direction).toBe(d);
      expect(q.tokenIn.address).toBe(DIRECTIONS[d].tokenIn.address);
      expect(q.tokenOut.address).toBe(DIRECTIONS[d].tokenOut.address);
      expect(q.router).toBe(PEACH_V2_ROUTER);
      expect(q.spender).toBe(PEACH_V2_ROUTER);
      expect(q.rateText).toBe("0.935236");
      expect(q.minAmountOut).toBe(930_559n);
    });
  }
  test("no direction means the original EURC -> USDC", () => {
    const q = validatePrepared(mock("EURC_TO_USDC"), { owner: OWNER, amountIn: 1_000_000n, slippageBps: 50 }, NOW);
    expect(q.direction).toBe("EURC_TO_USDC");
  });
});

describe("any other token, or the wrong direction, is rejected", () => {
  test("a USDC -> EURC quote is refused for an EURC -> USDC order, and the other way round", () => {
    expect(codeOf(() => validatePrepared(mock("USDC_TO_EURC"), order("EURC_TO_USDC"), NOW))).toBe("TOKEN_MISMATCH");
    expect(codeOf(() => validatePrepared(mock("EURC_TO_USDC"), order("USDC_TO_EURC"), NOW))).toBe("TOKEN_MISMATCH");
  });
  for (const d of ["EURC_TO_USDC", "USDC_TO_EURC"] as const) {
    test(`${d}: a third token as input or output is refused, in the response or in the signed plan`, () => {
      const base = mock(d);
      expect(codeOf(() => validatePrepared({ ...base, tokenIn: OTHER_TOKEN }, order(d), NOW))).toBe("TOKEN_MISMATCH");
      expect(codeOf(() => validatePrepared({ ...base, tokenOut: OTHER_TOKEN }, order(d), NOW))).toBe("TOKEN_MISMATCH");
      expect(codeOf(() => validatePrepared({ ...base, execution: { plan: { ...base.execution.plan, tokenIn: OTHER_TOKEN } } }, order(d), NOW))).toBe("TOKEN_MISMATCH");
      expect(codeOf(() => validatePrepared({ ...base, execution: { plan: { ...base.execution.plan, tokenOut: OTHER_TOKEN } } }, order(d), NOW))).toBe("TOKEN_MISMATCH");
    });
    test(`${d}: only the pinned V2 router is accepted (the old host's router and the V1 router are not)`, () => {
      for (const bad of [OLD_HOST_ROUTER, V1_ROUTER, OTHER_TOKEN]) {
        expect(codeOf(() => validatePrepared({ ...mock(d), tx: { ...mock(d).tx, to: bad } }, order(d), NOW))).toBe("INVALID_ROUTER");
        expect(codeOf(() => validatePrepared({ ...mock(d), executionRouterAddress: bad }, order(d), NOW))).toBe("INVALID_ROUTER");
        expect(codeOf(() => validatePrepared({ ...mock(d), approvalSpender: bad }, order(d), NOW))).toBe("INVALID_SPENDER");
      }
    });
    test(`${d}: slippage above 5% is refused, the minimum received is enforced, an expired quote is refused`, () => {
      expect(codeOf(() => validatePrepared(mock(d), order(d, { slippageBps: 501 }), NOW))).toBe("SLIPPAGE_TOO_HIGH");
      const lowMin = mock(d); lowMin.tx = { ...lowMin.tx, amountOutMin: 900_000n }; lowMin.execution = { plan: { ...lowMin.execution.plan, minAmountOut: 900_000n } };
      expect(codeOf(() => validatePrepared(lowMin, order(d), NOW))).toBe("MIN_OUT_TOO_LOW");
      expect(codeOf(() => validatePrepared(mock(d), order(d), NOW + 500))).toBe("EXPIRED");
    });
    test(`${d}: output going to someone else's wallet is refused`, () => {
      expect(codeOf(() => validatePrepared({ ...mock(d), recipient: OTHER_TOKEN }, order(d), NOW))).toBe("RECIPIENT_MISMATCH");
    });
  }
});

describe("exact approvals, for either input token", () => {
  for (const [name, token] of [["EURC", EURC_ADDRESS], ["USDC", USDC_ADDRESS]] as const) {
    test(`${name}: exactly the amount, only to the V2 router`, () => {
      const call = buildExactApproval(1_234_567n, token);
      expect(call.to).toBe(token);
      expect(call.spender).toBe(PEACH_V2_ROUTER);
      const d = decodeFunctionData({ abi: erc20Abi, data: call.data });
      expect(d.args).toEqual([PEACH_V2_ROUTER, 1_234_567n]);
      expect(() => assertExactApproval(call, 1_234_567n, token)).not.toThrow();
      expect(codeOf(() => assertExactApproval(call, 1_234_568n, token))).toBe("UNLIMITED_APPROVAL");   // not the exact amount
    });
  }
  test("a token that is not EURC or USDC cannot be approved, and the approval must be for the swapped token", () => {
    expect(codeOf(() => buildExactApproval(1n, OTHER_TOKEN))).toBe("TOKEN_MISMATCH");
    const eurcApproval = buildExactApproval(1_000_000n, EURC_ADDRESS);
    expect(codeOf(() => assertExactApproval(eurcApproval, 1_000_000n, USDC_ADDRESS))).toBe("TOKEN_MISMATCH");
    expect(codeOf(() => buildExactApproval(2n ** 256n - 1n, USDC_ADDRESS))).toBe("INVALID_INPUT");        // never unlimited
  });
});

describe("amount input for either token", () => {
  test("the error names the chosen token", () => {
    expect(parseTokenAmount("1.5", "USDC")).toBe(1_500_000n);
    expect(() => parseTokenAmount("1.1234567", "USDC")).toThrow("USDC amount");
    expect(() => parseTokenAmount("abc", "EURC")).toThrow("EURC amount");
  });
  test("'Get quote' is muted with a clear reason for the selected token", () => {
    expect(quoteInputState("5", 0n, "USDC")).toEqual({ ok: false, reason: "This wallet has no USDC to swap." });
    expect(quoteInputState("", 10_000_000n, "USDC")).toEqual({ ok: false, reason: "Enter an amount." });
    expect(quoteInputState("0", 10_000_000n, "USDC")).toEqual({ ok: false, reason: "Amount must be more than 0." });
    expect(quoteInputState("11", 10_000_000n, "USDC")).toEqual({ ok: false, reason: "That is more USDC than this wallet holds." });
    expect(quoteInputState("10", 10_000_000n, "USDC")).toEqual({ ok: true, reason: null });
    expect(quoteInputState("5", 0n, "EURC").reason).toBe("This wallet has no EURC to swap.");
    expect(USDC_FEE_RESERVE).toBe(50_000n);                                       // Max keeps 0.05 USDC for the network fee
  });
});

// ---- the real captured USDC -> EURC response, replayed through the real SDK and our checks -------------------
const fx = JSON.parse(readFileSync(resolve(import.meta.dirname, "fixtures/quote-usdc-eurc.json"), "utf8")) as {
  owner: Address; amountIn: string; slippageBps: number; response: { data: Record<string, unknown> & { quote_ts: number; contracts: { execution_router: string }; tx: { to: string } } };
};
const fxOrder: SwapOrder = { owner: fx.owner, amountIn: BigInt(fx.amountIn), slippageBps: fx.slippageBps, direction: "USDC_TO_EURC" };
const reply = (body: unknown): typeof fetch => (async () => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
const clone = () => JSON.parse(JSON.stringify(fx.response)) as typeof fx.response;
const codeAsync = async (fetchImpl: typeof fetch, o: SwapOrder = fxOrder): Promise<string> => {
  try { await requestQuote(o, { fetchImpl }); return "no error"; } catch (e) { return e instanceof PeachSwapError ? e.code : `other: ${(e as Error).message}`; }
};

describe("a genuine captured USDC -> EURC quote (mock API replay)", () => {
  beforeAll(() => setSystemTime(new Date(fx.response.data.quote_ts + 1_000)));
  afterAll(() => setSystemTime());

  test("passes on the pinned router with USDC in and EURC out", async () => {
    const q = await requestQuote(fxOrder, { fetchImpl: reply(fx.response) });
    expect(q.validated.direction).toBe("USDC_TO_EURC");
    expect(q.validated.tokenIn.symbol).toBe("USDC");
    expect(q.validated.tokenOut.symbol).toBe("EURC");
    expect(q.validated.router).toBe(PEACH_V2_ROUTER);
    expect(q.validated.spender).toBe(PEACH_V2_ROUTER);
    expect(q.validated.minAmountOut < q.validated.expectAmountOut).toBe(true);
    expect(q.prepared.tx.to).toBe(PEACH_V2_ROUTER);
  });
  test("is requested with from = USDC and target = EURC, from the pinned host, without an API key", async () => {
    let seen = "";
    const spy = (async (url: string) => { seen = url; return new Response(JSON.stringify(fx.response), { status: 200 }); }) as unknown as typeof fetch;
    await requestQuote(fxOrder, { fetchImpl: spy });
    expect(seen.startsWith("https://api.peach.ag/arc/router/allowance/swap?")).toBe(true);
    expect(seen.toLowerCase()).toContain(`from=${USDC_ADDRESS.toLowerCase()}`);
    expect(seen.toLowerCase()).toContain(`target=${EURC_ADDRESS.toLowerCase()}`);
    expect(seen).toContain("chain_id=5042");
    expect(seen.toLowerCase()).not.toContain("apikey");
  });
  test("the same response is refused for an EURC -> USDC order (wrong direction)", async () => {
    const code = await codeAsync(reply(fx.response), { ...fxOrder, direction: "EURC_TO_USDC" });
    expect(["TOKEN_MISMATCH", "INVALID_RESPONSE"]).toContain(code);
  });
  test("an invalid router in the reverse response is rejected as INVALID_ROUTER", async () => {
    const r = clone();
    r.data.contracts.execution_router = OLD_HOST_ROUTER;
    r.data.tx.to = OLD_HOST_ROUTER;
    expect(await codeAsync(reply(r))).toBe("INVALID_ROUTER");
  });
  test("an unsupported direction never reaches the network", async () => {
    let calls = 0;
    const spy = (async () => { calls++; return new Response("{}"); }) as unknown as typeof fetch;
    expect(await codeAsync(spy, { ...fxOrder, direction: "USDC_TO_WETH" as SwapDirection })).toBe("INVALID_INPUT");
    expect(calls).toBe(0);
  });
});
