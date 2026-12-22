import { describe, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

// The hooks module pulls in import.meta.glob (a Vite feature). The sections only need the proof hook, and it is
// not used until a reader opens a row, so a stub keeps this a pure render test.
mock.module("../../src/passport/usePassport", () => ({
  useRowProof: () => ({ isLoading: false, isError: false, data: {} }),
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

  test("the agent's own profile link is labelled self-declared", () => {
    const out = html(<S.HeaderCard chain={chain} data={data([])} nowSec={1_800_000_100} />);
    expect(out).toContain("ipfs://alpha");
    expect(out).toContain("self-declared");
    expect(out).toContain("test network");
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
    const out = html(<S.PreRegCard loading={false} history={{ status: "ok", empty: true, firstTxAt: null, sample: [], sampleIsComplete: true, distinctContractsInSample: 0, lifetimeTxCount: 0, addressUrl: "https://x/addr" }} />);
    expect(out).toContain("No transactions found before registration");
  });
  test("listed activity is labelled explorer-indexed and every item links out", () => {
    const history = {
      status: "ok" as const, empty: false, firstTxAt: 1_700_000_000, sampleIsComplete: false, distinctContractsInSample: 2, lifetimeTxCount: 40,
      addressUrl: "https://x/addr",
      sample: [{ hash: "0xabc", timestamp: 1_700_000_000, method: "swap", toName: null, toIsContract: true, toAddress: "0xdef", isCreation: false, url: "https://x/tx/0xabc" }],
    };
    const out = html(<S.PreRegCard loading={false} history={history} />);
    expect(out).toContain("explorer-indexed");
    expect(out).toContain('href="https://x/tx/0xabc"');
    expect(out).toContain("not an endorsement");
  });
});
