// The AI verdict engine: turns an agent's real on-chain numbers into one status and a short explanation.
// Pure (no network, no clock), so every rule below is covered by tests/ai/verdict.test.ts.

// Mode heartbeat+grace in seconds
const MODE_BUFFER: Record<number, number> = { 1: 900, 2: 3600, 3: 10800 };

// ── AI verdict engine (pure client-side) ────────────────────────────────────

export interface AiAnalysis {
  status: string;
  statusColor: "green" | "yellow" | "red";
  summary: string;
  recommendation: string;
  confidence: number; // 0-100
  signals: { label: string; value: string; sentiment: "positive" | "neutral" | "negative" }[];
}

export interface EngineInput {
  score: number;
  tier: string;
  success: number;
  failed: number;
  disputesAgainst: number;
  disputesWon: number;
  lastHeartbeatSec: number;  // unix seconds, 0 if unknown
  missedHeartbeats: number;
  isTimedOut: boolean;
  mode: number;              // 0 if no stream
  streamStatus: number;      // 0-5, -1 if no stream
  nowSec: number;
  /** Heartbeat state of the agent's RUNNING stream as the leaderboard computes it. Preferred over lastHeartbeatSec. */
  hbState?: "idle" | "live" | "dueSoon" | "atRisk" | "timedOut";
  /** Streams of this agent that were settled (status Completed). The v2.3 score contract never records these as successes. */
  completed?: number;
  /** Streams of this agent that were reclaimed. */
  reclaimed?: number;
  /** The stream has run its full duration and only waits to be settled: no heartbeat is expected from it. */
  streamEnded?: boolean;
}

