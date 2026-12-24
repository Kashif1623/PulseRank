// Safety checks for a Peach quote. The API is never trusted: the quote is checked against pinned
// addresses and against what the user asked for, using the SIGNED plan decoded from the calldata
// (the SDK decodes it), not only the JSON fields around it.
import { isAddressEqual, type Address, type Hex } from "viem";
import {
  EURC_ADDRESS, EURC_DECIMALS, MAX_PLAN_LIFETIME_SECS, MAX_SLIPPAGE_BPS, PEACH_CHAIN_ID, PEACH_V2_ROUTER, USDC_ADDRESS,
} from "./constants";
import { PeachSwapError } from "./errors";

/** The part of the SDK's PreparedDirectSwap that this module reads. Structural, so tests need no SDK. */
export interface PreparedLike {
  status: string;
  executionMode: string;
  isPartialFill?: boolean;
  unfilledAmountIn?: bigint;
  payer: Address;
  executor: Address;
  recipient: Address;
  tokenIn: Address;
  tokenOut: Address;
  nativeMode: number;
  amountIn: bigint;
  expectAmountOut: bigint;
  customFeeBps: number;
  executionRouterAddress: Address;
  approvalSpender: Address;
  tx: { to: Address; data: Hex; value?: bigint; amountOutMin: bigint };
  execution: {
    plan: {
      chainId: bigint;
      router: Address;
      payer: Address;
      executor: Address;
      recipient: Address;
      tokenIn: Address;
      tokenOut: Address;
      nativeMode: number;
      amountIn: bigint;
      minAmountOut: bigint;
      expectedAmountOut: bigint;
      customFeeBps: bigint;
      deadline: bigint;
    };
  };
  paths: ReadonlyArray<{ provider: string }>;
}

export interface SwapOrder {
  owner: Address;
  /** EURC base units (6 decimals). */
  amountIn: bigint;
  slippageBps: number;
}

export interface ValidatedQuote {
  amountIn: bigint;
  expectAmountOut: bigint;
  minAmountOut: bigint;
  /** USDC per 1 EURC, 6 decimals, as plain text. */
  rateText: string;
  requestedSlippageBps: number;
  effectiveSlippageBps: number;
  router: Address;
  spender: Address;
  deadline: bigint;
  providers: string[];
}

const eq = (a: string, b: string): boolean => isAddressEqual(a as Address, b as Address);
const bad = (code: ConstructorParameters<typeof PeachSwapError>[0], msg: string): never => { throw new PeachSwapError(code, msg); };

/** floor(expect * (10000 - bps) / 10000): the lowest minimum the chosen slippage allows. */
export function minOutFloor(expectAmountOut: bigint, slippageBps: number): bigint {
  return (expectAmountOut * BigInt(10_000 - slippageBps)) / 10_000n;
}

export function formatUnits6(v: bigint): string {
  const s = v.toString().padStart(EURC_DECIMALS + 1, "0");
  return `${s.slice(0, -EURC_DECIMALS)}.${s.slice(-EURC_DECIMALS)}`;
}

/** Strict EURC amount parser: digits with up to 6 decimals, nothing else. */
export function parseEurcAmount(text: string): bigint {
  const t = text.trim();
  if (!/^\d+(\.\d{1,6})?$/.test(t)) throw new PeachSwapError("INVALID_INPUT", "Enter a EURC amount with up to 6 decimals.");
  const [whole, frac = ""] = t.split(".");
  const v = BigInt(whole) * 10n ** BigInt(EURC_DECIMALS) + BigInt(frac.padEnd(EURC_DECIMALS, "0"));
  if (v <= 0n) throw new PeachSwapError("INVALID_INPUT", "Enter an amount above zero.");
  return v;
}

/**
 * Whether "Get quote" should be offered, and if not, the plain reason. The button is muted when there is nothing to
 * swap: no EURC in the wallet, nothing typed, an amount of zero, or more than the wallet holds.
 */
export function quoteInputState(text: string, balance: bigint | undefined): { ok: boolean; reason: string | null } {
  if (balance === 0n) return { ok: false, reason: "This wallet has no EURC to swap." };
  if (text.trim() === "") return { ok: false, reason: "Enter an amount." };
  let v: bigint;
  try { v = parseEurcAmount(text); } catch { return { ok: false, reason: /^\s*0*(\.0*)?\s*$/.test(text) ? "Amount must be more than 0." : "Enter an amount with up to 6 decimals." }; }
  if (balance !== undefined && v > balance) return { ok: false, reason: "That is more EURC than this wallet holds." };
  return { ok: true, reason: null };
}

export function validateOrder(order: SwapOrder): void {
  if (order.amountIn <= 0n) bad("INVALID_INPUT", "Amount must be above zero.");
  if (!Number.isInteger(order.slippageBps) || order.slippageBps < 0) bad("INVALID_INPUT", "Slippage must be a whole number of basis points.");
  if (order.slippageBps > MAX_SLIPPAGE_BPS) bad("SLIPPAGE_TOO_HIGH", `Slippage above ${MAX_SLIPPAGE_BPS / 100}% is not allowed.`);
}

