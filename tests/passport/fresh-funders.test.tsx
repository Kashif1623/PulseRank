import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import type { PassportRow } from "../../src/passport/compute";
import {
  FRESH_WINDOW_SECS, FUNDER_SIGNAL_NOTE, MAX_FUNDERS_CHECKED, fetchFunderFacts, funderJobs, funderSignalsView, judgeFunder, loadFunderSignals, summarizeFunders,
} from "../../src/passport/freshFunders";
import { ScoreEvidenceStrip } from "../../src/passport/ScoreEvidenceStrip";
import { computeScoreEvidence } from "../../src/passport/scoreEvidence";
import { computeSybilSignals } from "../../src/passport/sybilSignals";

const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
const w = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;
const OWNER = w(0xd1), PAYOUT = w(0xd2), AGENT = [OWNER, PAYOUT];
const NOW = 1_800_000_000, H = 3600, D = 86_400;
const row = (over: Partial<PassportRow> = {}): PassportRow => ({
  streamId: 1n, funder: w(0xf1), status: 3, selfFunded: false, totalAmount: 1_000_000n, livenessEarned: 999_999n, livenessRefund: 1n, trancheEarnedNow: 0n, trancheRefundedNow: 0n,
  unresolvedNow: 0n, agentEarnedNow: 999_999n, durationSecs: 3600n, startTime: BigInt(NOW - 3 * D), settledAt: BigInt(NOW - 3 * D + 3600), outcome: 0, activeElapsedAtSettle: 3600n,
  fullDuration: true, taskId: 0n, tagged: false, category: 0, proposedBlock: 1n, settledBlock: 2n, taggedBlock: 0n, ...over,
});

describe("which wallets are looked at", () => {
  test("only wallets behind counted jobs, each once, with the time its first counted job opened", () => {
    const rows = [
      row({ streamId: 3n, funder: w(0xf2), startTime: BigInt(NOW - D) }),
      row({ streamId: 2n, funder: w(0xf1), startTime: BigInt(NOW - 2 * D) }),
      row({ streamId: 1n, funder: w(0xf1), startTime: BigInt(NOW - 5 * D) }),
      row({ streamId: 4n, funder: w(0xf3), selfFunded: true }),                       // self-funded: not a job
      row({ streamId: 5n, funder: w(0xf4), totalAmount: 100_000n }),                    // too small
      row({ streamId: 6n, funder: w(0xf5), status: 1 }),                                // still running
      row({ streamId: 7n, funder: w(0xf6), fullDuration: false }),                      // settled early
    ];
    const { jobs, total } = funderJobs(rows);
    expect(total).toBe(2);
    expect(jobs).toEqual([{ funder: w(0xf2), fundedAt: NOW - D }, { funder: w(0xf1), fundedAt: NOW - 5 * D }]);
  });
  test("the newest 8 funders at most, and the true total is kept", () => {
    const rows = Array.from({ length: 12 }, (_, i) => row({ streamId: BigInt(i + 1), funder: w(0x100 + i) }));
    const { jobs, total } = funderJobs(rows);
    expect(MAX_FUNDERS_CHECKED).toBe(8);
    expect(jobs).toHaveLength(8);
    expect(total).toBe(12);
  });
  test("no rows, no funders", () => { expect(funderJobs([])).toEqual({ jobs: [], total: 0 }); });
});

