// Every way a Peach swap can be refused, as one typed error the UI can show in plain words.

export type PeachErrorCode =
  | "INVALID_INPUT"
  | "WRONG_CHAIN"
  | "INVALID_ROUTER"
  | "INVALID_SPENDER"
  | "TOKEN_MISMATCH"
  | "AMOUNT_MISMATCH"
  | "PARTIAL_FILL"
  | "RECIPIENT_MISMATCH"
  | "NONZERO_VALUE"
  | "CUSTOM_FEE"
  | "SLIPPAGE_TOO_HIGH"
  | "MIN_OUT_TOO_LOW"
  | "EXPIRED"
  | "NO_ROUTE"
  | "INVALID_RESPONSE"
  | "API_ERROR"
  | "NETWORK"
  | "UNLIMITED_APPROVAL"
  | "SIMULATION_FAILED"
  | "REJECTED";

export class PeachSwapError extends Error {
  readonly code: PeachErrorCode;
  constructor(code: PeachErrorCode, message: string) {
    super(message);
    this.name = "PeachSwapError";
    this.code = code;
  }
}

const WORDS: Record<PeachErrorCode, string> = {
  INVALID_INPUT: "Check the amount and slippage you entered.",
  WRONG_CHAIN: "Peach swaps work on Arc Mainnet only.",
  INVALID_ROUTER: "The quote named a router that is not the official Peach V2 router. It was rejected and nothing was sent.",
  INVALID_SPENDER: "The quote asked you to approve an address that is not the official Peach V2 router. It was rejected.",
  TOKEN_MISMATCH: "The quote is not for the tokens you chose (only EURC and USDC are supported). It was rejected.",
  AMOUNT_MISMATCH: "The quote does not match the amount you asked for. It was rejected.",
  PARTIAL_FILL: "Only part of your amount could be swapped. It was rejected so nothing is left half done.",
  RECIPIENT_MISMATCH: "The quote would send the swapped tokens somewhere other than your wallet. It was rejected.",
  NONZERO_VALUE: "The quote tried to attach native value to the swap. It was rejected.",
  CUSTOM_FEE: "The quote contains an extra fee you did not ask for. It was rejected.",
  SLIPPAGE_TOO_HIGH: "That slippage is higher than the safety limit.",
  MIN_OUT_TOO_LOW: "The quote's minimum received is worse than your slippage allows. It was rejected.",
  EXPIRED: "This quote has expired. Get a fresh quote.",
  NO_ROUTE: "Peach found no route for this amount right now.",
  INVALID_RESPONSE: "Peach returned an answer that failed the safety checks. Nothing was sent.",
  API_ERROR: "Peach could not give a quote right now.",
  NETWORK: "Could not reach Peach. Check your connection and try again.",
  UNLIMITED_APPROVAL: "Refused: the approval was not the exact swap amount.",
  SIMULATION_FAILED: "The swap would fail if sent right now, so it was not sent.",
  REJECTED: "You rejected the request in your wallet.",
};

export function friendlyMessage(code: PeachErrorCode): string {
  return WORDS[code];
}

/** Maps whatever the SDK, fetch or the wallet threw to one PeachSwapError. */
export function toPeachError(e: unknown): PeachSwapError {
  if (e instanceof PeachSwapError) return e;
  const name = e instanceof Error ? e.name : "";
  const msg = e instanceof Error ? e.message : String(e);
  const lower = msg.toLowerCase();
  if (/user rejected|user denied|rejected the request|action_rejected/.test(lower)) return new PeachSwapError("REJECTED", msg);
  if (name === "ExecutionRouterValidationError") {
    if (/router/.test(lower) && /mismatch/.test(lower)) return new PeachSwapError("INVALID_ROUTER", msg);
    if (/spender/.test(lower)) return new PeachSwapError("INVALID_SPENDER", msg);
    return new PeachSwapError("INVALID_RESPONSE", msg);
  }
  if (name === "ArcApiError") {
    if (/no route|route not found|insufficient liquidity/.test(lower)) return new PeachSwapError("NO_ROUTE", msg);
    // The SDK wraps a failed fetch (no connection, DNS, timeout) in its own API error.
    if (/failed to fetch|fetch failed|network|timeout|timed out|econn|enotfound/.test(lower)) return new PeachSwapError("NETWORK", msg);
    return new PeachSwapError("API_ERROR", msg);
  }
  if (name === "AbortError" || name === "TimeoutError" || /failed to fetch|fetch failed|network|timeout|timed out|econn/.test(lower)) {
    return new PeachSwapError("NETWORK", msg);
  }
  return new PeachSwapError("API_ERROR", msg);
}
