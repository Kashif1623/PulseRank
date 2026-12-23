import { describe, expect, test } from "bun:test";
import { maxUint256, type Address } from "viem";
import { EURC_ADDRESS, PEACH_V2_ROUTER, USDC_ADDRESS, MAX_SLIPPAGE_BPS } from "../../src/peach/constants";
import { PeachSwapError, friendlyMessage, toPeachError } from "../../src/peach/errors";
import { assertExactApproval, allowanceCovers, buildExactApproval } from "../../src/peach/approval";
import { assertStillFresh, formatUnits6, minOutFloor, parseEurcAmount, validatePrepared, type PreparedLike, type SwapOrder } from "../../src/peach/validate";

const OWNER: Address = "0x7BfEAfC7857C3b678F0beC15f9D25c26D4c08BA5";
const OTHER: Address = "0x1111111111111111111111111111111111111111";
const V1_ROUTER: Address = "0x2528F3190603B85A155D48C31946703d71f921ED";
const OLD_HOST_ROUTER: Address = "0x9e31fe1de3ee8bb6b44a9cbfac92438a962172ae";
const NOW = 1_800_000_000;

function good(over: Partial<PreparedLike> = {}, planOver: Partial<PreparedLike["execution"]["plan"]> = {}): PreparedLike {
  return {
    status: "TRANSACTION_READY", executionMode: "DIRECT_ALLOWANCE",
    isPartialFill: false, unfilledAmountIn: 0n,
    payer: OWNER, executor: OWNER, recipient: OWNER,
    tokenIn: EURC_ADDRESS, tokenOut: USDC_ADDRESS, nativeMode: 0,
    amountIn: 1_000_000n, expectAmountOut: 1_069_067n, customFeeBps: 0,
    executionRouterAddress: PEACH_V2_ROUTER, approvalSpender: PEACH_V2_ROUTER,
    tx: { to: PEACH_V2_ROUTER, data: "0xdeadbeef", value: 0n, amountOutMin: 1_063_721n },
    execution: { plan: {
      chainId: 5042n, router: PEACH_V2_ROUTER, payer: OWNER, executor: OWNER, recipient: OWNER,
      tokenIn: EURC_ADDRESS, tokenOut: USDC_ADDRESS, nativeMode: 0, amountIn: 1_000_000n,
      minAmountOut: 1_063_721n, expectedAmountOut: 1_069_067n, customFeeBps: 0n, deadline: BigInt(NOW + 120), ...planOver,
    } },
    paths: [{ provider: "TOPAZCL" }, { provider: "PANCAKE_INFINITY_CL" }, { provider: "TOPAZCL" }],
    ...over,
  };
}
const order: SwapOrder = { owner: OWNER, amountIn: 1_000_000n, slippageBps: 50 };
const code = (fn: () => unknown): string => { try { fn(); return "no error"; } catch (e) { return e instanceof PeachSwapError ? e.code : `other: ${(e as Error).message}`; } };

describe("an honest quote", () => {
  test("passes and is described in plain numbers", () => {
    const q = validatePrepared(good(), order, NOW);
    expect(q.rateText).toBe("1.069067");
    expect(q.expectAmountOut).toBe(1_069_067n);
    expect(q.minAmountOut).toBe(1_063_721n);
    expect(q.effectiveSlippageBps).toBe(50);
    expect(q.router).toBe(PEACH_V2_ROUTER);
    expect(q.spender).toBe(PEACH_V2_ROUTER);
    expect(q.providers).toEqual(["TOPAZCL", "PANCAKE_INFINITY_CL"]);
  });
  test("the router address matches case-insensitively (the API returns lowercase)", () => {
    const lower = PEACH_V2_ROUTER.toLowerCase() as Address;
    expect(code(() => validatePrepared(good({ tx: { ...good().tx, to: lower } }), order, NOW))).toBe("no error");
  });
});

describe("a wrong router is always rejected", () => {
  const cases: [string, PreparedLike][] = [
    ["the old-host router 0x9e31... as transaction target", good({ tx: { ...good().tx, to: OLD_HOST_ROUTER } })],
    ["the legacy V1 router as transaction target", good({ tx: { ...good().tx, to: V1_ROUTER } })],
    ["a random address as transaction target", good({ tx: { ...good().tx, to: OTHER } })],
    ["a wrong execution router in the response", good({ executionRouterAddress: OLD_HOST_ROUTER })],
    ["a wrong router inside the signed plan", good({}, { router: OLD_HOST_ROUTER })],
  ];
  for (const [name, p] of cases) test(name, () => expect(code(() => validatePrepared(p, order, NOW))).toBe("INVALID_ROUTER"));
  test("the error names the offending address", () => {
    expect(() => validatePrepared(good({ tx: { ...good().tx, to: OLD_HOST_ROUTER } }), order, NOW)).toThrow(/0x9e31fe1d/i);
  });
  test("a wrong approval spender is rejected", () => {
    expect(code(() => validatePrepared(good({ approvalSpender: OTHER }), order, NOW))).toBe("INVALID_SPENDER");
    expect(code(() => validatePrepared(good({ approvalSpender: V1_ROUTER }), order, NOW))).toBe("INVALID_SPENDER");
  });
});

