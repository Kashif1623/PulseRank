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
