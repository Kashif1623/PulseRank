import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { evidenceView } from "../../src/passport/evidenceDisplay";
import { computeScoreEvidence, type EvidenceInput } from "../../src/passport/scoreEvidence";
import { buildPassportContext } from "../../src/passport/assistantContext";
import { computeVerifiedWork, type PassportRow } from "../../src/passport/compute";
import { raterConcentration } from "../../src/passport/concentration";
import { buildReceipt, type ReceiptContext } from "../../src/passport/receipts";
import { classifyRow } from "../../src/passport/compute";
import { SYSTEM_PROMPT, sanitizeContext } from "../../api/chat";

const NOW = 1_800_000_000, H = 3_600, D = 86_400;
const row = (over: Partial<PassportRow> = {}): PassportRow => ({
  streamId: 1n, funder: "0x00000000000000000000000000000000000000f1", status: 3, selfFunded: false, totalAmount: 1_000_000n, livenessEarned: 999_999n, livenessRefund: 1n,
  trancheEarnedNow: 0n, trancheRefundedNow: 0n, unresolvedNow: 0n, agentEarnedNow: 999_999n, durationSecs: 60n, startTime: BigInt(NOW - 3 * D), settledAt: BigInt(NOW - 3 * D + 60),
  outcome: 0, activeElapsedAtSettle: 60n, fullDuration: true, taskId: 0n, tagged: false, category: 0, proposedBlock: 1n, settledBlock: 2n, taggedBlock: 0n, ...over,
});
const zero = { successfulStreams: 0n, failedStreams: 0n, milestonesPassed: 0n, milestonesFailed: 0n, disputesLost: 0n, disputesWon: 0n };
const snapshot = { scoreInitialized: true, score: 400n, tier: "Silver", stats: zero, registeredAt: BigInt(NOW - 30 * D) };
const ev = (over: Partial<EvidenceInput> = {}) => computeScoreEvidence({ snapshot, rows: [], now: NOW, ...over });
const jobs = (n: number) => Array.from({ length: n }, () => row());

describe("how the strip words the evidence", () => {
  test("sample size reads exactly as specified", () => {
    expect(evidenceView(ev()).sample).toBe("No completed jobs yet");
    expect(evidenceView(ev({ rows: jobs(1) })).sample).toBe("Early sample · 1 job");
    expect(evidenceView(ev({ rows: jobs(2) })).sample).toBe("Early sample · 2 jobs");
    expect(evidenceView(ev({ rows: jobs(4) })).sample).toBe("Early sample · 4 jobs");
    expect(evidenceView(ev({ rows: jobs(5) })).sample).toBe("Established · 5 jobs");
    expect(evidenceView(ev({ rows: jobs(12) })).sample).toBe("Established · 12 jobs");
  });
  test("a small sample always carries a warning and an established one never does", () => {
    expect(evidenceView(ev()).sampleNote).toBe("No finished jobs, so the score is only a starting value.");
    expect(evidenceView(ev({ rows: jobs(2) })).sampleNote).toBe("Few jobs so far: read the score with care.");
    expect(evidenceView(ev({ rows: jobs(12) })).sampleNote).toBeNull();
    expect(evidenceView(ev({ rows: jobs(2) })).sampleTone).toBe("early");
    expect(evidenceView(ev({ rows: jobs(12) })).sampleTone).toBe("established");
    expect(evidenceView(ev()).sampleTone).toBe("none");
  });
  test("recency reads 'Last active …', and the honest alternatives stay as they are", () => {
    expect(evidenceView(ev({ liveness: { lastHeartbeatAt: NOW - 2 * H - 60 } })).recency).toBe("Last active 2h ago");
    expect(evidenceView(ev({ liveness: { lastHeartbeatAt: NOW - 2 * D - 60 } })).recency).toBe("Last active 2d ago");
    expect(evidenceView(ev({ snapshot: { ...snapshot, registeredAt: BigInt(NOW - 3 * H) } })).recency).toBe("Registered 3h ago, no streams yet");
    expect(evidenceView(ev({ snapshot: { ...snapshot, registeredAt: 0n } })).recency).toBe("No onchain activity yet");
  });
  test("disputes, response time and tones", () => {
    expect(evidenceView(ev()).disputes).toBe("No disputes recorded");
    expect(evidenceView(ev()).disputesTone).toBe("clear");
    expect(evidenceView(ev({ snapshot: { ...snapshot, stats: { ...zero, disputesLost: 1n } } })).disputesTone).toBe("note");
    expect(evidenceView(ev({ rows: [row({ status: 5 })] })).disputesTone).toBe("note");
    expect(evidenceView(ev({ disputesTracked: false })).disputes).toBe("Not tracked on this contract");
    expect(evidenceView(ev({ disputesTracked: false })).disputesTone).toBe("unknown");
    expect(evidenceView(ev()).responseTime).toBe("Not checked");
    expect(evidenceView(ev({ healthCheck: { state: "reachable", ms: 123 } })).responseTime).toBe("123 ms");
  });
  test("a partial read says the job count is a minimum", () => {
    expect(evidenceView(ev({ rows: jobs(2), complete: false })).partialNote).toBe("Only the newest streams were read, so the job count is a minimum.");
    expect(evidenceView(ev({ rows: jobs(2) })).partialNote).toBeNull();
  });
});

