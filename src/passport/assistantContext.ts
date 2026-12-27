// What the AI assistant is told about the page the person is looking at. Read-only, small, and made only of facts the
// page already shows. Nothing here can carry instructions: the server treats it as data and caps it again.
import type { Concentration } from "./concentration";
import type { AevumRecord } from "./aevum";
import type { VerifiedWork, ScoreState } from "./compute";
import { formatUsdcAmount } from "./compute";
import { evidenceView, signalsView } from "./evidenceDisplay";
import type { ScoreEvidence } from "./scoreEvidence";
import type { SybilSignals } from "./sybilSignals";

export interface PassportContextInput {
  chain: { chainId: number; name: string; isTestnet: boolean };
  agentId: bigint;
  name: string;
  owner: string;
  payout: string;
  active: boolean;
  registeredAt: number;
  score: ScoreState;
  work: VerifiedWork;
  concentration: Concentration;
  aevum: AevumRecord | undefined;
  payoutMatchesOwner: boolean;
  endpointHost: string | null;
  blockNumber: bigint;
  /** The Score Evidence shown beside the score, so the assistant quotes the same facts. */
  evidence?: ScoreEvidence;
  /** Counterparty diversity, repeat-wallet weighting and uptime, so the assistant can answer "could this score be gamed?". */
  signals?: SybilSignals;
}

const clean = (s: string, max = 80): string => s.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, max);

function evidenceBlock(e: ScoreEvidence): Record<string, unknown> {
  const v = evidenceView(e);
  const d = e.disputes;
  return {
    sampleSize: v.sample,
    completedJobs: e.completedJobs,
    jobCountIsMinimum: e.partial,
    completedButNotCounted: e.completedNotCounted,
    disputes: {
      tracked: d.tracked, total: d.total, won: d.won, lost: d.lost,
      endedEarly: d.endedEarly, cancelledProposals: d.cancelledProposals, failedStreams: d.failedStreams, summary: clean(d.label, 200),
    },
    responseTime: v.responseTime, responseTimeMs: e.responseTimeMs,
    recency: clean(v.recency, 80), lastActiveUnix: e.lastActiveAt, lastActiveSource: e.lastActiveSource,
    note: "Evidence describes the score; it does not change it. A small sample means the score is provisional.",
  };
}

function signalsBlock(s: SybilSignals): Record<string, unknown> {
  const v = signalsView(s);
  const u = s.endpointUptime;
  return {
    counterpartyDiversity: { uniqueWallets: s.uniqueCounterparties, summary: clean(s.concentrationNote, 120), level: s.diversity },
    repeatWalletWeighting: {
      rawJobs: s.repeatRaterDecay.rawCount, weightedJobs: s.repeatRaterDecay.effectiveWeightedCount,
      rule: "a wallet's 1st job counts 1, 2nd 0.5, 3rd 0.25; no wallet is worth more than 2",
    },
    endpointUptime: {
      checks: u.checks, uptimePct: u.uptimePct, summary: clean(u.label, 120),
      scope: u.checks === 0 ? "no uptime checks have been run, so none is known" : "only the live checks run in this browser visit; the app keeps no earlier history",
    },
    note: "Informational; never changes the score. A second wallet the agent controls cannot be detected. " + clean(v.uptimeNote, 160),
  };
}

export function buildPassportContext(i: PassportContextInput): Record<string, unknown> {
  const b = i.work.buckets;
  return {
    view: "agent_passport",
    chain: { id: i.chain.chainId, name: clean(i.chain.name), testnet: i.chain.isTestnet },
    readAtBlock: i.blockNumber.toString(),
    agent: {
      id: i.agentId.toString(), name: clean(i.name), active: i.active, owner: clean(i.owner, 42), payout: clean(i.payout, 42),
      registeredAtUnix: i.registeredAt,
      score: i.score.kind === "uninitialized" ? { state: "not started" }
        : i.score.kind === "baseline" ? { state: "starting value, not earned", value: i.score.score.toString() }
        : { state: "earned", value: i.score.score.toString(), tier: clean(i.score.tier, 20) },
    },
    work: {
      newAgent: i.work.isNewAgent,
      countedJobs: i.work.verifiedStreams,
      usdcSettled: formatUsdcAmount(i.work.verifiedUsdc),
      uniqueClients: i.work.uniqueClients,
      topClientSharePct: Math.round(i.work.topClientShare * 100),
      notCounted: {
        selfFunded: b.selfFunded.streams, settledEarly: b.settledEarly.streams, belowMinimum: b.belowThreshold.streams,
        reclaimed: b.reclaimed.streams, running: b.running.streams,
      },
    },
    clientConcentration: { level: i.concentration.level, uniqueClients: i.concentration.unique, countedStreams: i.concentration.total, topSharePct: i.concentration.topSharePct },
    aevum: !i.aevum || i.aevum.status === "error" ? { state: "unavailable" }
      : i.aevum.status === "none" ? { state: "no record" }
      : i.aevum.status === "running" ? { state: "calls locked, not graded yet", lockedCalls: i.aevum.running }
      : { state: "record", right: i.aevum.correct, wrong: i.aevum.wrong, abandoned: i.aevum.abandoned, tooFewCallsToJudge: i.aevum.tooFew, note: "abandoned calls count as wrong" },
    scoreEvidence: i.evidence ? evidenceBlock(i.evidence) : undefined,
    trustSignals: i.signals ? signalsBlock(i.signals) : undefined,
    health: { payoutMatchesOwner: i.payoutMatchesOwner, publicEndpointHost: i.endpointHost ? clean(i.endpointHost, 80) : null },
  };
}