export function validatePrepared(p: PreparedLike, order: SwapOrder, nowSec: number): ValidatedQuote {
  validateOrder(order);
  const plan = p.execution.plan;

  if (p.status !== "TRANSACTION_READY" || p.executionMode !== "DIRECT_ALLOWANCE") bad("INVALID_RESPONSE", "Quote is not a ready direct-allowance swap.");
  if (plan.chainId !== BigInt(PEACH_CHAIN_ID)) bad("WRONG_CHAIN", `Quote is for chain ${plan.chainId}, expected ${PEACH_CHAIN_ID}.`);

  // 1. the router: where the transaction goes, who the plan names, who the SDK reports. All must be the pinned V2 router.
  for (const [what, addr] of [["transaction target", p.tx.to], ["execution router", p.executionRouterAddress], ["plan router", plan.router]] as const) {
    if (!eq(addr, PEACH_V2_ROUTER)) bad("INVALID_ROUTER", `${what} is ${addr}, not the official Peach V2 router ${PEACH_V2_ROUTER}.`);
  }
  // 2. the only address that may ever be approved.
  if (!eq(p.approvalSpender, PEACH_V2_ROUTER)) bad("INVALID_SPENDER", `Approval spender is ${p.approvalSpender}, not ${PEACH_V2_ROUTER}.`);

  // 3. no native value, no native mode.
  if ((p.tx.value ?? 0n) !== 0n) bad("NONZERO_VALUE", "Transaction carries native value.");
  if (p.nativeMode !== 0 || plan.nativeMode !== 0) bad("INVALID_RESPONSE", "Native-token mode is not supported.");

  // 4. the output goes to the user's own wallet and the user pays.
  for (const who of [p.payer, p.executor, p.recipient, plan.payer, plan.executor, plan.recipient]) {
    if (!eq(who, order.owner)) bad("RECIPIENT_MISMATCH", `Quote names ${who}, not your wallet ${order.owner}.`);
  }

  // 5. EURC in, USDC out, both in the response and in the signed plan.
  for (const t of [p.tokenIn, plan.tokenIn]) if (!eq(t, EURC_ADDRESS)) bad("TOKEN_MISMATCH", `Input token is ${t}, not EURC.`);
  for (const t of [p.tokenOut, plan.tokenOut]) if (!eq(t, USDC_ADDRESS)) bad("TOKEN_MISMATCH", `Output token is ${t}, not USDC.`);

  // 6. exactly the amount asked, all of it.
  if (p.amountIn !== order.amountIn || plan.amountIn !== order.amountIn) bad("AMOUNT_MISMATCH", "Quoted input differs from the amount you entered.");
  if (p.isPartialFill === true || (p.unfilledAmountIn ?? 0n) !== 0n) bad("PARTIAL_FILL", "Quote only fills part of the amount.");

  // 7. no extra fee.
  if (p.customFeeBps !== 0 || plan.customFeeBps !== 0n) bad("CUSTOM_FEE", "Quote contains a custom fee.");

  // 8. minimum received: signed in the plan, equal to the transaction's, and no worse than the slippage chosen.
  if (p.expectAmountOut <= 0n || plan.expectedAmountOut !== p.expectAmountOut) bad("INVALID_RESPONSE", "Expected output is missing or inconsistent.");
  if (p.tx.amountOutMin !== plan.minAmountOut) bad("INVALID_RESPONSE", "Minimum output differs between the transaction and the signed plan.");
  if (p.tx.amountOutMin <= 0n || p.tx.amountOutMin > p.expectAmountOut) bad("INVALID_RESPONSE", "Minimum output is out of range.");
  if (p.tx.amountOutMin < minOutFloor(p.expectAmountOut, order.slippageBps)) bad("MIN_OUT_TOO_LOW", "Minimum received is lower than your slippage allows.");

  // 9. still valid, and not valid for suspiciously long.
  if (plan.deadline <= BigInt(nowSec)) bad("EXPIRED", "Quote has expired.");
  if (plan.deadline > BigInt(nowSec + MAX_PLAN_LIFETIME_SECS)) bad("INVALID_RESPONSE", "Quote stays valid for longer than requested.");

  // 10. a real route.
  if (p.paths.length === 0) bad("NO_ROUTE", "No route returned.");

  // Informational only (nearest basis point). The strict minimum-received check is above.
  const effective = Number(((p.expectAmountOut - p.tx.amountOutMin) * 20_000n + p.expectAmountOut) / (2n * p.expectAmountOut));
  return {
    amountIn: p.amountIn,
    expectAmountOut: p.expectAmountOut,
    minAmountOut: p.tx.amountOutMin,
    rateText: formatUnits6((p.expectAmountOut * 1_000_000n) / p.amountIn),
    requestedSlippageBps: order.slippageBps,
    effectiveSlippageBps: effective,
    router: PEACH_V2_ROUTER,
    spender: PEACH_V2_ROUTER,
    deadline: plan.deadline,
    providers: [...new Set(p.paths.map((x) => x.provider))],
  };
}

/** Right before sending: the same quote must still be valid and unchanged. */
export function assertStillFresh(deadline: bigint, nowSec: number, marginSec = 5): void {
  if (deadline <= BigInt(nowSec + marginSec)) throw new PeachSwapError("EXPIRED", "Quote is about to expire.");
}
