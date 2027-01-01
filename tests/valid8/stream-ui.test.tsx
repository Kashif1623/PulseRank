import { describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";

// Same stub as tests/passport/render.test.tsx: the proof hook is not used until a reader opens a row.
mock.module("../../src/passport/useReceiptData", () => ({
  useRowProof: () => ({ isLoading: false, isError: false, data: {} }),
  useBlockTimes: () => ({ isLoading: false, isError: false, data: undefined }),
}));
const { computeVerifiedWork } = await import("../../src/passport/compute");
const S = await import("../../src/passport/PassportSections");
const { NO_STREAM_RECEIPT_TEXT, Valid8StreamLine } = await import("../../src/passport/Valid8Card");
const { MATCH_RULE } = await import("../../src/valid8/match");
import type { SignedReceipt } from "../../src/valid8/load";

const chain = { chainId: 84532, name: "Base Sepolia", isTestnet: true, core: "0x5289b8942fd8981fc85a6e56f09a1972307daf5c", registry: "0x25d07449b5c460b5c9290aa1266f5f7b141f7f43", passportViews: "0x00000000000000000000000000000000000a0001", workTags: "0x00000000000000000000000000000000000a0002" } as never;
const A = "0x00000000000000000000000000000000000000a1";
const B = "0x00000000000000000000000000000000000000b2";
function row(over: Record<string, unknown> = {}) {
  return { streamId: 1n, funder: A, status: 3, selfFunded: false, totalAmount: 10_000_000n, livenessEarned: 10_000_000n, livenessRefund: 0n, trancheEarnedNow: 0n, trancheRefundedNow: 0n, unresolvedNow: 0n, agentEarnedNow: 10_000_000n, durationSecs: 3600n, startTime: 1000n, settledAt: 4600n, outcome: 0, activeElapsedAtSettle: 3600n, fullDuration: true, taskId: 0n, tagged: false, category: 0, proposedBlock: 1n, settledBlock: 2n, taggedBlock: 0n, ...over };
}
const ctx = { chainName: "Base Sepolia", chainId: 84532, core: "0x5289b8942fd8981fc85a6e56f09a1972307daf5c", agentId: "7", agentName: "alpha", owner: A, payout: A, asOfBlock: 100n } as never;
const receipt: SignedReceipt = {
  status: "signed", id: "v8clr_aaaaaaaaaaaaaaaaaaaaaaaa", receiptHash: "0x1", decision: "allow", issuedAt: "2026-12-31T22:50:15.000Z", expiresAt: "2026-12-31T22:50:45.000Z",
  lifetimeSecs: 30, expired: true, keyId: "k", network: "eip155:84532", payer: A, payTo: B, ofac: null, verifyUrl: "https://quicksilveralgo.com/api/x402/clearance/verify?receiptId=v8clr_aaaaaaaaaaaaaaaaaaaaaaaa",
};
const work = () => computeVerifiedWork([row(), row({ streamId: 2n, funder: B })] as never);
const card = (valid8?: { loading: boolean; byStream: ReadonlyMap<string, SignedReceipt> }) =>
  renderToStaticMarkup(<S.StreamsCard chain={chain} work={work()} complete={true} ctx={ctx} readAtBlock={1n} valid8={valid8} />);

describe("a Valid8 receipt beside its stream", () => {
  test("the matched stream shows its receipt, the other shows a small muted 'No Valid8 receipt for this stream'", () => {
    const h = card({ loading: false, byStream: new Map([["1", receipt]]) });
    expect(h.match(/data-valid8-stream="v8clr_/g)).toHaveLength(1);
    expect(h).toContain("Cleared: allow");
    expect(h).toContain("Signature valid");
    expect(h).toContain("Issued 2026-12-31 22:50 UTC");
    expect(h).toContain("Base Sepolia (test network), eip155:84532");
    expect(h.match(/data-valid8-stream-none/g)).toHaveLength(1);
    expect(h).toContain(NO_STREAM_RECEIPT_TEXT);
    expect(NO_STREAM_RECEIPT_TEXT).toBe("No Valid8 receipt for this stream");
    expect(h.indexOf('data-valid8-stream="')).toBeGreaterThan(h.indexOf("Stream #1"));
    expect(h.indexOf('data-valid8-stream="')).toBeLessThan(h.indexOf("Stream #2"));
  });
  test("the one-line matching rule is on the page", () => {
    const h = card({ loading: false, byStream: new Map() });
    expect(h).toContain("data-valid8-match-rule");
    expect(h).toContain(MATCH_RULE.replace(/'/g, "&#x27;"));
    expect(h.match(/data-valid8-stream-none/g)).toHaveLength(2);
  });
  test("while the lookup runs it says it is checking; it never shows an error", () => {
    const h = card({ loading: true, byStream: new Map() });
    expect(h).toContain("Checking Valid8");
    expect(h).not.toMatch(/error|failed|invalid/i);
  });
  test("without the Valid8 data the Streams card is exactly as before", () => {
    const h = card(undefined);
    expect(h).not.toContain("data-valid8");
    expect(h).not.toContain("No Valid8 receipt");
    expect(h).toContain("Stream #1");
  });
  test("a deny receipt keeps its own tag beside the stream", () => {
    const h = renderToStaticMarkup(<Valid8StreamLine receipt={{ ...receipt, decision: "deny" }} loading={false} />);
    expect(h).toContain("Blocked: deny");
    expect(h).not.toContain("Cleared");
  });
});

describe("wiring", () => {
  const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
  test("the page passes the agent's owner and payout wallets and the streams' funders, and the existing block is kept", () => {
    const page = read("src/passport/PassportPage.tsx");
    expect(page).toContain("useValid8StreamMatches(chain, agentWallets");
    expect(page).toContain("[data.snapshot.owner, data.snapshot.payout]");
    expect(page).toContain("valid8={valid8Streams}");
    expect(page).toContain("<Valid8Card chain={chain}");
  });
  test("matching never touches the score code", () => {
    for (const f of ["src/passport/compute.ts", "src/passport/scoreEvidence.ts", "src/scoreDisplay.ts"]) expect(read(f)).not.toMatch(/valid8/i);
  });
});