export function generateVerdict(inp: EngineInput): AiAnalysis {
  const {
    score, tier, success: scoreSuccess, failed, disputesAgainst, disputesWon,
    lastHeartbeatSec, missedHeartbeats, isTimedOut, mode, streamStatus, nowSec,
  } = inp;

  // Settled streams are real completed work even though the v2.3 score contract does not count them as successes.
  const success = Math.max(scoreSuccess, inp.completed ?? 0);
  const total = success + failed;
  const winRate = total > 0 ? success / total : null;
  const hbAge = lastHeartbeatSec > 0 ? nowSec - lastHeartbeatSec : null;
  const buffer = MODE_BUFFER[mode] ?? 3600;
  const hasActiveStream = streamStatus === 1 && !inp.streamEnded; // an ended stream expects no more heartbeats
  const hasPausedStream = streamStatus === 2; // Paused

  // ── Score health ───────────────────────────────────────────────────────────
  let scoreHealth: "strong" | "moderate" | "weak" | "unproven";
  if (score >= 800)      scoreHealth = "strong";
  else if (score >= 500) scoreHealth = "moderate";
  else if (score > 0)    scoreHealth = "weak";
  else                   scoreHealth = "unproven";

  // ── Heartbeat health ───────────────────────────────────────────────────────
  let hbHealth: "healthy" | "lagging" | "critical" | "dead" | "idle";
  if (inp.hbState !== undefined) {
    hbHealth = inp.hbState === "timedOut" ? "dead" : inp.hbState === "atRisk" ? "critical"
      : inp.hbState === "dueSoon" ? "lagging" : inp.hbState === "live" ? "healthy" : "idle";
  } else if (isTimedOut && !inp.streamEnded)           hbHealth = "dead";
  else if (hbAge === null || !hasActiveStream)         hbHealth = "idle";
  else if (hbAge < buffer * 0.5)                      hbHealth = "healthy";
  else if (hbAge < buffer * 0.85)                     hbHealth = "lagging";
  else                                                 hbHealth = "critical";

  // ── Win-rate health ────────────────────────────────────────────────────────
  let perfHealth: "excellent" | "good" | "fair" | "poor" | "unknown";
  if (winRate === null)       perfHealth = "unknown";
  else if (winRate >= 0.90)   perfHealth = "excellent";
  else if (winRate >= 0.75)   perfHealth = "good";
  else if (winRate >= 0.50)   perfHealth = "fair";
  else                        perfHealth = "poor";

  // ── Dispute flag ──────────────────────────────────────────────────────────
  const disputeFlag = disputesAgainst > disputesWon && disputesAgainst > 0;

  // ── Derive overall status ─────────────────────────────────────────────────
  // "AT RISK" is a statement about the agent's record, so it needs evidence of a failure: a failed or reclaimed
  // stream, or a dispute lost. An overdue heartbeat alone (or an old, finished stream) only needs attention.
  const failureEvidence = failed > 0 || (inp.reclaimed ?? 0) > 0 || disputeFlag;
  const concerning = hbHealth === "critical" || perfHealth === "poor" || disputeFlag;
  let statusColor: AiAnalysis["statusColor"];
  let status: string;
  if (hbHealth === "dead") {
    statusColor = "red";   status = "DEAD";
  } else if (concerning && failureEvidence) {
    statusColor = "red";   status = "AT RISK";
  } else if (concerning || hbHealth === "lagging" || scoreHealth === "weak" || perfHealth === "fair") {
    statusColor = "yellow"; status = "NEEDS ATTENTION";
  } else if (scoreHealth === "unproven" && total === 0 && hbHealth === "idle") {
    statusColor = "yellow"; status = "UNVERIFIED";
  } else if (scoreHealth === "strong" && (hbHealth === "healthy" || hbHealth === "idle") && (winRate === null || winRate >= 0.5)) {
    statusColor = "green";  status = "TRUSTED";
  } else {
    statusColor = "green";  status = "ACTIVE";
  }

  // ── Summary sentence ──────────────────────────────────────────────────────
  const summaries: Record<string, string[]> = {
    dead:     [
      `Agent is unresponsive — heartbeat timed out${missedHeartbeats > 0 ? ` (${missedHeartbeats} missed)` : ""}. Funds are eligible for reclaim.`,
      `No heartbeat signal detected. Stream can be terminated and USDC returned to funder.`,
    ],
    critical: [
      `Heartbeat is ${hbAge ? Math.round(hbAge / 60) + "m" : "?"} overdue. Agent must check in immediately to avoid penalty.`,
      `Score is ${score}/1000 with ${failed} failed streams — reliability is declining.`,
    ],
    lagging:  [
      `Last heartbeat was ${hbAge ? Math.round(hbAge / 60) + " minutes ago" : "recent"}. Activity is present but slowing.`,
      `Agent is ${tier} tier with ${success} completed streams. Monitor for missed intervals.`,
    ],
    atRisk:   [
      `Win rate is ${winRate !== null ? (winRate * 100).toFixed(0) + "%" : "unknown"} across ${total} streams — performance below expectations.`,
      `${disputesAgainst} dispute${disputesAgainst !== 1 ? "s" : ""} resolved against this agent. Caution advised.`,
    ],
    healthy:  [
      `Agent is performing strongly — score ${score}/1000 (${tier}), ${success} successful streams, heartbeat on schedule.`,
      `${tier} tier agent with ${success} completions and a ${winRate !== null ? (winRate * 100).toFixed(0) + "%" : "solid"} success rate. Highly reliable.`,
    ],
    unverified: [
      `No streams completed yet. Agent is registered but awaiting first engagement.`,
      `Newly registered agent — no performance history on-chain. Review profile before funding.`,
    ],
  };

  let summaryKey: keyof typeof summaries;
  if (hbHealth === "dead")              summaryKey = "dead";
  else if (hbHealth === "critical")     summaryKey = "critical";
  else if (hbHealth === "lagging")      summaryKey = "lagging";
  else if (inp.failed > inp.success || disputeFlag) summaryKey = "atRisk";
  else if (scoreHealth === "unproven")  summaryKey = "unverified";
  else                                  summaryKey = "healthy";

  const summaryArr = summaries[summaryKey];
  const summary = summaryArr[Math.abs(score + missedHeartbeats) % summaryArr.length];

  // ── Recommendation ────────────────────────────────────────────────────────
  let recommendation: string;
  if (hbHealth === "dead") {
    recommendation = "Call cancelTimedOutStream() to reclaim unspent USDC and slash the agent's score.";
  } else if (hbHealth === "critical") {
    recommendation = "Agent should send a heartbeat within the next few minutes to avoid a reclaim penalty.";
  } else if (hbHealth === "lagging") {
    recommendation = "Monitor closely. If heartbeat is not sent before the grace period ends, funds can be reclaimed.";
  } else if (perfHealth === "poor") {
    recommendation = `Low win rate (${winRate !== null ? (winRate * 100).toFixed(0) + "%" : "unknown"}) — consider withholding new streams until the agent improves reliability.`;
  } else if (disputeFlag) {
    recommendation = `${disputesAgainst} unresolved dispute(s). Review agent history before committing further USDC.`;
  } else if (hasPausedStream) {
    recommendation = "Stream is paused. Unpause when ready to resume heartbeat tracking and fund accrual.";
  } else if (scoreHealth === "unproven") {
    recommendation = "Start with a small stream to build trust. Increase funding after the first successful completion.";
  } else if (scoreHealth === "moderate") {
    recommendation = `Agent is building reputation (${score}/1000). Completing more streams will advance to the next tier.`;
  } else {
    recommendation = `${tier} tier agent with a strong track record. Safe to engage for new streams.`;
  }

  // ── Confidence ────────────────────────────────────────────────────────────
  let confidence = 50;
  if (total >= 10)       confidence += 20;
  else if (total >= 3)   confidence += 10;
  if (score >= 700)      confidence += 15;
  if (disputesAgainst === 0) confidence += 10;
  if (hbHealth === "healthy") confidence += 10;
  if (hbHealth === "dead" || hbHealth === "critical") confidence = Math.max(confidence, 85);
  confidence = Math.min(100, confidence);

  // ── Signals ───────────────────────────────────────────────────────────────
  const signals: AiAnalysis["signals"] = [
    {
      label: "Reputation Score",
      value: `${score} / 1000 (${tier})`,
      sentiment: scoreHealth === "strong" ? "positive" : scoreHealth === "unproven" ? "neutral" : scoreHealth === "moderate" ? "neutral" : "negative",
    },
    {
      label: "Stream Win Rate",
      value: winRate !== null ? `${(winRate * 100).toFixed(0)}% (${success}W / ${failed}L)` : "No streams yet",
      sentiment: perfHealth === "excellent" || perfHealth === "good" ? "positive" : perfHealth === "unknown" ? "neutral" : "negative",
    },
    {
      label: "Heartbeat Status",
      value: hbHealth === "idle" ? "No active stream"
           : hbHealth === "dead" ? `Timed out (${missedHeartbeats} missed)`
           : hbHealth === "healthy" ? `On schedule (${hbAge ? Math.round(hbAge / 60) + "m ago" : "recent"})`
           : hbHealth === "lagging" ? `Lagging — ${hbAge ? Math.round(hbAge / 60) + "m ago" : "?"}`
           : `Critical — ${hbAge ? Math.round(hbAge / 60) + "m overdue" : "overdue"}`,
      sentiment: hbHealth === "healthy" || hbHealth === "idle" ? "positive"
               : hbHealth === "lagging" ? "neutral"
               : "negative",
    },
    {
      label: "Disputes",
      value: disputesAgainst === 0
        ? "None"
        : `${disputesAgainst} against / ${disputesWon} won`,
      sentiment: disputesAgainst === 0 ? "positive" : disputesWon >= disputesAgainst ? "neutral" : "negative",
    },
  ];

  return { status, statusColor, summary, recommendation, confidence, signals };
}

