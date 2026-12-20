/**
 * Reads an agent's live status from PulseStreamV3's read-only companion, page by page, so the answer is never a
 * guess from a partial view. Everything comes from the chain; there is no fallback data.
 */
import { useQuery } from "@tanstack/react-query";
import { maxUint256, parseAbi } from "viem";
import { usePublicClient } from "wagmi";
import { V3_CHAIN_ID, V3_ENABLED, V3_STREAM } from "./config";
import { mergeOverviewPages, type MergedOverview, type OverviewPage } from "./status";

export const V3_STATUS_ABI = parseAbi([
  "function streamViews() view returns (address)",
  "function agentOverviewPage(uint256 agentId, uint256 endExclusive, uint256 maxScan) view returns ((uint8 liveness, uint256 lastHeartbeatAt, uint256 nextDeadline, uint256 runningStreams, uint256 pausedStreams, uint256 awaitingSettlement, uint256 taskStreams, uint256 totalStreams, uint256 scanned, uint256 nextEnd))",
]);

const PAGE_SIZE = 100n;
/** Upper bound on pages per refresh (about 3,000 streams). Beyond it the result is flagged as partial. */
const MAX_PAGES = 30;

export interface AgentStatusResult extends MergedOverview {
  /** True when the page limit stopped the read before the whole history was covered. */
  truncated: boolean;
}

export function useAgentStatusV3(agentId: bigint | null) {
  const client = usePublicClient({ chainId: V3_CHAIN_ID });
  return useQuery<AgentStatusResult>({
    queryKey: ["v3-agent-status", V3_STREAM, V3_CHAIN_ID, agentId?.toString() ?? null],
    enabled: V3_ENABLED && agentId !== null && !!client,
    refetchInterval: 20_000,
    staleTime: 10_000,
    queryFn: async () => {
      if (!client || !V3_STREAM || agentId === null) throw new Error("V3 is not configured.");
      const views = (await client.readContract({
        address: V3_STREAM, abi: V3_STATUS_ABI, functionName: "streamViews",
      }));
      const pages: OverviewPage[] = [];
      let end = maxUint256;
      for (let i = 0; i < MAX_PAGES; i++) {
        const p = await client.readContract({
          address: views, abi: V3_STATUS_ABI, functionName: "agentOverviewPage", args: [agentId, end, PAGE_SIZE],
        });
        pages.push({ ...p });
        if (p.nextEnd === 0n) break;
        end = p.nextEnd;
      }
      const merged = mergeOverviewPages(pages);
      return { ...merged, truncated: !merged.complete };
    },
  });
}
