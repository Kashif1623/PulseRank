import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { arcTestnet, baseSepolia, mainnet } from "viem/chains";

// src/config.ts builds the live wallet config (ConnectKit, tracing) at import time and needs a full browser, so this
// test reads the source: the chain list and the transport map must name the same four chains.
const src = readFileSync("src/config.ts", "utf8");

describe("wallet chain list (src/config.ts)", () => {
  test("keeps Arc Mainnet, Arc Testnet and Ethereum in their old order and adds Base Sepolia last", () => {
    const m = /chains:\s*\[([^\]]+)\]/.exec(src);
    expect(m).not.toBeNull();
    expect(m![1].split(",").map((s) => s.trim())).toEqual(["arcMainnet", "arcTestnet", "mainnet", "baseSepolia"]);
  });
  test("every listed chain has a transport", () => {
    for (const name of ["arcMainnet", "arcTestnet", "mainnet", "baseSepolia"]) expect(src).toContain(`[${name}.id]:`);
  });
  test("the chains are the right ones", () => {
    expect([arcTestnet.id, baseSepolia.id, mainnet.id]).toEqual([5042002, 84532, 1]);
    expect(baseSepolia.testnet).toBe(true);
  });
  test("Base Sepolia is imported from viem, not defined by hand", () => {
    expect(src).toMatch(/import \{[^}]*baseSepolia[^}]*\} from 'viem\/chains'/);
  });
});