describe("the quote must be exactly what was asked", () => {
  test("output going to someone else is rejected", () => {
    expect(code(() => validatePrepared(good({ recipient: OTHER }), order, NOW))).toBe("RECIPIENT_MISMATCH");
    expect(code(() => validatePrepared(good({}, { recipient: OTHER }), order, NOW))).toBe("RECIPIENT_MISMATCH");
    expect(code(() => validatePrepared(good({ payer: OTHER }), order, NOW))).toBe("RECIPIENT_MISMATCH");
  });
  test("wrong tokens are rejected", () => {
    expect(code(() => validatePrepared(good({ tokenOut: EURC_ADDRESS }), order, NOW))).toBe("TOKEN_MISMATCH");
    expect(code(() => validatePrepared(good({ tokenIn: USDC_ADDRESS }), order, NOW))).toBe("TOKEN_MISMATCH");
    expect(code(() => validatePrepared(good({}, { tokenOut: OTHER }), order, NOW))).toBe("TOKEN_MISMATCH");
  });
  test("a different input amount is rejected", () => {
    expect(code(() => validatePrepared(good({ amountIn: 999_999n }), order, NOW))).toBe("AMOUNT_MISMATCH");
    expect(code(() => validatePrepared(good({}, { amountIn: 2_000_000n }), order, NOW))).toBe("AMOUNT_MISMATCH");
  });
  test("a partial fill is rejected", () => {
    expect(code(() => validatePrepared(good({ isPartialFill: true }), order, NOW))).toBe("PARTIAL_FILL");
    expect(code(() => validatePrepared(good({ unfilledAmountIn: 1n }), order, NOW))).toBe("PARTIAL_FILL");
  });
  test("native value and native mode are rejected", () => {
    expect(code(() => validatePrepared(good({ tx: { ...good().tx, value: 1n } }), order, NOW))).toBe("NONZERO_VALUE");
    expect(code(() => validatePrepared(good({ nativeMode: 1 }), order, NOW))).toBe("INVALID_RESPONSE");
  });
  test("an extra fee is rejected", () => {
    expect(code(() => validatePrepared(good({ customFeeBps: 30 }), order, NOW))).toBe("CUSTOM_FEE");
    expect(code(() => validatePrepared(good({}, { customFeeBps: 30n }), order, NOW))).toBe("CUSTOM_FEE");
  });
  test("a chain other than Arc Mainnet is rejected", () => {
    expect(code(() => validatePrepared(good({}, { chainId: 5042002n }), order, NOW))).toBe("WRONG_CHAIN");
  });
  test("a response that is not a ready direct swap is rejected", () => {
    expect(code(() => validatePrepared(good({ status: "PENDING" }), order, NOW))).toBe("INVALID_RESPONSE");
    expect(code(() => validatePrepared(good({ executionMode: "PERMIT2" }), order, NOW))).toBe("INVALID_RESPONSE");
  });
});

describe("minimum received and expiry", () => {
  test("floor math matches the API's rounding", () => {
    expect(minOutFloor(1_069_067n, 50)).toBe(1_063_721n);
    expect(minOutFloor(1_000_000n, 0)).toBe(1_000_000n);
    expect(minOutFloor(1_000_000n, 9_999)).toBe(100n);
  });
  test("a minimum worse than the chosen slippage is rejected", () => {
    const p = good({ tx: { ...good().tx, amountOutMin: 1_000_000n } }, { minAmountOut: 1_000_000n });
    expect(code(() => validatePrepared(p, order, NOW))).toBe("MIN_OUT_TOO_LOW");
  });
  test("a minimum above the expected output, or inconsistent with the signed plan, is rejected", () => {
    expect(code(() => validatePrepared(good({ tx: { ...good().tx, amountOutMin: 2_000_000n } }, { minAmountOut: 2_000_000n }), order, NOW))).toBe("INVALID_RESPONSE");
    expect(code(() => validatePrepared(good({}, { minAmountOut: 1_063_000n }), order, NOW))).toBe("INVALID_RESPONSE");
  });
  test("slippage above the cap is refused before anything is asked", () => {
    expect(code(() => validatePrepared(good(), { ...order, slippageBps: MAX_SLIPPAGE_BPS + 1 }, NOW))).toBe("SLIPPAGE_TOO_HIGH");
    expect(code(() => validatePrepared(good(), { ...order, slippageBps: -1 }, NOW))).toBe("INVALID_INPUT");
    expect(code(() => validatePrepared(good(), { ...order, slippageBps: 0.5 }, NOW))).toBe("INVALID_INPUT");
  });
  test("an expired quote is rejected, and one valid for far too long is suspicious", () => {
    expect(code(() => validatePrepared(good({}, { deadline: BigInt(NOW - 1) }), order, NOW))).toBe("EXPIRED");
    expect(code(() => validatePrepared(good({}, { deadline: BigInt(NOW + 100_000) }), order, NOW))).toBe("INVALID_RESPONSE");
    expect(code(() => assertStillFresh(BigInt(NOW + 3), NOW))).toBe("EXPIRED");
    expect(code(() => assertStillFresh(BigInt(NOW + 60), NOW))).toBe("no error");
  });
  test("a quote without a route is rejected", () => {
    expect(code(() => validatePrepared(good({ paths: [] }), order, NOW))).toBe("NO_ROUTE");
  });
});

