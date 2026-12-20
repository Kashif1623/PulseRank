/**
 * PulseRank V3 reader settings. V3 is not part of the live app until its stream contract is deployed:
 * with no address configured every V3 feature stays off and nothing is requested from the chain.
 *
 *   VITE_V3_STREAM_ADDRESS  the deployed PulseStreamV3 (public address, safe to ship in the bundle)
 *   VITE_V3_CHAIN_ID        the chain it lives on (default 5042, Arc Mainnet; use 84532 for Base Sepolia)
 */
import type { Address } from "viem";

const rawAddress = import.meta.env.VITE_V3_STREAM_ADDRESS as string | undefined;
const rawChain = Number(import.meta.env.VITE_V3_CHAIN_ID ?? 5042);

export const V3_STREAM: Address | null =
  rawAddress && /^0x[0-9a-fA-F]{40}$/.test(rawAddress) ? (rawAddress as Address) : null;

export const V3_CHAIN_ID: number = Number.isInteger(rawChain) && rawChain > 0 ? rawChain : 5042;

export const V3_ENABLED = V3_STREAM !== null;
