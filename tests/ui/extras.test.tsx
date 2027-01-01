import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Window } from "happy-dom";
import { bytesToHex, stringToBytes, type Hex } from "viem";

import { AevumView, ConcentrationCard } from "../../src/passport/PassportExtras";
import type { AevumRecord } from "../../src/passport/aevum";
import { raterConcentration } from "../../src/passport/concentration";
import { buildPassportContext } from "../../src/passport/assistantContext";
import { computeVerifiedWork, type PassportRow } from "../../src/passport/compute";
import { loadAgentList } from "../../src/passport/list";
import { sanitizeContext, MAX_CONTEXT_BYTES } from "../../api/chat";
import { createElement } from "react";

const WALLET = "0x7BfEAfC7857C3b678F0beC15f9D25c26D4c08BA5";
const html = (n: React.ReactElement) => renderToStaticMarkup(n);

// ── Aevum block ──────────────────────────────────────────────────────────────────────────────────────────────
describe("the Aevum track record block", () => {
  const rec = (over: Partial<Extract<AevumRecord, { status: "record" }>> = {}): AevumRecord => ({ status: "record", counted: 8, correct: 5, wrong: 2, abandoned: 1, minCalls: 5, tooFew: false, hitRatePct: 70, ...over });

  test("is titled exactly 'Aevum track record', shows right / wrong / abandoned, and says it is separate from the PulseRank score", () => {
    const h = html(createElement(AevumView, { record: rec(), wallet: WALLET }));
    expect(h).toContain("Aevum track record");
    expect(h).toMatch(/>5<[^>]*>[^<]*<\/div>|>5</);
    for (const t of ["Right", "Wrong", "Abandoned"]) expect(h).toContain(t);
    expect(h).toContain("separate from the PulseRank score");
    expect(h).toContain("never changes it");
    expect(h).toContain("Hit rate 70% over 8 counted calls");
    expect(h).toContain("Abandoned calls count as wrong.");
  });
  test("a hit rate that Aevum sends as a percentage (66.7) is shown as 66.7%, not turned into a ratio", () => {
    const h = html(createElement(AevumView, { record: rec({ counted: 6, correct: 4, wrong: 2, abandoned: 0, hitRatePct: 66.7 }), wallet: WALLET }));
    expect(h).toContain("Hit rate 66.7% over 6 counted calls");
    expect(h).not.toContain("6670%");
    expect(h).not.toContain("67%");
    expect(html(createElement(AevumView, { record: rec({ hitRatePct: 100 }), wallet: WALLET }))).toContain("Hit rate 100% over");
    expect(html(createElement(AevumView, { record: rec({ hitRatePct: null }), wallet: WALLET }))).toContain("8 counted calls");
  });
  test("with too few graded calls it says 'too few calls to judge' and shows no hit rate", () => {
    const h = html(createElement(AevumView, { record: rec({ counted: 3, correct: 2, wrong: 1, abandoned: 0, tooFew: true, hitRate: null }), wallet: WALLET }));
    expect(h).toContain("too few calls to judge (3 counted of 5 needed)");
    expect(h).not.toContain("graded of");
    expect(h).not.toContain("Hit rate");
    expect(h).toContain("Abandoned calls count as wrong.");
  });
  test("Aevum's house agent (2 right, 1 wrong, 3 counted of 5): the counts and the 'too few' line, nothing else", () => {
    const h = html(createElement(AevumView, { record: { status: "record", counted: 3, correct: 2, wrong: 1, abandoned: 0, minCalls: 5, tooFew: true, hitRatePct: null }, wallet: "0x5d41840C921cC566976D2334fc3a6A3CE70C6aD3" }));
    expect(h).toMatch(/>2<\/div><div[^>]*>Right</);
    expect(h).toMatch(/>1<\/div><div[^>]*>Wrong</);
    expect(h).toMatch(/>0<\/div><div[^>]*>Abandoned</);
    expect(h).toContain("too few calls to judge (3 counted of 5 needed)");
    expect(h).toContain('href="https://app.aevumprotocol.io/check/0x5d41840C921cC566976D2334fc3a6A3CE70C6aD3"');
  });
  test("nothing counted but calls locked: '1 call locked, not graded yet' / 'N calls locked, not graded yet', never 'No Aevum record found'", () => {
    const one = html(createElement(AevumView, { record: { status: "running", running: 1 }, wallet: WALLET }));
    expect(one).toContain("1 call locked, not graded yet");
    expect(one).not.toContain("1 calls");
    expect(one).not.toContain("No Aevum record found");
    expect(one).toContain("Aevum track record");
    expect(one).toContain("https://app.aevumprotocol.io/check/");
    expect(one).not.toContain("Abandoned calls count as wrong");
    const many = html(createElement(AevumView, { record: { status: "running", running: 4 }, wallet: WALLET }));
    expect(many).toContain("4 calls locked, not graded yet");
    expect(many).not.toContain("No Aevum record found");
  });
  test("links to the wallet's Aevum page in a new tab with rel=noopener noreferrer", () => {
    const h = html(createElement(AevumView, { record: rec(), wallet: WALLET.toLowerCase() }));
    expect(h).toContain(`href="https://app.aevumprotocol.io/check/${WALLET}"`);
    expect(h).toContain('target="_blank"');
    expect(h).toContain('rel="noopener noreferrer"');
  });
  test("no record: a quiet 'No Aevum record found'; a failed or pending request: nothing at all", () => {
    expect(html(createElement(AevumView, { record: { status: "none" }, wallet: WALLET }))).toContain("No Aevum record found");
    expect(html(createElement(AevumView, { record: { status: "error" }, wallet: WALLET }))).toBe("");
    expect(html(createElement(AevumView, { record: undefined, wallet: WALLET }))).toBe("");
  });
  test("the block is an island: the passport page feeds the score from nothing Aevum-related", async () => {
    const compute = await Bun.file("src/passport/compute.ts").text();
    const sections = await Bun.file("src/passport/PassportSections.tsx").text();
    for (const src of [compute, sections]) expect(src.toLowerCase()).not.toContain("aevum");
    const page = await Bun.file("src/passport/PassportPage.tsx").text();
    expect(page).toContain("<AevumCard");
    expect(page).not.toMatch(/describeScore\([^)]*aevum/i);
  });
});

