/**
 * V3 deployment records the app can WRITE to, one per test network. The addresses come straight from the deployment
 * files in contracts/deployments (the same files the passport reads), so there is one source of truth and nothing is
 * typed twice. src/contracts.json (PulseRank V2.3 on Arc Mainnet) is not read or changed here.
 *
 * Test networks only: a chain is listed only if the chain registry marks it as a testnet, and a mainnet record can
 * never be added by accident.
 */
import type { Address } from "viem";
import baseSepoliaRecord from "../../contracts/deployments/v3-base-sepolia.json";
import arcTestnetRecord from "../../contracts/deployments/v3-arc-testnet.json";
import baseSepoliaPassport from "../../contracts/deployments/passport-base-sepolia.json";
import arcTestnetPassport from "../../contracts/deployments/passport-arc-testnet.json";
import { getChain, getUsdc } from "../onchain-facts";

export interface V3Deployment {
  chainId: number;
  name: string;
  /** PulseStreamV3: holds the escrow; every funder action goes here. */
  stream: Address;
  /** PulseRegistryV3: agent identity (agentId, owner, payout). */
  registry: Address;
  /** USDC ERC-20 the stream pulls (6 decimals). */
  usdc: Address;
  usdcDecimals: number;
  /** PulsePassportViews wired to this stream contract: lists one agent's streams (the core has no per-agent index). Absent if not deployed. */
  passportViews?: Address;
  /** PulseScoreV3 and PulseTaskV3, shown in the page footer with the stream and registry. Absent if the record lacks them. */
  score?: Address;
  task?: Address;
}

interface RawRecord { chainId: number; usdc?: string; contracts: Record<string, string> }
interface RawPassport { chainId: number; core?: string; contracts: Record<string, string> }

const isAddress = (v: unknown): v is Address => typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v);

function build(raw: RawRecord, passport: RawPassport): V3Deployment | null {
  const chain = getChain(raw.chainId);
  // Test networks only. A record for a mainnet is skipped, not trusted.
  if (!chain || !chain.isTestnet) return null;
  const stream = raw.contracts.PulseStreamV3;
  const registry = raw.contracts.PulseRegistryV3;
  const usdc = getUsdc(raw.chainId);
  if (!isAddress(stream) || !isAddress(registry) || !usdc) return null;
  // The record's own USDC must be the chain registry's USDC; otherwise the deployment is not used.
  if (raw.usdc && raw.usdc.toLowerCase() !== usdc.address.toLowerCase()) return null;
  // The passport reader counts only if it is wired to this exact stream contract.
  const views = passport.chainId === raw.chainId && passport.core?.toLowerCase() === stream.toLowerCase() ? passport.contracts.PulsePassportViews : undefined;
  return { chainId: raw.chainId, name: chain.name, stream, registry, usdc: usdc.address as Address, usdcDecimals: usdc.decimals, passportViews: isAddress(views) ? views : undefined,
    score: isAddress(raw.contracts.PulseScoreV3) ? raw.contracts.PulseScoreV3 : undefined, task: isAddress(raw.contracts.PulseTaskV3) ? raw.contracts.PulseTaskV3 : undefined };
}

const ALL: [RawRecord, RawPassport][] = [
  [baseSepoliaRecord, baseSepoliaPassport],
  [arcTestnetRecord, arcTestnetPassport],
];

/** Test networks where the Funder and Agent screens can act on V3 streams. Sorted by chain id. */
export const V3_WRITE_CHAINS: readonly V3Deployment[] = ALL
  .map(([record, passport]) => build(record, passport))
  .filter((d): d is V3Deployment => d !== null)
  .sort((a, b) => a.chainId - b.chainId);

export function v3Deployment(chainId: number): V3Deployment | undefined {
  return V3_WRITE_CHAINS.find((d) => d.chainId === chainId);
}
