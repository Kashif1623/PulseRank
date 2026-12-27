// How the passport words its Score Evidence on screen. Pure text; the numbers all come from computeScoreEvidence.
import { EARLY_SAMPLE_MAX, type ScoreEvidence } from "./scoreEvidence";
import type { SybilSignals } from "./sybilSignals";

export type SampleTone = "none" | "early" | "established";
export type DisputeTone = "clear" | "note" | "unknown";

export interface EvidenceView {
  /** e.g. "No completed jobs yet", "Early sample · 2 jobs", "Established · 12 jobs" */
  sample: string;
  sampleTone: SampleTone;
  /** One short line that stops a 2-job agent being read like a long record. Null for an established agent. */
  sampleNote: string | null;
  disputes: string;
  disputesTone: DisputeTone;
  responseTime: string;
  /** e.g. "Last active 2h ago", "Registered 3h ago, no streams yet", "No onchain activity yet" */
  recency: string;
  /** Set when only the newest streams were read, so the job count is a minimum. */
  partialNote: string | null;
}

export function evidenceView(e: ScoreEvidence): EvidenceView {
  const n = e.completedJobs;
  const jobs = `${n} ${n === 1 ? "job" : "jobs"}`;
  const sampleTone: SampleTone = n <= 0 ? "none" : n <= EARLY_SAMPLE_MAX ? "early" : "established";
  const sample = sampleTone === "none" ? "No completed jobs yet" : sampleTone === "early" ? `Early sample · ${jobs}` : `Established · ${jobs}`;
  const sampleNote = sampleTone === "none" ? "No finished jobs, so the score is only a starting value."
    : sampleTone === "early" ? "Few jobs so far: read the score with care." : null;
  const d = e.disputes;
  const disputesTone: DisputeTone = !d.tracked ? "unknown"
    : (d.total ?? 0) === 0 && d.endedEarly === 0 && d.cancelledProposals === 0 && d.failedStreams === 0 ? "clear" : "note";
  return {
    sample, sampleTone, sampleNote,
    disputes: d.label, disputesTone,
    responseTime: e.responseTimeLabel,
    recency: e.recencyLabel.replace(/^Active /, "Last active "),
    partialNote: e.partial ? "Only the newest streams were read, so the job count is a minimum." : null,
  };
}

// ── Trust & reliability signals (from sybilSignals.ts) ──

export interface SignalsView {
  /** e.g. "Single-client history (1 wallet)", "Diverse (8 unique wallets)", "No counterparties yet" */
  counterparties: string;
  /** e.g. "3 distinct funder wallets"; null when there are none */
  counterpartyNote: string | null;
  /** e.g. "5 raw · 1.94 weighted"; null when there are no jobs, so nothing is shown that could look like a record */
  decay: string | null;
  decayNote: string | null;
  uptime: string;
  uptimeNote: string;
}

export function signalsView(s: SybilSignals): SignalsView {
  const { rawCount, effectiveWeightedCount } = s.repeatRaterDecay;
  const n = s.uniqueCounterparties;
  return {
    counterparties: s.concentrationNote,
    counterpartyNote: n > 0 ? `${n} distinct funder ${n === 1 ? "wallet" : "wallets"}` : null,
    decay: rawCount > 0 ? `${rawCount} raw · ${effectiveWeightedCount} weighted` : null,
    decayNote: rawCount === 0 ? null
      : effectiveWeightedCount < rawCount
        ? "Repeat wallets count less each time (1st job 1, 2nd 0.5, 3rd 0.25), so one wallet cannot inflate the record."
        : "No repeat wallets, so nothing is discounted.",
    uptime: s.endpointUptime.label,
    uptimeNote: s.endpointUptime.checks === 0
      ? 'No checks yet. Press "Run live check" in the Health check card; this page keeps no history between visits.'
      : "From the checks you ran in this visit only.",
  };
}