describe("one wallet's facts from the explorer", () => {
  const F = w(0xf1);
  const BASE = "https://base-sepolia.blockscout.com/api/v2";
  const iso = (t: number) => new Date(t * 1000).toISOString();
  function explorer(o: { txs?: unknown[] | "fail" | "odd"; tokens?: unknown[] | "fail" | "odd" | "throw" }) {
    const urls: string[] = [];
    const f = (async (u: string) => {
      urls.push(u);
      const pick = u.includes("/token-transfers") ? o.tokens : o.txs;
      if (pick === "throw") throw new Error("offline");
      if (pick === "fail") return { ok: false, status: 500, json: async () => ({}) };
      if (pick === "odd") return { ok: true, status: 200, json: async () => ({ items: "x" }) };
      return { ok: true, status: 200, json: async () => ({ items: pick ?? [] }) };
    }) as never;
    return { f, urls };
  }
  const tx = (t: number, from: string, to: string, value = "0") => ({ timestamp: iso(t), from: { hash: from }, to: { hash: to }, value });

  test("two read-only requests: the oldest transactions, and the tokens received", async () => {
    const e = explorer({ txs: [], tokens: [] });
    await fetchFunderFacts({ chainId: 84532, funder: F, agentWallets: AGENT, fetchImpl: e.f });
    expect(e.urls).toEqual([`${BASE}/addresses/${F}/transactions?sort=block_number&order=asc`, `${BASE}/addresses/${F}/token-transfers?type=ERC-20`]);
  });
  test("the first transaction is the oldest one in the list", async () => {
    const e = explorer({ txs: [tx(NOW - 5 * H, F, w(9)), tx(NOW - 9 * H, F, w(9)), tx(NOW - 2 * H, F, w(9))], tokens: [] });
    expect(await fetchFunderFacts({ chainId: 84532, funder: F, agentWallets: AGENT, fetchImpl: e.f })).toEqual({ status: "ok", firstTxAt: NOW - 9 * H, fundedByAgent: false, partial: false });
  });
  test("a wallet with no transactions has no first transaction", async () => {
    const e = explorer({ txs: [], tokens: [] });
    expect(await fetchFunderFacts({ chainId: 84532, funder: F, agentWallets: AGENT, fetchImpl: e.f })).toMatchObject({ status: "ok", firstTxAt: null });
  });
  test("funded by the agent's own wallet: a coin transfer from the owner or payout wallet, or a token transfer", async () => {
    const native = explorer({ txs: [tx(NOW - H, OWNER, F, "5000000")], tokens: [] });
    expect((await fetchFunderFacts({ chainId: 84532, funder: F, agentWallets: AGENT, fetchImpl: native.f }) as { fundedByAgent: boolean }).fundedByAgent).toBe(true);
    const payout = explorer({ txs: [tx(NOW - H, PAYOUT.toUpperCase().replace("0X", "0x"), F, "1")], tokens: [] });
    expect((await fetchFunderFacts({ chainId: 84532, funder: F, agentWallets: AGENT, fetchImpl: payout.f }) as { fundedByAgent: boolean }).fundedByAgent).toBe(true);
    const token = explorer({ txs: [], tokens: [{ timestamp: iso(NOW - H), from: { hash: OWNER }, to: { hash: F } }] });
    expect((await fetchFunderFacts({ chainId: 84532, funder: F, agentWallets: AGENT, fetchImpl: token.f }) as { fundedByAgent: boolean }).fundedByAgent).toBe(true);
  });
  test("money from someone else, zero-value calls, and sending (not receiving) do not count", async () => {
    const e = explorer({ txs: [tx(NOW - H, w(0x77), F, "100"), tx(NOW - H, OWNER, F, "0"), tx(NOW - H, F, OWNER, "100"), tx(NOW - H, OWNER, w(0x88), "100")], tokens: [{ from: { hash: w(0x77) }, to: { hash: F } }, { from: { hash: F }, to: { hash: OWNER } }] });
    expect((await fetchFunderFacts({ chainId: 84532, funder: F, agentWallets: AGENT, fetchImpl: e.f }) as { fundedByAgent: boolean }).fundedByAgent).toBe(false);
  });
  test("if only the token lookup fails, the answer is marked partial; if the first fails or the chain has no explorer, it is unavailable", async () => {
    expect(await fetchFunderFacts({ chainId: 84532, funder: F, agentWallets: AGENT, fetchImpl: explorer({ txs: [], tokens: "fail" }).f })).toMatchObject({ status: "ok", partial: true });
    expect(await fetchFunderFacts({ chainId: 84532, funder: F, agentWallets: AGENT, fetchImpl: explorer({ txs: [], tokens: "throw" }).f })).toMatchObject({ status: "ok", partial: true });
    expect(await fetchFunderFacts({ chainId: 84532, funder: F, agentWallets: AGENT, fetchImpl: explorer({ txs: [], tokens: "odd" }).f })).toMatchObject({ partial: true });
    expect(await fetchFunderFacts({ chainId: 84532, funder: F, agentWallets: AGENT, fetchImpl: explorer({ txs: "fail" }).f })).toEqual({ status: "unavailable" });
    expect(await fetchFunderFacts({ chainId: 84532, funder: F, agentWallets: AGENT, fetchImpl: explorer({ txs: "odd" }).f })).toEqual({ status: "unavailable" });
    expect(await fetchFunderFacts({ chainId: 84532, funder: F, agentWallets: AGENT, fetchImpl: (async () => { throw new Error("x"); }) as never })).toEqual({ status: "unavailable" });
    expect(await fetchFunderFacts({ chainId: 5042, funder: F, agentWallets: AGENT, fetchImpl: explorer({}).f })).toEqual({ status: "unavailable" });   // Arc Mainnet has no V3 explorer index
  });
});

