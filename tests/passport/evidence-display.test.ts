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
    expect(src.match(/<ScoreEvidenceStrip evidence=\{evidence\} signals=\{signals\} funders=\{funders\} \/>/g)?.length).toBe(2);
    expect(src.indexOf('label="Reputation score"')).toBeLessThan(src.lastIndexOf("<ScoreEvidenceStrip"));
  });
});

// ───────────── trust & reliability signals: wording, assistant context, prompt ─────────────
import { signalsView } from "../../src/passport/evidenceDisplay";
import { computeSybilSignals } from "../../src/passport/sybilSignals";

describe("how the signals are worded", () => {
  const wal = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;
  const rowsFrom = (funders: string[]): PassportRow[] => funders.map((f) => row({ funder: f }));
  test("no jobs: a plain 'none yet' for each, and no record breakdown to misread", () => {
    const v = signalsView(computeSybilSignals({ rows: [] }));
    expect(v.counterparties).toBe("No counterparties yet");
    expect(v.counterpartyNote).toBeNull();
    expect(v.decay).toBeNull();
    expect(v.decayNote).toBeNull();
    expect(v.uptime).toBe("No uptime checks yet");
    expect(v.uptimeNote).toContain("this page keeps no history between visits");
  });
  test("one wallet with 5 jobs: 5 raw, 1.94 weighted, with the reason", () => {
    const v = signalsView(computeSybilSignals({ rows: rowsFrom(Array(5).fill(wal(1))) }));
    expect(v.counterparties).toBe("Single-client history (1 wallet)");
    expect(v.counterpartyNote).toBe("1 distinct funder wallet");
    expect(v.decay).toBe("5 raw · 1.94 weighted");
    expect(v.decayNote).toContain("Repeat wallets count less each time");
  });
  test("five different wallets: nothing discounted, and it says so", () => {
    const v = signalsView(computeSybilSignals({ rows: rowsFrom([1, 2, 3, 4, 5].map(wal)) }));
    expect(v.counterparties).toBe("Diverse (5 unique wallets)");
    expect(v.counterpartyNote).toBe("5 distinct funder wallets");
    expect(v.decay).toBe("5 raw · 5 weighted");
    expect(v.decayNote).toBe("No repeat wallets, so nothing is discounted.");
  });
  test("uptime: honest when unchecked, the real share once checks exist", () => {
    const some = signalsView(computeSybilSignals({ rows: [], healthChecks: [{ state: "reachable" }, { state: "unreachable" }, { state: "reachable" }] }));
    expect(some.uptime).toBe("66.7% uptime (2 of 3 checks)");
    expect(some.uptimeNote).toBe("From the checks you ran in this visit only.");
  });
});

describe("the assistant is told the signals", () => {
  const wal = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;
  const ctxFor = (rows: PassportRow[], healthChecks: { state: "reachable" | "unreachable" }[] = []) => {
    const work = computeVerifiedWork(rows);
    return buildPassportContext({
      chain: { chainId: 84532, name: "Base Sepolia", isTestnet: true }, agentId: 3n, name: "demo", owner: "0xabc", payout: "0xabc", active: true, registeredAt: NOW - 30 * D,
      score: { kind: "baseline", score: 400n }, work, concentration: raterConcentration([]), aevum: undefined, payoutMatchesOwner: true, endpointHost: null, blockNumber: 100n,
      signals: computeSybilSignals({ rows, healthChecks }),
    }) as { trustSignals?: { counterpartyDiversity: Record<string, unknown>; repeatWalletWeighting: Record<string, unknown>; endpointUptime: Record<string, unknown>; note: string } };
  };
  test("a single-wallet repeat agent: the diversity, the weighted count and 'no checks' are all stated", () => {
    const t = ctxFor(Array.from({ length: 5 }, () => row()))
      .trustSignals!;
    expect(t.counterpartyDiversity).toMatchObject({ uniqueWallets: 1, summary: "Single-client history (1 wallet)", level: "single" });
    expect(t.repeatWalletWeighting).toMatchObject({ rawJobs: 5, weightedJobs: 1.94 });
    expect(t.endpointUptime).toMatchObject({ checks: 0, uptimePct: null, summary: "No uptime checks yet" });
    expect(String(t.endpointUptime.scope)).toContain("none is known");
    expect(t.note).toContain("cannot be detected");
  });
  test("with real checks, the observed uptime and how many checks it rests on", () => {
    const t = ctxFor([row()], [{ state: "reachable" }, { state: "unreachable" }]).trustSignals!;
    expect(t.endpointUptime).toMatchObject({ checks: 2, uptimePct: 50, summary: "50% uptime (1 of 2 checks)" });
    expect(String(t.endpointUptime.scope)).toContain("only the live checks run in this browser visit");
  });
  test("diverse counterparties are reported as such", () => {
    const rows = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => row({ funder: wal(n) }));
    const t = ctxFor(rows).trustSignals!;
    expect(t.counterpartyDiversity).toMatchObject({ uniqueWallets: 8, summary: "Diverse (8 unique wallets)", level: "diverse" });
    expect(t.repeatWalletWeighting).toMatchObject({ rawJobs: 8, weightedJobs: 8 });
  });
  test("without signals the key is absent, and the server keeps every field when they are there", () => {
    const none = buildPassportContext({
      chain: { chainId: 84532, name: "Base Sepolia", isTestnet: true }, agentId: 3n, name: "demo", owner: "0xabc", payout: "0xabc", active: true, registeredAt: NOW - D,
      score: { kind: "uninitialized" }, work: computeVerifiedWork([]), concentration: raterConcentration([]), aevum: undefined, payoutMatchesOwner: true, endpointHost: null, blockNumber: 1n,
    });
    expect("trustSignals" in JSON.parse(JSON.stringify(none))).toBe(false);
    const full = JSON.parse(JSON.stringify(ctxFor(Array.from({ length: 12 }, () => row()), [{ state: "reachable" }])));
    expect(sanitizeContext(full)).toEqual(full);
  });
  test("the system prompt tells the model to cite them and never to invent a check history", () => {
    expect(SYSTEM_PROMPT).toContain("trustSignals");
    expect(SYSTEM_PROMPT).toContain("counterparty diversity");
    expect(SYSTEM_PROMPT).toContain("weighted count against the raw count");
    expect(SYSTEM_PROMPT).toContain("observed uptime");
    expect(SYSTEM_PROMPT).toContain("never invent a check history, an uptime percentage or a wallet count");
    expect(SYSTEM_PROMPT).toContain("cannot be detected");
  });
});
