import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { V3_WRITE_CHAINS, v3Deployment } from "../../src/v3/deployments";
import { getUsdc, requireChain } from "../../src/onchain-facts";
import contractsJson from "../../src/contracts.json";
import { CURRENT_STREAM } from "../../src/streamVersions";

const record = (file: string) => JSON.parse(readFileSync(`contracts/deployments/${file}`, "utf8")) as { chainId: number; usdc: string; contracts: Record<string, string> };

describe("V3 deployment records (one per test network)", () => {
  test("exactly Base Sepolia (84532) and Arc Testnet (5042002), in chain id order", () => {
    expect(V3_WRITE_CHAINS.map((d) => d.chainId)).toEqual([84532, 5042002]);
    expect(V3_WRITE_CHAINS.map((d) => d.name)).toEqual(["Base Sepolia", "Arc Testnet"]);
  });
  test("the addresses are the ones in contracts/deployments, character for character", () => {
    const base = record("v3-base-sepolia.json"), arc = record("v3-arc-testnet.json");
    expect(v3Deployment(84532)?.stream).toBe(base.contracts.PulseStreamV3 as `0x${string}`);
    expect(v3Deployment(84532)?.registry).toBe(base.contracts.PulseRegistryV3 as `0x${string}`);
    expect(v3Deployment(5042002)?.stream).toBe(arc.contracts.PulseStreamV3 as `0x${string}`);
    expect(v3Deployment(5042002)?.registry).toBe(arc.contracts.PulseRegistryV3 as `0x${string}`);
  });
  test("the stream addresses match the ones documented for each rehearsal", () => {
    expect(v3Deployment(84532)?.stream.toLowerCase()).toBe("0x5289b8942fd8981fc85a6e56f09a1972307daf5c");
    expect(v3Deployment(5042002)?.stream.toLowerCase()).toBe("0xf4dff6518bf41d0e585a525dbbfb507d40c778ba");
  });
  test("USDC is the chain registry's USDC with 6 decimals, not a typed address", () => {
    for (const d of V3_WRITE_CHAINS) {
      expect(d.usdc.toLowerCase()).toBe(getUsdc(d.chainId)?.address.toLowerCase());
      expect(d.usdcDecimals).toBe(6);
    }
  });
  test("test networks only: every listed chain is a testnet, and Arc Mainnet or Ethereum are never listed", () => {
    for (const d of V3_WRITE_CHAINS) expect(requireChain(d.chainId).isTestnet).toBe(true);
    expect(v3Deployment(5042)).toBeUndefined();
    expect(v3Deployment(1)).toBeUndefined();
    expect(v3Deployment(8453)).toBeUndefined();
  });
  test("V2.3 is untouched: contracts.json still points at the live Arc Mainnet stream", () => {
    expect(contractsJson.chainId).toBe(5042);
    expect(contractsJson.contracts.PulseStreamV2.address).toBe("0xf2abae8d8d070d94f948bd86474dfdd5158b87f9");
    expect(CURRENT_STREAM).toBe("0xf2abae8d8d070d94f948bd86474dfdd5158b87f9");
    for (const d of V3_WRITE_CHAINS) expect(d.stream.toLowerCase()).not.toBe(CURRENT_STREAM.toLowerCase());
  });
});
