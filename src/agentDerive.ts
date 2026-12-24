// The one function that turns an agent's raw chain data into what the screen says about it (no React, no wagmi).
// The leaderboard row's AI verdict and the floating Agent Inspector both call it, so they can never disagree about
// status, score, tier or win rate.
import contractsJson from "./contracts.json";
import { generateVerdict, type AiAnalysis } from "./ai/verdict";
import { tierLabel } from "./scoreDisplay";
import type { AgentLive, AgentOutcomes } from "./useAgentLive";

export type HbState = "idle" | "live" | "dueSoon" | "atRisk" | "timedOut";

export interface AgentStatsInput {
  score: number; tier: string; success: number; failed: number; disputesAgainst: number; disputesWon: number;
}
export interface AgentView extends AgentStatsInput {
  /** The tier as shown: "Unrated" until the score contract has scored the agent. */
  tierShown: string;
  completed: number;
  reclaimed: number;
  running: number;
  /** Settled streams count as wins even though the v2.3 score contract never records a success. */
  winSuccess: number;
  winTotal: number;
  /** Whole percent, or null when there is nothing to compare yet. */
  winRate: number | null;
  heartbeat: HbState;
  awaitingSettlement: boolean;
  /** One plain line about the stream state, shared by every place that shows status. */
  statusLine: string;
  analysis: AiAnalysis;
}

const HB: Record<AgentLive["state"], HbState> = { idle: "idle", ok: "live", warn: "dueSoon", critical: "atRisk", timedout: "timedOut" };

const STATUS_LINE: Record<HbState, string> = {
  idle: "No active stream",
  live: "Active stream, heartbeat on time",
  dueSoon: "Active stream, heartbeat due soon",
  atRisk: "Active stream, heartbeat overdue",
  timedOut: "Active stream, timed out",
};

export function deriveAgentView(input: { stats: AgentStatsInput; live: AgentLive; outcomes: AgentOutcomes; nowSec: number }): AgentView {
  const { stats, live, outcomes, nowSec } = input;
  const heartbeat = HB[live.state];
  const tierShown = tierLabel(stats.score, stats.tier);
  const winSuccess = Math.max(stats.success, outcomes.completed);
  const winTotal = winSuccess + stats.failed;
  const winRate = winTotal > 0 ? Math.round((winSuccess / winTotal) * 100) : null;
  const analysis = generateVerdict({
    score: stats.score, tier: tierShown, success: stats.success, failed: stats.failed,
    disputesAgainst: stats.disputesAgainst, disputesWon: stats.disputesWon,
    lastHeartbeatSec: live.lastHeartbeat, missedHeartbeats: 0, isTimedOut: heartbeat === "timedOut",
    mode: 0, streamStatus: heartbeat === "idle" ? -1 : 1, nowSec,
    hbState: heartbeat, completed: outcomes.completed, reclaimed: outcomes.reclaimed, streamEnded: live.awaitingSettlement,
  });
  const statusLine = heartbeat === "idle" && live.awaitingSettlement ? "Stream finished, waiting to be settled" : STATUS_LINE[heartbeat];
  return {
    ...stats, tierShown, completed: outcomes.completed, reclaimed: outcomes.reclaimed, running: outcomes.running,
    winSuccess, winTotal, winRate, heartbeat, awaitingSettlement: live.awaitingSettlement, statusLine, analysis,
  };
}

export const SCORE_ABI = [{
  name: "getStats", type: "function", stateMutability: "view",
  inputs: [{ name: "agent", type: "address" }],
  outputs: [
    { name: "score", type: "uint256" }, { name: "tier", type: "string" }, { name: "successCount", type: "uint256" },
    { name: "failedCount", type: "uint256" }, { name: "disputesAgainstCount", type: "uint256" }, { name: "disputesWonCount", type: "uint256" },
  ],
}] as const;
export const SCORE = contractsJson.contracts.PulseScoreV2.address as `0x${string}`;

/** The raw getStats result as the numbers every view uses. */
export function statsFromRaw(statsRaw: unknown): AgentStatsInput {
  const sr = statsRaw as readonly unknown[];
  return { score: Number(sr[0]), tier: sr[1] as string, success: Number(sr[2]), failed: Number(sr[3]), disputesAgainst: Number(sr[4]), disputesWon: Number(sr[5]) };
}