// ── concentration ────────────────────────────────────────────────────────────────────────────────────────────
describe("the client concentration card", () => {
  const people = (...counts: number[]) => counts.flatMap((n, i) => Array.from({ length: n }, () => `0x${String(i + 1).padStart(40, "0")}`));
  test("diverse, high and too few each get their pill, the counts and the informational note", () => {
    const d = html(createElement(ConcentrationCard, { c: raterConcentration(people(4, 3, 2, 1)) }));
    expect(d).toContain("Diverse clients");
    expect(d).toContain("4 unique clients / 10 counted streams");
    expect(d).toContain("Top client: 40%");
    expect(d).toContain("does not change the onchain contract score");
    expect(html(createElement(ConcentrationCard, { c: raterConcentration(people(3, 2)) }))).toContain("High concentration");
    expect(html(createElement(ConcentrationCard, { c: raterConcentration(people(2)) }))).toContain("Too few streams");
  });
  test("nothing to say about an empty list", () => {
    expect(html(createElement(ConcentrationCard, { c: raterConcentration([]) }))).toBe("");
  });
});

// ── health check (a real DOM, because the point is that nothing happens until a click) ───────────────────────────
describe("the health check card", () => {
  const win = new Window({ url: "https://www.pulserank.tech/" });
  const fetched: string[] = [];
  let behaviour: "ok" | "fail" = "ok";
  const realFetch = globalThis.fetch;
  beforeAll(() => {
    Object.assign(globalThis, { window: win, document: win.document, HTMLElement: win.HTMLElement, Node: win.Node, IS_REACT_ACT_ENVIRONMENT: true });
    globalThis.fetch = (async (u: string) => {
      // The check is made by our own server function: the page asks /api/site-check and gets a plain JSON answer.
      const target = u.startsWith("/api/site-check?url=") ? decodeURIComponent(u.slice("/api/site-check?url=".length)) : u;
      fetched.push(target);
      if (u.startsWith("/api/site-check")) return new Response(JSON.stringify({ ok: true, reachable: behaviour === "ok", ms: 87, checkedAt: "2027-01-01T12:00:30.000Z", redirects: 0 }), { status: 200 });
      if (behaviour === "fail") throw new TypeError("Failed to fetch");
      return new Response(null);
    }) as unknown as typeof fetch;
  });
  afterAll(() => { globalThis.fetch = realFetch; });

  const profile = (endpoints: Record<string, string>) => ({ status: "ok", data: { endpoints }, warnings: [], integrity: "no-hash", domain: { state: "no-domain" } }) as never;
  async function mount(owner: string, payout: string, p: unknown) {
    const { HealthCard } = await import("../../src/passport/PassportExtras");
    const { createRoot } = await import("react-dom/client");
    const { act } = await import("react");
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => { root.render(createElement(HealthCard, { owner, payout, profile: p as never })); });
    const button = () => [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("live check") || b.textContent === "Checking…") as HTMLButtonElement | undefined;
    const click = async () => { await act(async () => { button()!.dispatchEvent(new win.MouseEvent("click", { bubbles: true })); await new Promise((r) => setTimeout(r, 30)); }); };
    return { host, root, act, button, click };
  }

  test("payout wallet: same as the owner, or a different wallet (neutral, with both addresses short)", async () => {
    const same = await mount(WALLET, WALLET.toLowerCase(), undefined);
    expect(same.host.textContent).toContain("Same as the registered owner");
    same.act(() => same.root.unmount());
    const other = await mount(WALLET, "0x1111111111111111111111111111111111111111", undefined);
    expect(other.host.textContent).toContain("Different wallet");
    expect(other.host.textContent).toContain("0x1111…1111");
    other.act(() => other.root.unmount());
  });
  test("no https endpoint declared: no button, and a plain line saying so", async () => {
    fetched.length = 0;
    const m = await mount(WALLET, WALLET, undefined);
    expect(m.host.textContent).toContain("None declared (https only)");
    expect(m.button()).toBeUndefined();
    m.act(() => m.root.unmount());
    const unsafe = await mount(WALLET, WALLET, profile({ health: "http://agent.example.com/health", a2a: "https://127.0.0.1/x", mcp: "https://localhost/m" }));
    expect(unsafe.button()).toBeUndefined();
    expect(fetched).toHaveLength(0);
    unsafe.act(() => unsafe.root.unmount());
  });
  test("with an endpoint it shows the host and the button, and does NOT call anything on page load", async () => {
    fetched.length = 0;
    const m = await mount(WALLET, WALLET, profile({ health: "https://agent.example.com/health" }));
    expect(m.host.textContent).toContain("agent.example.com (health)");
    expect(m.button()?.textContent).toBe("Run live check");
    await m.act(async () => { await new Promise((r) => setTimeout(r, 60)); });
    expect(fetched).toHaveLength(0);                                              // never auto-pings
    m.act(() => m.root.unmount());
  });
  test("a click makes exactly one request (to our server function) and reports 'Website reachable (<ms> ms)' with the time checked", async () => {
    fetched.length = 0; behaviour = "ok";
    const m = await mount(WALLET, WALLET, profile({ health: "https://agent.example.com/health" }));
    await m.click();
    expect(fetched).toEqual(["https://agent.example.com/health"]);
    expect(m.host.textContent).toMatch(/Website reachable \(\d+ ms\)/);
    expect(m.host.textContent).toContain("Checked 2027-01-01 12:00 UTC");
    m.act(() => m.root.unmount());
  });
  test("a site that does not answer is 'Website not reachable', with the time checked", async () => {
    fetched.length = 0; behaviour = "fail";
    const m = await mount(WALLET, WALLET, profile({ a2a: "https://a2a.example.com/card" }));
    await m.click();
    expect(fetched).toEqual(["https://a2a.example.com/card"]);
    expect(m.host.textContent).toContain("Website not reachable");
    expect(m.host.textContent).toContain("Checked 2027-01-01 12:00 UTC");
    m.act(() => m.root.unmount());
    behaviour = "ok";
  });
});

