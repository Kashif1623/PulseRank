// The V3 agents of one chain, straight from its registry and the passport views (no indexer, no stored list).
// Each row links to that agent's passport at /agent/<chainId>/<agentId>.
import { parseAbi } from "viem";
import { passportViewsAbi } from "./abi.generated";
import type { ReadClient } from "./read";
import { isTestAgentRow } from "./testAgents";

const registryAbi = parseAbi(["function agentCount() view returns (uint256)"]);

export interface AgentListRow {
  chainId: number;
  agentId: bigint;
  /** bytes32 hex, immutable, shown through agentName(). */
  name: string;
  owner: string;
  active: boolean;
  scoreInitialized: boolean;
  score: number;
  totalStreams: bigint;
  /** Self-declared link to the agent's profile file (may be empty). */
  profileURI: string;
}

/** Newest agents first, read in one pass at one block. `limit` bounds the number of requests. */
export async function loadAgentList(
  client: ReadClient,
  chain: { chainId: number; registry: `0x${string}`; passportViews: `0x${string}` },
  limit = 25,
): Promise<{ total: bigint; rows: AgentListRow[] }> {
  const blockNumber = await client.getBlockNumber();
  const total = (await client.readContract({ address: chain.registry, abi: registryAbi, functionName: "agentCount", blockNumber })) as bigint;
  const n = total > BigInt(limit) ? limit : Number(total);
  const ids = Array.from({ length: n }, (_, i) => total - BigInt(i));
  const results = await Promise.allSettled(ids.map((id) =>
    client.readContract({ address: chain.passportViews, abi: passportViewsAbi, functionName: "agentSnapshot", args: [id], blockNumber })));
  const rows: AgentListRow[] = [];
  results.forEach((r, i) => {
    if (r.status !== "fulfilled") return; // one unreadable agent never hides the others
    const s = r.value as { owner: string; name: string; active: boolean; scoreInitialized: boolean; score: bigint; totalStreams: bigint; profileURI: string };
    rows.push({
      chainId: chain.chainId, agentId: ids[i], name: s.name, owner: s.owner, active: s.active,
      scoreInitialized: s.scoreInitialized, score: Number(s.score), totalStreams: s.totalStreams, profileURI: s.profileURI ?? "",
    });
  });
  // Agents that have a score first (highest first), then the ones without one by newest id.
  // Internal smoke-test agents are never listed publicly (and do not count towards the total shown).
  const visible = rows.filter((r) => !isTestAgentRow(r.name, r.profileURI));
  const hidden = rows.length - visible.length;
  rows.length = 0;
  rows.push(...visible);
  rows.sort((a, b) => Number(b.scoreInitialized) - Number(a.scoreInitialized) || b.score - a.score || Number(b.agentId - a.agentId));
  return { total: total - BigInt(hidden), rows };
}

/** Same-origin link used inside the app; the QR code and shared links use passportUrl() with the production host. */
export function passportPath(chainId: number, agentId: bigint | number | string): string {
  return `/agent/${chainId}/${agentId.toString()}`;
}