describe("the assistant is told the evidence", () => {
  const ctxFor = (e: ReturnType<typeof ev> | undefined, rows: PassportRow[] = []) => {
    const work = computeVerifiedWork(rows);
    return buildPassportContext({
      chain: { chainId: 84532, name: "Base Sepolia", isTestnet: true }, agentId: 3n, name: "pulserank-demo-research", owner: "0xabc", payout: "0xabc", active: true,
      registeredAt: NOW - 30 * D, score: { kind: "baseline", score: 400n }, work, concentration: raterConcentration([]), aevum: undefined, payoutMatchesOwner: true,
      endpointHost: null, blockNumber: 100n, evidence: e,
    }) as { scoreEvidence?: Record<string, unknown> & { disputes: Record<string, unknown> } };
  };
  test("sample size, disputes, response time and recency are all in the context", () => {
    const rows = jobs(2);
    const c = ctxFor(ev({ rows, snapshot: { ...snapshot, stats: { ...zero, disputesWon: 1n, disputesLost: 1n } }, healthCheck: { state: "reachable", ms: 88 }, liveness: { lastHeartbeatAt: NOW - 2 * H - 5 } }), rows).scoreEvidence!;
    expect(c.sampleSize).toBe("Early sample · 2 jobs");
    expect(c.completedJobs).toBe(2);
    expect(c.jobCountIsMinimum).toBe(false);
    expect(c.disputes).toMatchObject({ tracked: true, total: 2, won: 1, lost: 1, summary: "2 disputes: 1 won, 1 lost" });
    expect(c.responseTime).toBe("88 ms");
    expect(c.responseTimeMs).toBe(88);
    expect(c.recency).toBe("Last active 2h ago");
    expect(c.lastActiveSource).toBe("heartbeat");
    expect(String(c.note)).toContain("does not change it");
  });
  test("a new agent's context says so plainly, with nothing made up", () => {
    const c = ctxFor(ev()).scoreEvidence!;
    expect(c.sampleSize).toBe("No completed jobs yet");
    expect(c.completedJobs).toBe(0);
    expect(c.responseTime).toBe("Not checked");
    expect(c.responseTimeMs).toBeNull();
    expect(c.disputes.summary).toBe("No disputes recorded");
  });
  test("without evidence the key is simply absent", () => {
    expect("scoreEvidence" in JSON.parse(JSON.stringify(ctxFor(undefined)))).toBe(false);
  });
  test("the server keeps every field of it (nothing is dropped by its sanitizer or size cap)", () => {
    const rows = jobs(12);
    const original = JSON.parse(JSON.stringify(ctxFor(ev({ rows, healthCheck: { state: "reachable", ms: 30 } }), rows)));
    expect(sanitizeContext(original)).toEqual(original);
  });
  test("the system prompt tells the model to quote them, and never to invent them", () => {
    expect(SYSTEM_PROMPT).toContain("scoreEvidence");
    expect(SYSTEM_PROMPT).toContain("sample size");
    expect(SYSTEM_PROMPT).toContain("dispute record");
    expect(SYSTEM_PROMPT).toContain("response time");
    expect(SYSTEM_PROMPT).toContain("never invent any of those four facts");
  });
});

describe("the printed receipt carries the agent's evidence", () => {
  const ctx: ReceiptContext = { chainId: 84532, chainName: "Base Sepolia", isTestnet: true, agentId: 3n, agentName: "demo", owner: "0xabc", core: "0xdef", passportUrl: "https://www.pulserank.tech/agent/84532/3" };
  const classified = classifyRow(row());
  test("with evidence: four plain lines are added, right after the agent and stream facts", () => {
    const v = evidenceView(ev({ rows: jobs(2) }));
    const slip = buildReceipt(classified, undefined, { ...ctx, evidence: { sample: v.sample, disputes: v.disputes, responseTime: v.responseTime, recency: v.recency } });
    const by = Object.fromEntries(slip.lines.map((l) => [l.label, l.value]));
    expect(by["Agent record when printed"]).toBe("Early sample · 2 jobs");
    expect(by["Disputes and outcomes"]).toBe("No disputes recorded");
    expect(by["Response time"]).toBe("Not checked");
    expect(by["Last activity"]).toBe("Last active 2d ago");
  });
  test("without evidence nothing is added", () => {
    const labels = buildReceipt(classified, undefined, ctx).lines.map((l) => l.label);
    expect(labels).not.toContain("Agent record when printed");
    expect(labels).not.toContain("Response time");
  });
});

describe("printing", () => {
  const css = readFileSync("src/index.css", "utf8");
  test("the rest of the page is hidden only while a receipt slip is open, so the passport page itself prints", () => {
    expect(css).toContain("body.slip-open > *:not(.receipt-portal)");
    expect(css).not.toMatch(/\n\s*body > \*:not\(\.receipt-portal\)/);
    expect(css).toContain(".print-avoid-break");
  });
  test("the slip marks the page while it is open and unmarks it on close", () => {
    const src = readFileSync("src/passport/SlipModal.tsx", "utf8");
    expect(src).toContain('classList.add("slip-open")');
    expect(src).toContain('classList.remove("slip-open")');
  });
  test("the floating assistant and the other controls do not print", () => {
    expect(readFileSync("src/passport/PassportPage.tsx", "utf8")).toContain('<div className="no-print"><AiWidget /></div>');
    expect(css).toContain(".no-print { display: none !important; }");
  });
  test("the strip sits under the score, on both the new-agent and the established layout", () => {
    const src = readFileSync("src/passport/PassportSections.tsx", "utf8");
    expect(src.match(/<ScoreEvidenceStrip evidence=\{evidence\} \/>/g)?.length).toBe(2);
    expect(src.indexOf('label="Reputation score"')).toBeLessThan(src.lastIndexOf("<ScoreEvidenceStrip"));
  });
});