// ── test agents are never listed ─────────────────────────────────────────────────────────────────────────────────
describe("internal smoke agents are not listed", () => {
  const b32 = (s: string): Hex => bytesToHex(Uint8Array.from([...stringToBytes(s), ...new Array(32 - s.length).fill(0)]));
  const agents: Record<string, { name: string; uri: string }> = {
    "5": { name: "smoke802341", uri: "" },
    "4": { name: "Sentinel", uri: "ipfs://bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi" },
    "3": { name: "smoke576904", uri: "ipfs://smoke" },
    "2": { name: "Researcher", uri: "ipfs://smoke-profile-1" },        // a smoke profile link is enough
    "1": { name: "smoke489996", uri: "" },
  };
  const client = {
    getBlockNumber: async () => 100n,
    readContract: async (a: { functionName: string; args?: bigint[] }) => {
      if (a.functionName === "agentCount") return 5n;
      const x = agents[String(a.args![0])];
      return { owner: WALLET, name: b32(x.name), active: true, scoreInitialized: false, score: 0n, totalStreams: 0n, profileURI: x.uri };
    },
  };
  test("by name and by profile link, in the list and in its total", async () => {
    const chain = { chainId: 84532, registry: "0x0000000000000000000000000000000000000001" as const, passportViews: "0x0000000000000000000000000000000000000002" as const };
    const r = await loadAgentList(client as never, chain, 25);
    expect(r.rows.map((x) => x.agentId)).toEqual([4n]);
    expect(r.total).toBe(1n);                                                    // 5 registered, 4 are internal tests
    expect(JSON.stringify(r.rows, (_k, v) => (typeof v === "bigint" ? v.toString() : v))).not.toContain("smoke");
  });
  test("the passport page does not describe them to the assistant or draw them", async () => {
    const page = await Bun.file("src/passport/PassportPage.tsx").text();
    expect(page).toContain("isTestAgent");
    expect(page).toContain("This is an internal test agent. It is not shown in public views.");
    expect(page).toMatch(/if \(!chain \|\| !data \|\| !work \|\| testAgent\) \{ setViewContext\(null\); return; \}/);
  });
});

