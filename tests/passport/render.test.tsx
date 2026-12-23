import { describe, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

// The hooks module pulls in import.meta.glob (a Vite feature). The sections only need the proof hook, and it is
// not used until a reader opens a row, so a stub keeps this a pure render test.
let proofData: unknown = {};
let blockTimes: Record<string, number> | undefined;
mock.module("../../src/passport/usePassport", () => ({
  useRowProof: () => ({ isLoading: false, isError: false, data: proofData }),
  useBlockTimes: () => ({ isLoading: false, isError: false, data: blockTimes }),
}));

const { computeVerifiedWork } = await import("../../src/passport/compute");
const S = await import("../../src/passport/PassportSections");

const chain = {
  chainId: 84532, name: "Base Sepolia", isTestnet: true,
  core: "0x5289b8942fd8981fc85a6e56f09a1972307daf5c", registry: "0x25d07449b5c460b5c9290aa1266f5f7b141f7f43",
  passportViews: "0x00000000000000000000000000000000000a0001", workTags: "0x00000000000000000000000000000000000a0002",
} as never;

const A = "0x00000000000000000000000000000000000000a1";
const B = "0x00000000000000000000000000000000000000b2";
const zeroStats = { successfulStreams: 0n, failedStreams: 0n, milestonesPassed: 0n, milestonesFailed: 0n, disputesLost: 0n, disputesWon: 0n };

function snapshot(over: Record<string, unknown> = {}) {
  return {
    chainId: 84532n, asOfBlock: 100n, agentId: 7n, owner: "0x00000000000000000000000000000000000000d4", payout: "0x00000000000000000000000000000000000000d4",
    name: "0x6167656e74616c70686100000000000000000000000000000000000000000000", profileURI: "ipfs://alpha", registeredAt: 1_800_000_000n,
    active: true, scoreModule: "0x00000000000000000000000000000000000000c5", scoreInitialized: true, score: 400n, tier: "Bronze",
    stats: zeroStats, totalStreams: 0n, ...over,
  };
}
function row(over: Record<string, unknown> = {}) {
  return {
    streamId: 1n, funder: A, status: 3, selfFunded: false, totalAmount: 10_000_000n, livenessEarned: 10_000_000n, livenessRefund: 0n,
    trancheEarnedNow: 0n, trancheRefundedNow: 0n, unresolvedNow: 0n, agentEarnedNow: 10_000_000n, durationSecs: 3600n, startTime: 1000n,
    settledAt: 4600n, outcome: 0, activeElapsedAtSettle: 3600n, fullDuration: true, taskId: 0n, tagged: false, category: 0,
    proposedBlock: 1n, settledBlock: 2n, taggedBlock: 0n, ...over,
  };
}
function data(rows: ReturnType<typeof row>[], snap = snapshot({ totalStreams: BigInt(rows.length) })) {
  return { blockNumber: 100n, snapshot: snap, rows, complete: true, pagesRead: 1, liveness: null } as never;
}
const html = (el: React.JSX.Element) => renderToStaticMarkup(el);

describe("passport page text", () => {
  test("a brand-new agent says so honestly and shows no numbers", () => {
    const d = data([]);
    const out = html(<S.VerifiedWorkCard chain={chain} data={d} work={computeVerifiedWork([])} />);
    expect(out).toContain("New Agent - No verified work yet");
    expect(out).not.toContain("Completed jobs");
    expect(out).not.toContain("USDC settled");
  });

  test("verified work shows real figures and every stat links to proof", () => {
    const rows = [row(), row({ streamId: 2n, funder: B, agentEarnedNow: 5_000_000n, totalAmount: 5_000_000n })];
    const out = html(<S.VerifiedWorkCard chain={chain} data={data(rows)} work={computeVerifiedWork(rows)} />);
    expect(out).toContain("Completed jobs");
    expect(out).toContain("15.000000 USDC");
    expect(out).toContain("Unique funder wallets");
    const proofs = out.match(/href="https:\/\/sepolia\.basescan\.org\/address\/0x[0-9a-fA-F]{40}"/g) ?? [];
    expect(proofs.length).toBeGreaterThanOrEqual(5); // four metrics plus the client rows
  });

  test("self-funded streams are separated and never added to the settled total", () => {
    const rows = [row(), row({ streamId: 2n, funder: B, selfFunded: true, agentEarnedNow: 99_000_000n, totalAmount: 99_000_000n })];
    const work = computeVerifiedWork(rows);
    const main = html(<S.VerifiedWorkCard chain={chain} data={data(rows)} work={work} />);
    expect(main).toContain("10.000000 USDC");
    expect(main).not.toContain("109.000000");
    const excluded = html(<S.ExcludedCard work={work} />);
    expect(excluded).toContain("Self-funded");
    expect(excluded).toContain("99.000000 USDC");
  });

  test("a 400 starting score is called a starting value, never an earned tier", () => {
    const rows = [row()];
    const out = html(<S.VerifiedWorkCard chain={chain} data={data(rows)} work={computeVerifiedWork(rows)} />);
    expect(out).toContain("starting value, not earned yet");
    expect(out).not.toContain("Tier Bronze");
  });

  test("an agent the score module never saw shows 'None yet', not zero", () => {
    const rows = [row()];
    const d = data(rows, snapshot({ scoreInitialized: false, score: 0n, totalStreams: 1n }));
    const out = html(<S.VerifiedWorkCard chain={chain} data={d} work={computeVerifiedWork(rows)} />);
    expect(out).toContain("None yet");
  });

  test("the header shows the registry status, and the agent's own text lives in the profile card (self-declared there)", () => {
    const out = html(<S.HeaderCard chain={chain} data={data([])} nowSec={1_800_000_100} />);
    expect(out).toContain("ACTIVE");
    expect(out).toContain("test network");
    expect(out).not.toContain("ipfs://alpha");     // agent-written text is no longer mixed into the header
  });

  test("client categories are labelled as set by the paying client and untagged work stays untagged", () => {
    const rows = [row({ tagged: true, category: 2 }), row({ streamId: 2n, funder: B })];
    const out = html(<S.VerifiedWorkCard chain={chain} data={data(rows)} work={computeVerifiedWork(rows)} />);
    expect(out).toContain("labelled by the paying client");
    expect(out).toContain("Research · 1");
    expect(out).toContain("Untagged · 1");
  });
});

describe("pre-registration activity text", () => {
  test("an explorer failure is 'unavailable', never an empty or zero history", () => {
    const out = html(<S.PreRegCard loading={false} history={{ status: "unavailable", reason: "Explorer answered HTTP 429." }} />);
    expect(out).toContain("History unavailable");
    expect(out).not.toContain("No transactions found");
  });
  test("a wallet with no earlier activity says exactly that", () => {
    const out = html(<S.PreRegCard loading={false} history={{ status: "ok", empty: true, firstTxAt: null, sample: [], sampleIsComplete: true, distinctContractsInSample: 0, addressUrl: "https://x/addr" }} />);
    expect(out).toContain("No transactions from or to this wallet were found before registration");
  });
  test("listed activity is labelled explorer-indexed and every item links out", () => {
    const history = {
      status: "ok" as const, empty: false, firstTxAt: 1_700_000_000, sampleIsComplete: false, distinctContractsInSample: 2,
      addressUrl: "https://x/addr",
      sample: [{ hash: "0xabc", timestamp: 1_700_000_000, method: "swap", toName: null, toIsContract: true, toAddress: "0xdef", isCreation: false, url: "https://x/tx/0xabc" }],
    };
    const out = html(<S.PreRegCard loading={false} history={history} />);
    expect(out).toContain("explorer-indexed");
    expect(out).toContain('href="https://x/tx/0xabc"');
    expect(out).toContain("not an endorsement");
  });
});


// ── Pro passport: registry record, profile, receipt slip ────────────────────────────────────────────────────────────
const P = await import("../../src/passport/PassportPro");
const { receiptContext } = { receiptContext: (c: typeof chain): import("../../src/passport/receipts").ReceiptContext => ({
  chainId: c.chainId, chainName: c.name, isTestnet: true, agentId: 2n, agentName: "Sentinel", owner: A, core: c.core, passportUrl: "https://www.pulserank.tech/agent/84532/2",
}) };
const { ReceiptSlip } = await import("../../src/passport/ReceiptSlip");
const HASH = "0x" + "c".repeat(64);
const snap = { owner: A, payout: B, active: true } as unknown as import("../../src/passport/read").PassportSnapshot;

describe("status badge", () => {
  test("ACTIVE and DEACTIVATED come from the registry flag", () => {
    expect(renderToStaticMarkup(<P.StatusBadge active={true} />)).toContain("ACTIVE");
    const off = renderToStaticMarkup(<P.StatusBadge active={false} />);
    expect(off).toContain("DEACTIVATED");
    expect(off).not.toContain("ACTIVE<");
  });
});

describe("registry record card", () => {
  const ev = (type: string, extra: object = {}) => ({ type, agentId: 2n, block: 10n, timestamp: 1_800_000_000, index: 0, txHash: HASH, ...extra });
  const history = { complete: true, events: [
    ev("registered"), ev("deactivated", { block: 20n, txHash: "0x" + "d".repeat(64) }),
    ev("payoutProposed", { block: 30n, payout: B, effectiveAt: 1_800_090_000, txHash: "0x" + "e".repeat(64) }),
    ev("externalIdLinked", { block: 40n, label: "0x" + Buffer.from("erc8004").toString("hex").padEnd(64, "0"), value: "https://example.com/proof" }),
    ev("externalIdLinked", { block: 41n, label: "0x" + Buffer.from("note").toString("hex").padEnd(64, "0"), value: "javascript:alert(1)" }),
  ] } as unknown as import("../../src/passport/registryHistory").RegistryHistory;
  const html = renderToStaticMarkup(<P.RegistryCard chain={chain} snapshot={snap} query={{ isLoading: false, data: history }} />);
  test("status history, pending payout change and linked IDs, each with a transaction link", () => {
    expect(html).toContain("Deactivated by the owner");
    expect(html).toContain("Payout change pending");
    expect(html).toContain("ERC-8004");
    expect(html.match(/https:\/\/sepolia\.basescan\.org\/tx\//g)!.length).toBeGreaterThanOrEqual(4);
    expect(html).toContain("self-declared");
  });
  test("a dangerous linked value is text, never a link", () => {
    expect(html).toContain("javascript:alert(1)");
    expect(html).not.toContain('href="javascript');
    expect(html).toContain('href="https://example.com/proof"');
  });
  test("an unreadable history says so and keeps the on-chain status", () => {
    const down = renderToStaticMarkup(<P.RegistryCard chain={chain} snapshot={snap} query={{ isLoading: false, data: { events: [], complete: false, unavailable: "The explorer answered 429." } }} />);
    expect(down).toContain("could not be read right now");
    expect(down).toContain("ACTIVE");
  });
});

describe("agent profile card", () => {
  const ok = (domain: object, integrity = "match") => ({ status: "ok", warnings: ["tag ignored: bad!"], integrity, domain,
    data: { name: "Sentinel", description: "Watches things.", version: "1.0", categories: ["Monitoring"], tags: ["defi"], endpoints: { a2a: "https://agent.example.com/a2a", health: "https://agent.example.com/health" } } }) as unknown as import("../../src/passport/metadataFetch").AgentProfile;
  test("self-declared unless the agent's website vouches", () => {
    const declared = renderToStaticMarkup(<P.ProfileCard loading={false} profile={ok({ state: "no-domain" })} rawUri="https://x" />);
    expect(declared).toContain("self-declared");
    expect(declared).not.toContain("Website vouches");
    const verified = renderToStaticMarkup(<P.ProfileCard loading={false} profile={ok({ state: "verified", url: "u" })} rawUri="" />);
    expect(verified).toContain("Website vouches for this agent");
    expect(verified).not.toContain("self-declared</span>");
  });
  test("shows description, categories, tags and only safe endpoint links", () => {
    const html = renderToStaticMarkup(<P.ProfileCard loading={false} profile={ok({ state: "unreachable", url: "u", reason: "x" })} rawUri="" />);
    expect(html).toContain("Watches things.");
    expect(html).toContain("Monitoring");
    expect(html).toContain("#defi");
    expect(html).toContain('href="https://agent.example.com/a2a"');
    expect(html).toContain("Website not checked");
    expect(html).toContain("Ignored in the file");
  });
  test("a changed file or a website that names other agents is flagged", () => {
    expect(renderToStaticMarkup(<P.ProfileCard loading={false} profile={ok({ state: "mismatch", url: "u" }, "mismatch")} rawUri="" />)).toContain("File changed since it was registered");
    expect(renderToStaticMarkup(<P.ProfileCard loading={false} profile={ok({ state: "mismatch", url: "u" })} rawUri="" />)).toContain("Website does not list this agent");
  });
  test("none, error and loading states", () => {
    expect(renderToStaticMarkup(<P.ProfileCard loading={false} profile={{ status: "none" }} rawUri="" />)).toContain("has not published a profile file");
    const err = renderToStaticMarkup(<P.ProfileCard loading={false} profile={{ status: "error", reason: "Not a pulserank-agent/v1 file." }} rawUri="http://bad.example/x" />);
    expect(err).toContain("could not be used");
    expect(err).not.toContain("href=");
    expect(renderToStaticMarkup(<P.ProfileCard loading={true} profile={undefined} rawUri="" />)).toContain("Reading the profile file");
  });
});

describe("receipt slip", () => {
  const settled = { row: { streamId: 7n, funder: B, status: 3, selfFunded: false, totalAmount: 1_000_000n, livenessEarned: 999_999n, livenessRefund: 1n, trancheEarnedNow: 0n, trancheRefundedNow: 0n, unresolvedNow: 0n, agentEarnedNow: 999_999n,
    durationSecs: 60n, startTime: 1_800_000_000n, settledAt: 1_800_000_060n, outcome: 0, activeElapsedAtSettle: 60n, fullDuration: true, taskId: 0n, tagged: false, category: 0, proposedBlock: 100n, settledBlock: 120n, taggedBlock: 0n }, bucket: "verified", milestonesOpen: false } as unknown as import("../../src/passport/compute").ClassifiedRow;
  test("prints the stream, amounts, blocks, times and transaction links, with a print button", () => {
    proofData = { proposedTx: HASH, settledTx: "0x" + "d".repeat(64), settledEvent: "StreamCompleted" };
    blockTimes = { "100": 1_799_999_990, "120": 1_800_000_061 };
    const html = renderToStaticMarkup(<ReceiptSlip chain={chain} ctx={receiptContext(chain)} c={settled} readAtBlock={555n} onClose={() => {}} />);
    expect(html).toContain("Stream receipt #7");
    expect(html).toContain("0.999999 USDC");
    expect(html).toContain("block 100");
    expect(html).toContain("block 120");
    expect(html).toContain(HASH);
    expect(html).toContain("2027-01-15 07:59:50 UTC");
    expect(html).toContain("Print or save as PDF");
    expect(html).toContain("receipt-print");
    expect(html).toContain("no-print");
    expect(html).toContain("Read at block 555");
    expect(html).toContain("https://www.pulserank.tech/agent/84532/2");
    expect(html).toContain("not proof that the work was delivered");
  });
  test("without a found transaction nothing is made up", () => {
    proofData = {};
    blockTimes = undefined;
    const html = renderToStaticMarkup(<ReceiptSlip chain={chain} ctx={receiptContext(chain)} c={settled} readAtBlock={1n} onClose={() => {}} />);
    expect(html).toContain("No transaction was found");
  });
  test("the streams list offers a receipt only for settled streams", () => {
    const run = { ...settled, row: { ...settled.row, streamId: 8n, status: 1 }, bucket: "running" } as unknown as import("../../src/passport/compute").ClassifiedRow;
    const work = { rows: [settled, run] } as unknown as import("../../src/passport/compute").VerifiedWork;
    const html = renderToStaticMarkup(<S.StreamsCard chain={chain} work={work} complete={true} ctx={receiptContext(chain)} readAtBlock={1n} />);
    expect(html.match(/Receipt \(print or PDF\)/g)).toHaveLength(1);
  });
});