describe("what counts as fresh", () => {
  const facts = (firstTxAt: number | null, fundedByAgent = false) => ({ status: "ok" as const, firstTxAt, fundedByAgent, partial: false });
  test("a wallet with no history, or a first transaction less than 24 hours before funding, is fresh", () => {
    expect(judgeFunder(facts(null), NOW)).toEqual({ fresh: true, fundedByAgent: false });
    expect(judgeFunder(facts(NOW - 2 * H), NOW)?.fresh).toBe(true);
    expect(judgeFunder(facts(NOW - FRESH_WINDOW_SECS + 1), NOW)?.fresh).toBe(true);
    expect(judgeFunder(facts(NOW + 60), NOW)?.fresh).toBe(true);                          // explorer time a little after: still no earlier history
  });
  test("24 hours or older is not fresh", () => {
    expect(FRESH_WINDOW_SECS).toBe(86_400);
    expect(judgeFunder(facts(NOW - FRESH_WINDOW_SECS), NOW)?.fresh).toBe(false);
    expect(judgeFunder(facts(NOW - 90 * D), NOW)?.fresh).toBe(false);
  });
  test("funded by the agent's own wallet is carried through, independent of age", () => {
    expect(judgeFunder(facts(NOW - 90 * D, true), NOW)).toEqual({ fresh: false, fundedByAgent: true });
  });
  test("a wallet the explorer could not answer for has no verdict (never guessed)", () => {
    expect(judgeFunder({ status: "unavailable" }, NOW)).toBeNull();
  });
});

describe("counts and words", () => {
  const v = (fresh: boolean, fundedByAgent: boolean) => ({ fresh, fundedByAgent });
  test("counts: fresh, funded by the agent, and the wallets that are either (each once)", () => {
    expect(summarizeFunders([v(true, false), v(true, true), v(false, true), v(false, false), null], 5)).toEqual({ totalFunders: 5, asked: 5, checked: 4, fresh: 2, fundedByAgent: 2, flagged: 3 });
  });
  test("plain words, and a 'look closer' is a hint, never a verdict", () => {
    const view = (s: ReturnType<typeof summarizeFunders>) => funderSignalsView(s);
    expect(view(summarizeFunders([v(true, false), v(false, true), v(false, false)], 3))).toEqual({
      headline: "1 looked fresh, 1 funded by the agent's own wallet of 3 checked", detail: "2 wallets worth a closer look.", tone: "watch" });
    expect(view(summarizeFunders([v(false, false)], 1))).toMatchObject({ tone: "ok", detail: "None of the checked funders looks fresh or funded by the agent's own wallets." });
    expect(view(summarizeFunders([v(true, false)], 1)).detail).toBe("1 wallet worth a closer look.");
    expect(view(summarizeFunders([], 0))).toMatchObject({ headline: "No counted funders yet", tone: "none" });
    expect(view(summarizeFunders([null, null], 2))).toMatchObject({ headline: "Funder wallets could not be checked right now", tone: "none" });
    expect(view(summarizeFunders(Array(8).fill(v(false, false)), 12)).headline).toContain("(the newest 8 of 12 funder wallets)");
    for (const s of [summarizeFunders([v(true, true)], 1), summarizeFunders([v(false, false)], 1)]) expect(JSON.stringify(view(s))).not.toMatch(/sybil|fraud|fake|scam|cheat/i);
  });
  test("the note says it cannot catch everything, is informational, and never changes the score", () => {
    expect(FUNDER_SIGNAL_NOTE).toContain("can't catch everything");
    expect(FUNDER_SIGNAL_NOTE).toContain("a second wallet the agent controls");
    expect(FUNDER_SIGNAL_NOTE).toContain("informational only");
    expect(FUNDER_SIGNAL_NOTE).toContain("never changes the score");
    expect(FUNDER_SIGNAL_NOTE).toContain("24 hours");
  });
});