// ── what the assistant is told ───────────────────────────────────────────────────────────────────────────────────
type Ctx = { view: string; chain: unknown; agent: { score: unknown; name: string }; work: { countedJobs: number; uniqueClients: number }; clientConcentration: unknown; aevum: unknown; health: unknown };
describe("the assistant's page context", () => {
  const row = (o: Partial<PassportRow>): PassportRow => ({
    streamId: 1n, funder: "0x00000000000000000000000000000000000000f1", status: 3, selfFunded: false, totalAmount: 2_000_000n, livenessEarned: 2_000_000n, livenessRefund: 0n,
    trancheEarnedNow: 0n, trancheRefundedNow: 0n, unresolvedNow: 0n, agentEarnedNow: 2_000_000n, durationSecs: 3600n, startTime: 1n, settledAt: 3601n, outcome: 0,
    activeElapsedAtSettle: 3600n, fullDuration: true, taskId: 0n, tagged: false, category: 0, proposedBlock: 1n, settledBlock: 2n, taggedBlock: 0n, ...o,
  } as PassportRow);
  const work = computeVerifiedWork([row({}), row({ streamId: 2n, funder: "0x00000000000000000000000000000000000000f2" }), row({ streamId: 3n, funder: "0x00000000000000000000000000000000000000f2" })]);
  const input = () => ({
    chain: { chainId: 84532, name: "Base Sepolia", isTestnet: true }, agentId: 7n, name: "Sentinel\u0000\u0007 <script>", owner: WALLET, payout: WALLET, active: true, registeredAt: 1_798_000_000,
    score: { kind: "baseline", score: 400n } as const, work,
    concentration: raterConcentration(work.rows.filter((r) => r.bucket === "verified").map((r) => r.row.funder)),
    aevum: { status: "record", counted: 3, correct: 2, wrong: 1, abandoned: 0, minCalls: 5, tooFew: true, hitRatePct: null } as AevumRecord,
    payoutMatchesOwner: true, endpointHost: "agent.example.com", blockNumber: 123n,
  });

  test("states the facts the page shows, with the score called a starting value and Aevum kept apart", () => {
    const c = buildPassportContext(input()) as unknown as Ctx;
    expect(c.view).toBe("agent_passport");
    expect(c.chain).toEqual({ id: 84532, name: "Base Sepolia", testnet: true });
    expect(c.agent.score).toEqual({ state: "starting value, not earned", value: "400" });
    expect(c.work.countedJobs).toBe(3);
    expect(c.work.uniqueClients).toBe(2);
    expect(c.clientConcentration).toMatchObject({ uniqueClients: 2, countedStreams: 3, level: "high" });
    expect(c.aevum).toEqual({ state: "record", right: 2, wrong: 1, abandoned: 0, tooFewCallsToJudge: true, note: "abandoned calls count as wrong" });
    expect(c.health).toEqual({ payoutMatchesOwner: true, publicEndpointHost: "agent.example.com" });
    expect(c.agent.name).not.toMatch(/[\u0000-\u001f]/);
  });
  test("an unavailable or missing Aevum answer is passed as unavailable, never as numbers", () => {
    expect((buildPassportContext({ ...input(), aevum: undefined }) as unknown as Ctx).aevum).toEqual({ state: "unavailable" });
    expect((buildPassportContext({ ...input(), aevum: { status: "error" } }) as unknown as Ctx).aevum).toEqual({ state: "unavailable" });
    expect((buildPassportContext({ ...input(), aevum: { status: "none" } }) as unknown as Ctx).aevum).toEqual({ state: "no record" });
    expect((buildPassportContext({ ...input(), aevum: { status: "running", running: 2 } }) as unknown as Ctx).aevum).toEqual({ state: "calls locked, not graded yet", lockedCalls: 2 });
  });
  test("it fits the server's limits and survives its sanitiser unchanged (nothing is silently dropped)", () => {
    const c = buildPassportContext(input());
    expect(JSON.stringify(c).length).toBeLessThan(MAX_CONTEXT_BYTES);
    expect(sanitizeContext(c)).toEqual(JSON.parse(JSON.stringify(c)));
  });
});