describe("amount input", () => {
  test("accepts plain decimals up to 6 places", () => {
    expect(parseEurcAmount("1")).toBe(1_000_000n);
    expect(parseEurcAmount("12.5")).toBe(12_500_000n);
    expect(parseEurcAmount("0.000001")).toBe(1n);
    expect(formatUnits6(1_069_067n)).toBe("1.069067");
    expect(formatUnits6(5n)).toBe("0.000005");
  });
  test("rejects everything else", () => {
    for (const bad of ["", "0", "0.0", "-1", "1e3", "1,5", "abc", "1.1234567", " ", "0x10"]) {
      expect(code(() => parseEurcAmount(bad))).toBe("INVALID_INPUT");
    }
  });
});

describe("approval is exact, never unlimited", () => {
  test("builds an approve of exactly the swap amount to the official router, on EURC", () => {
    const a = buildExactApproval(1_000_000n);
    expect(a.to).toBe(EURC_ADDRESS);
    expect(a.spender).toBe(PEACH_V2_ROUTER);
    expect(a.amount).toBe(1_000_000n);
    expect(code(() => assertExactApproval(a, 1_000_000n))).toBe("no error");
  });
  test("refuses to build zero or unlimited approvals", () => {
    expect(code(() => buildExactApproval(0n))).toBe("INVALID_INPUT");
    expect(code(() => buildExactApproval(maxUint256))).toBe("INVALID_INPUT");
  });
  test("refuses calldata that is not the exact approval", () => {
    const a = buildExactApproval(1_000_000n);
    expect(code(() => assertExactApproval(a, 1_000_001n))).toBe("UNLIMITED_APPROVAL");
    expect(code(() => assertExactApproval({ to: USDC_ADDRESS, data: a.data }, 1_000_000n))).toBe("TOKEN_MISMATCH");
    const unlimited = "0x095ea7b3" + PEACH_V2_ROUTER.slice(2).toLowerCase().padStart(64, "0") + "f".repeat(64);
    expect(code(() => assertExactApproval({ to: EURC_ADDRESS, data: unlimited as `0x${string}` }, 1_000_000n))).toBe("UNLIMITED_APPROVAL");
    const wrongSpender = "0x095ea7b3" + OTHER.slice(2).padStart(64, "0") + (1_000_000).toString(16).padStart(64, "0");
    expect(code(() => assertExactApproval({ to: EURC_ADDRESS, data: wrongSpender as `0x${string}` }, 1_000_000n))).toBe("INVALID_SPENDER");
    expect(code(() => assertExactApproval({ to: EURC_ADDRESS, data: "0x1234" }, 1_000_000n))).toBe("UNLIMITED_APPROVAL");
  });
  test("an existing allowance that already covers the swap needs no approval", () => {
    expect(allowanceCovers(1_000_000n, 1_000_000n)).toBe(true);
    expect(allowanceCovers(999_999n, 1_000_000n)).toBe(false);
    expect(allowanceCovers(0n, 1n)).toBe(false);
  });
});

describe("error mapping", () => {
  test("every code has a plain sentence", () => {
    expect(friendlyMessage("INVALID_ROUTER")).toMatch(/official Peach V2 router/);
    expect(friendlyMessage("EXPIRED")).toMatch(/fresh quote/);
  });
  test("wallet rejection, router mismatch, API and network failures are told apart", () => {
    expect(toPeachError(new Error("User rejected the request.")).code).toBe("REJECTED");
    const v = Object.assign(new Error("contracts.execution_router mismatch"), { name: "ExecutionRouterValidationError" });
    expect(toPeachError(v).code).toBe("INVALID_ROUTER");
    const v2 = Object.assign(new Error("response payer mismatch"), { name: "ExecutionRouterValidationError" });
    expect(toPeachError(v2).code).toBe("INVALID_RESPONSE");
    expect(toPeachError(Object.assign(new Error("boom"), { name: "ArcApiError" })).code).toBe("API_ERROR");
    expect(toPeachError(Object.assign(new Error("No route found"), { name: "ArcApiError" })).code).toBe("NO_ROUTE");
    expect(toPeachError(new TypeError("fetch failed")).code).toBe("NETWORK");
    expect(toPeachError(new PeachSwapError("EXPIRED", "x")).code).toBe("EXPIRED");
  });
});
