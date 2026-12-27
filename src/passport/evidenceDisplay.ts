// How the passport words its Score Evidence on screen. Pure text; the numbers all come from computeScoreEvidence.
import { EARLY_SAMPLE_MAX, type ScoreEvidence } from "./scoreEvidence";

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
