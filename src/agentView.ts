// The shared hook: one score read plus the shared stream data, run through deriveAgentView.
import { useMemo, useState } from "react";
import { useReadContract } from "wagmi";
import { SCORE, SCORE_ABI, deriveAgentView, statsFromRaw, type AgentView } from "./agentDerive";
import { useAgentLive } from "./useAgentLive";

/** The shared view of one agent (null until its score has loaded). */
export function useAgentView(owner: string | null | undefined): { view: AgentView | null; isLoading: boolean } {
  const [nowSec] = useState(() => Math.floor(Date.now() / 1000));
  const { data: statsRaw, isLoading } = useReadContract({
    address: SCORE, abi: SCORE_ABI, functionName: "getStats", args: [(owner ?? "0x0000000000000000000000000000000000000000") as `0x${string}`],
    chainId: 5042, query: { enabled: !!owner, staleTime: 30_000, refetchInterval: 60_000 },
  });
  const live = useAgentLive([]);
  const view = useMemo(() => {
    if (!owner || !statsRaw) return null;
    return deriveAgentView({
      stats: statsFromRaw(statsRaw),
      live: live.forOwner(owner), outcomes: live.outcomesFor(owner), nowSec,
    });
  }, [owner, statsRaw, live, nowSec]);
  return { view, isLoading };
}