describe("loading it all", () => {
  test("end to end with a fake explorer: a fresh wallet, an old wallet funded by the owner, an old clean wallet", async () => {
    const rows = [row({ streamId: 1n, funder: w(0xa1) }), row({ streamId: 2n, funder: w(0xa2) }), row({ streamId: 3n, funder: w(0xa3) })];
    const byWallet: Record<string, { txs: unknown[]; tokens: unknown[] }> = {
      [w(0xa1)]: { txs: [{ timestamp: new Date((NOW - 3 * D - 3 * H) * 1000).toISOString(), from: { hash: w(0xa1) }, to: { hash: w(9) }, value: "0" }], tokens: [] },
      [w(0xa2)]: { txs: [{ timestamp: new Date((NOW - 100 * D) * 1000).toISOString(), from: { hash: OWNER }, to: { hash: w(0xa2) }, value: "50" }], tokens: [] },
      [w(0xa3)]: { txs: [{ timestamp: new Date((NOW - 100 * D) * 1000).toISOString(), from: { hash: w(0x55) }, to: { hash: w(0xa3) }, value: "50" }], tokens: [] },
    };
    const f = (async (u: string) => {
      const who = Object.keys(byWallet).find((k) => u.includes(k)) as string;
      return { ok: true, status: 200, json: async () => ({ items: u.includes("token-transfers") ? byWallet[who].tokens : byWallet[who].txs }) };
    }) as never;
    const s = await loadFunderSignals({ chainId: 84532, rows, agentWallets: AGENT, fetchImpl: f });
    expect(s).toEqual({ totalFunders: 3, asked: 3, checked: 3, fresh: 1, fundedByAgent: 1, flagged: 2 });
  });
  test("at most 3 wallets are asked at once", async () => {
    const rows = Array.from({ length: 8 }, (_, i) => row({ streamId: BigInt(i + 1), funder: w(0x200 + i) }));
    let inFlight = 0, peak = 0;
    const f = (async () => { inFlight++; peak = Math.max(peak, inFlight); await new Promise((r) => setTimeout(r, 5)); inFlight--; return { ok: true, status: 200, json: async () => ({ items: [] }) }; }) as never;
    await loadFunderSignals({ chainId: 84532, rows, agentWallets: AGENT, fetchImpl: f });
    expect(peak).toBeLessThanOrEqual(6);                 // 3 wallets x their 2 lookups
  });
  test("an explorer that is down gives 'could not be checked', not zeros", async () => {
    const s = await loadFunderSignals({ chainId: 84532, rows: [row()], agentWallets: AGENT, fetchImpl: (async () => { throw new Error("down"); }) as never });
    expect(s).toMatchObject({ totalFunders: 1, checked: 0 });
    expect(funderSignalsView(s).headline).toBe("Funder wallets could not be checked right now");
  });
});

describe("in Trust & reliability", () => {
  const evidence = computeScoreEvidence({ snapshot: { scoreInitialized: true, score: 400n, tier: "Silver", stats: { successfulStreams: 0n, failedStreams: 0n, milestonesPassed: 0n, milestonesFailed: 0n, disputesLost: 0n, disputesWon: 0n }, registeredAt: BigInt(NOW - 30 * D) }, rows: [row()], now: NOW });
  const signals = computeSybilSignals({ rows: [row()] });
  const html = (funders?: Parameters<typeof ScoreEvidenceStrip>[0]["funders"]) => renderToStaticMarkup(<ScoreEvidenceStrip evidence={evidence} signals={signals} funders={funders} />);
  test("the row shows the counts with its explanation", () => {
    const h = html({ state: "ready", signals: { totalFunders: 3, asked: 3, checked: 3, fresh: 1, fundedByAgent: 1, flagged: 2 } });
    expect(h).toContain("Funder wallets");
    expect(h).toContain("1 looked fresh, 1 funded by the agent&#x27;s own wallet of 3 checked");
    expect(h).toContain("2 wallets worth a closer look.");
    expect(h).toContain("can&#x27;t catch everything");
    expect(h.indexOf("Funder wallets")).toBeGreaterThan(h.indexOf("Endpoint uptime"));
    expect(h).toContain("Trust &amp; reliability signals");
  });
  test("while the explorer is asked it says so; without the data nothing is added", () => {
    expect(html({ state: "loading" })).toContain("Checking the funder wallets");
    expect(html(undefined)).not.toContain("Funder wallets");
  });
  test("it never touches the score: no score code imports it, and the passport page only passes it to the display", () => {
    for (const f of ["src/passport/compute.ts", "src/passport/scoreEvidence.ts", "src/scoreDisplay.ts", "src/passport/list.ts", "src/passport/sybilSignals.ts"]) expect(read(f)).not.toMatch(/freshFunders|useFunderSignals/);
    const page = read("src/passport/PassportPage.tsx");
    expect(page).toContain("useFunderSignals(chain?.chainId, data?.rows, agentWallets)");
    expect(page).toContain("funders={funderSignals}");
  });
});
