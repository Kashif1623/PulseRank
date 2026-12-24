// Internal smoke-test agents (made while rehearsing the testnet deployments) must never appear in public views:
// not in lists, filters, exports or what the AI assistant is told about. They are recognised by their name
// (smoke + digits) or by a profile link that starts with ipfs://smoke.

import { hexToString, type Hex } from "viem";

const NAME = /^smoke\d+$/i;

export function isTestAgent(a: { name?: string | null; profileURI?: string | null }): boolean {
  const name = (a.name ?? "").trim();
  const uri = (a.profileURI ?? "").trim().toLowerCase();
  return NAME.test(name) || uri.startsWith("ipfs://smoke");
}

/** For a registry row, where the name is still the raw bytes32. */
export function isTestAgentRow(nameHex: string, profileURI: string | null | undefined): boolean {
  let name = "";
  try { name = hexToString(nameHex as Hex).replace(/\0+$/, ""); } catch { name = ""; }
  return isTestAgent({ name, profileURI });
}
