// Peach (Arc Aggregator) V2 swap on Arc Mainnet. Every value here is pinned in code on purpose: nothing a
// remote API returns is trusted for an address (see validate.ts).
import { getAddress, type Address } from "viem";

export const PEACH_CHAIN_ID = 5042;

/**
 * The API host is pinned. The SDK's own default host (api-arc.cipheron.org) was seen returning a different
 * router (0x9e31...) than the official V2 one, which the router check below correctly rejects.
 */
export const PEACH_API_BASE = "https://api.peach.ag/arc";

/** Official Router V2: both the contract to call and the only allowed ERC-20 spender. It is an upgradeable proxy. */
export const PEACH_V2_ROUTER: Address = getAddress("0xb3401Af65D38cc51cAeC2DaC2D75cbC33525023d");

/** EURC on Arc Mainnet (6 decimals, checked on chain: symbol EURC). */
export const EURC_ADDRESS: Address = getAddress("0xbEf5f6d51CB62b58e6A8f77868681825C6fe21c1");
export const EURC_DECIMALS = 6;

/** USDC ERC-20 interface on Arc (6 decimals). Never mixed with the 18-decimal native gas view. */
export const USDC_ADDRESS: Address = getAddress("0x3600000000000000000000000000000000000000");
export const USDC_DECIMALS = 6;

/** The only two tokens this integration will ever swap, and the only two directions between them. */
export type SwapDirection = "EURC_TO_USDC" | "USDC_TO_EURC";
export interface SwapToken { symbol: "EURC" | "USDC"; address: Address; decimals: number }
export const EURC: SwapToken = { symbol: "EURC", address: EURC_ADDRESS, decimals: EURC_DECIMALS };
export const USDC: SwapToken = { symbol: "USDC", address: USDC_ADDRESS, decimals: USDC_DECIMALS };
export const DIRECTIONS: Readonly<Record<SwapDirection, { tokenIn: SwapToken; tokenOut: SwapToken }>> = {
  EURC_TO_USDC: { tokenIn: EURC, tokenOut: USDC },
  USDC_TO_EURC: { tokenIn: USDC, tokenOut: EURC },
};
export const DEFAULT_DIRECTION: SwapDirection = "EURC_TO_USDC";
export const isDirection = (x: unknown): x is SwapDirection => typeof x === "string" && Object.prototype.hasOwnProperty.call(DIRECTIONS, x);

/** USDC is also the gas token on Arc, so "Max" for a USDC input leaves this much (0.05 USDC) for network fees. */
export const USDC_FEE_RESERVE = 50_000n;

export const ARC_MAINNET_RPC = "https://rpc.mainnet.arc.io";

export const DEFAULT_SLIPPAGE_BPS = 50;
/** A quote asking for more tolerance than this is refused. */
export const MAX_SLIPPAGE_BPS = 500;
export const SLIPPAGE_PRESETS_BPS: readonly number[] = [10, 50, 100];
export const QUOTE_DEADLINE_SECS = 120;
/** A signed plan valid for longer than this is not what we asked for. */
export const MAX_PLAN_LIFETIME_SECS = 600;

/** Only used by the SDK for native-token swaps, which this integration never requests. */
export const UNUSED_NATIVE_WRAPPER: Address = "0x0000000000000000000000000000000000000000";
