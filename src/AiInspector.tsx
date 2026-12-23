import { useMemo, useState } from "react";
import { useReadContract } from "wagmi";
import contractsJson from "./contracts.json";
import { generateVerdict, type AiAnalysis } from "./ai/verdict";
import { useAgentLive } from "./useAgentLive";

// ── Constants ───────────────────────────────────────────────────────────────

const ARC_MAINNET_ID = 5042;
const CONTRACTS = {
  score: contractsJson.contracts.PulseScoreV2.address as `0x${string}`,
};

const SCORE_ABI = [
  {
    name: "getStats", type: "function", stateMutability: "view",
    inputs: [{ name: "agent", type: "address" }],
    outputs: [
      { name: "score",                type: "uint256" },
      { name: "tier",                 type: "string"  },
      { name: "successCount",         type: "uint256" },
      { name: "failedCount",          type: "uint256" },
      { name: "disputesAgainstCount", type: "uint256" },
      { name: "disputesWonCount",     type: "uint256" },
    ],
  },
] as const;

// ── AiInspector component ─────────────────────────────────────────────────────

interface Props {
  /** Agent wallet address (owner field from PulseRegistryV2) */
  agentOwner: string;
  /** Optional agent display name */
  agentName?: string;
  /** Compact mode for leaderboard rows */
  compact?: boolean;
}

export function AiInspector({ agentOwner, agentName, compact = false }: Props) {
  const [nowSec] = useState(() => Math.floor(Date.now() / 1000));

  const { data: statsRaw } = useReadContract({
    address: CONTRACTS.score, abi: SCORE_ABI,
    functionName: "getStats",
    args: [agentOwner as `0x${string}`],
    chainId: ARC_MAINNET_ID,
    query: { enabled: !!agentOwner, refetchInterval: 60_000 },
  });
  // The same shared stream read the leaderboard uses (one request for every row, not three per row).
  const live = useAgentLive([]);

  const analysis = useMemo<AiAnalysis | null>(() => {
    if (!statsRaw) return null;
    const sr = statsRaw as readonly unknown[];
    const state = live.forOwner(agentOwner);
    const outcomes = live.outcomesFor(agentOwner);
    const running = state.activeStreamId !== null;
    return generateVerdict({
      score: Number(sr[0]), tier: sr[1] as string,
      success: Number(sr[2]), failed: Number(sr[3]),
      disputesAgainst: Number(sr[4]), disputesWon: Number(sr[5]),
      lastHeartbeatSec: state.lastHeartbeat, missedHeartbeats: 0,
      isTimedOut: state.state === "timedout",
      mode: 0, streamStatus: running ? 1 : -1, nowSec,
      hbState: !running ? "idle"
        : state.state === "timedout" ? "timedOut" : state.state === "critical" ? "atRisk" : state.state === "warn" ? "dueSoon" : "live",
      completed: outcomes.completed, reclaimed: outcomes.reclaimed, streamEnded: state.awaitingSettlement,
    });
  }, [statsRaw, live, agentOwner, nowSec]);

  if (!analysis) return null;

  const statusBg = analysis.statusColor === "green"
    ? "rgba(34,197,94,0.12)"
    : analysis.statusColor === "yellow"
    ? "rgba(234,179,8,0.12)"
    : "rgba(239,68,68,0.12)";
  const statusFg = analysis.statusColor === "green" ? "#16a34a"
    : analysis.statusColor === "yellow" ? "#b45309"
    : "#dc2626";
  const borderColor = analysis.statusColor === "green"
    ? "rgba(34,197,94,0.25)"
    : analysis.statusColor === "yellow"
    ? "rgba(234,179,8,0.25)"
    : "rgba(239,68,68,0.25)";

  if (compact) {
    return (
      <div className="mt-2 rounded-xl p-3"
           style={{ background: statusBg, border: `1px solid ${borderColor}` }}>
        <div className="flex items-center gap-2 mb-1">
          <span className="text-xs font-bold tracking-wider" style={{ color: statusFg }}>
            🤖 AI VERDICT
          </span>
          <span className="text-xs font-bold px-2 py-0.5 rounded-full"
                style={{ background: statusBg, color: statusFg, border: `1px solid ${borderColor}` }}>
            {analysis.status}
          </span>
          <span className="ml-auto text-xs" style={{ color: "#64748b" }}>
            {analysis.confidence}% confidence
          </span>
        </div>
        <p className="text-xs font-medium mb-1" style={{ color: "#0f172a" }}>{analysis.summary}</p>
        <p className="text-xs" style={{ color: "#475569" }}>💡 {analysis.recommendation}</p>
      </div>
    );
  }

  return (
    <div className="rounded-2xl p-4"
         style={{ background: "rgba(255,255,255,0.70)", backdropFilter: "blur(16px)",
                  border: `1px solid ${borderColor}`, boxShadow: "0 2px 12px rgba(0,0,0,0.06)" }}>
      {/* Header */}
      <div className="flex items-center gap-2 mb-3">
        <span className="text-sm font-bold tracking-wider" style={{ color: "#0f172a" }}>
          🤖 AI INSPECTOR
        </span>
        <span className="text-xs font-bold px-2.5 py-0.5 rounded-full"
              style={{ background: statusBg, color: statusFg, border: `1px solid ${borderColor}` }}>
          {analysis.status}
        </span>
        {agentName && (
          <span className="ml-1 text-xs truncate max-w-[120px]" style={{ color: "#64748b" }}>
            {agentName}
          </span>
        )}
        <span className="ml-auto text-xs mono" style={{ color: "#64748b" }}>
          {analysis.confidence}% confidence
        </span>
      </div>

      {/* Summary + recommendation */}
      <p className="text-sm font-medium mb-1" style={{ color: "#0f172a" }}>{analysis.summary}</p>
      <p className="text-xs mb-3" style={{ color: "#475569" }}>💡 {analysis.recommendation}</p>

      {/* Confidence bar */}
      <div className="h-1.5 rounded-full mb-3 overflow-hidden" style={{ background: "rgba(186,230,253,0.40)" }}>
        <div className="h-full rounded-full transition-all"
             style={{ width: `${analysis.confidence}%`,
                      background: analysis.statusColor === "green" ? "#22c55e"
                                : analysis.statusColor === "yellow" ? "#eab308"
                                : "#ef4444" }} />
      </div>

      {/* Signals grid */}
      <div className="grid grid-cols-2 gap-2">
        {analysis.signals.map(sig => (
          <div key={sig.label} className="rounded-xl px-3 py-2"
               style={{ background: "rgba(186,230,253,0.20)", border: "1px solid rgba(186,230,253,0.60)" }}>
            <div className="text-xs mb-0.5 font-semibold" style={{ color: "#64748b" }}>{sig.label}</div>
            <div className="text-xs font-bold"
                 style={{ color: sig.sentiment === "positive" ? "#16a34a"
                               : sig.sentiment === "negative" ? "#dc2626"
                               : "#0f172a" }}>
              {sig.sentiment === "positive" ? "▲ " : sig.sentiment === "negative" ? "▼ " : ""}
              {sig.value}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
