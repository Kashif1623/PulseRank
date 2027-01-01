import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { Window } from "happy-dom";

// A small real DOM, so the list is mounted the way a browser mounts it (hooks, effects, react-query).
const win = new Window({ url: "https://www.pulserank.tech/" });
Object.assign(globalThis, { window: win, document: win.document, navigator: win.navigator, HTMLElement: win.HTMLElement, Node: win.Node, IS_REACT_ACT_ENVIRONMENT: true });

const META = (cats: string[]) => `data:application/json,${encodeURIComponent(JSON.stringify({ schema: "pulserank-agent/v1", categories: cats, tags: ["demo"], endpoints: { website: "https://www.pulserank.tech" } }))}`;
const REG = "0x00000000000000000000000000000000000000a1";
const nameHex = (s: string) => `0x${Buffer.from(s).toString("hex").padEnd(64, "0")}`;
// ── Fixtures for the Passport PAGE tests below (MOCK data in the exact shapes the contracts return). Ids 1 and 2 belong to the list tests.
const NOW_S = Math.floor(Date.now() / 1000);
const DAY = 86_400;
const NAMES: Record<string, string> = { "3": "pulserank-demo-research", "4": "established-bot", "5": "brand-new-agent", "7": "smoke489996", "8": "looks-real", "9": "diverse-bot" };
const HEALTH_META = `data:application/json,${encodeURIComponent(JSON.stringify({ schema: "pulserank-agent/v1", categories: ["Research"], endpoints: { health: "https://example.com/health" } }))}`;
const PAGE_URIS: Record<string, string> = { "3": HEALTH_META, "8": "ipfs://smoke123" };
const F1 = "0x00000000000000000000000000000000000000f1";
const prow = (over: { funder?: string } = {}) => ({
  streamId: 1n, funder: over.funder ?? F1, status: 3, selfFunded: false, totalAmount: 1_000_000n, livenessEarned: 999_999n, livenessRefund: 1n,
  trancheEarnedNow: 0n, trancheRefundedNow: 0n, unresolvedNow: 0n, agentEarnedNow: 999_999n, durationSecs: 60n, startTime: BigInt(NOW_S - 3 * DAY), settledAt: BigInt(NOW_S - 3 * DAY + 60),
  outcome: 0, activeElapsedAtSettle: 60n, fullDuration: true, taskId: 0n, tagged: false, category: 0, proposedBlock: 1n, settledBlock: 2n, taggedBlock: 0n,
});
const STREAMS: Record<string, ReturnType<typeof prow>[]> = {
  "3": [prow(), prow()], "4": Array.from({ length: 12 }, () => prow()), "5": [], "7": [prow()], "8": [prow()],
  // 8 different funders, one job each
  "9": Array.from({ length: 8 }, (_, i) => prow({ funder: `0x${(0xa00 + i).toString(16).padStart(40, "0")}` })),
};
const zero = 0n;
const snapshot = (id: bigint, uri: string) => {
  const page = id >= 3n;
  const rows = STREAMS[id.toString()] ?? [];
  return {
    chainId: 84532n, asOfBlock: 100n, agentId: id, owner: "0x00000000000000000000000000000000000000b" + id, payout: "0x00000000000000000000000000000000000000b" + id,
    name: nameHex(NAMES[id.toString()] ?? `agent${id}`), active: true, scoreInitialized: id === 2n || page, score: id === 2n || page ? 400n : 0n, tier: "Silver",
    stats: { successfulStreams: zero, failedStreams: zero, milestonesPassed: zero, milestonesFailed: zero, disputesLost: zero, disputesWon: zero },
    registeredAt: BigInt(NOW_S - 5 * DAY), scoreModule: "0x00000000000000000000000000000000000000a1", totalStreams: page ? BigInt(rows.length) : id, profileURI: uri,
  };
};
let uris: Record<string, string> = { "1": "", "2": META(["Monitoring", "Research"]) };
const uriOf = (id: bigint) => uris[id.toString()] ?? PAGE_URIS[id.toString()] ?? "";

const chain = { chainId: 84532, name: "Base Sepolia", isTestnet: true, core: REG, registry: REG, passportViews: REG, workTags: REG };
mock.module("../../src/AiWidget", () => ({ AiWidget: () => null }));
mock.module("../../src/passport/config", () => ({
  PASSPORT_CHAINS: [chain], PASSPORT_PENDING_CHAINS: [], passportChain: (id: number) => (id === 84532 ? chain : undefined),
  readClient: () => ({
    getBlockNumber: async () => 100n,
    readContract: async (a: { functionName: string; args?: bigint[] }) => {
      const id = a.args?.[0] ?? 0n;
      switch (a.functionName) {
        case "agentCount": return 2n;
        case "agentSnapshot": return snapshot(id, uriOf(id));
        case "passportPage": return { rows: STREAMS[id.toString()] ?? [], totalStreams: BigInt((STREAMS[id.toString()] ?? []).length), nextEnd: 0n, asOfBlock: 100n };
        case "streamViews": return REG;
        case "agentOverviewPage": return { liveness: 0, lastHeartbeatAt: 0n, nextDeadline: 0n, runningStreams: 0n, pausedStreams: 0n, awaitingSettlement: 0n, taskStreams: 0n, totalStreams: BigInt((STREAMS[id.toString()] ?? []).length), scanned: 0n, nextEnd: 0n };
        case "getAgent": return { owner: "0x00000000000000000000000000000000000000b" + id, profileURI: uriOf(id), profileHash: "0x" + "0".repeat(64) };
        default: throw new Error(`unexpected read ${a.functionName}`);
      }
    },
  }),
}));
const { createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { act } = await import("react");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { PassportsList } = await import("../../src/passport/PassportsList");
const { PassportPage } = await import("../../src/passport/PassportPage");
const { getViewContext } = await import("../../src/ai/viewContext");

async function mount() {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRoot(host);
  await act(async () => { root.render(createElement(QueryClientProvider, { client: qc }, createElement(PassportsList))); });
  for (let i = 0; i < 40; i++) { await act(async () => { await new Promise((r) => setTimeout(r, 25)); }); }
  return { host, root };
}

const fetched: string[] = [];
let healthUp = true;
const realFetch = globalThis.fetch;
beforeAll(() => {
  globalThis.fetch = (async (url: string) => {
    fetched.push(String(url));
    if (String(url) === "https://example.com/health") { if (!healthUp) throw new TypeError("network down"); return new Response("ok"); }
    return String(url).endsWith("/.well-known/pulserank.json")
      ? new Response(JSON.stringify({ schema: "pulserank-domain/v1", agents: [{ chainId: 84532, agentId: "2" }] }))
      : new Response("nope", { status: 404 });
  }) as unknown as typeof fetch;
});
afterAll(() => { globalThis.fetch = realFetch; });

describe("V3 agents list: filters", () => {
  test("agents that declared categories make the category chips and the toggle appear", async () => {
    const { host, root } = await mount();
    const text = host.textContent ?? "";
    expect(text).toContain("agent2");
    expect(text).toContain("Monitoring");
    expect(host.querySelector('[aria-label="Filter agents"]')).not.toBeNull();
    expect(text).toContain("Monitoring, Research (self-declared)");
    act(() => root.unmount());
  });

  test("the category chips come from the profile alone: no website is asked until the switch is turned on", async () => {
    fetched.length = 0;
    const { host, root } = await mount();
    expect(host.querySelector('[aria-label="Filter agents"]')).not.toBeNull();
    expect(fetched.filter((u) => u.includes("well-known"))).toEqual([]);                 // regression: this used to block the chips
    const toggle = [...host.querySelectorAll("label")].find((l) => l.textContent?.includes("Website vouches only"))!.querySelector("input")!;
    await act(async () => { toggle.click(); });
    for (let i = 0; i < 20; i++) { await act(async () => { await new Promise((r) => setTimeout(r, 25)); }); }
    expect(fetched.filter((u) => u.includes("well-known")).length).toBeGreaterThan(0);   // asked now
    expect(host.textContent).toContain("agent2");                                         // the site names agent 2: it stays listed
    act(() => root.unmount());
  });

  test("with no profile at all there is no filter bar and nothing is invented", async () => {
    const saved = uris;
    uris = { "1": "", "2": "" };
    const { host, root } = await mount();
    expect(host.querySelector('[aria-label="Filter agents"]')).toBeNull();
    act(() => root.unmount());
    uris = saved;
  });

  test("a profile that cannot be used (bad link) shows no categories rather than a wrong one", async () => {
    const saved = uris;
    uris = { "1": "http://insecure.example/a.json", "2": "" };
    const { host, root } = await mount();
    expect(host.querySelector('[aria-label="Filter agents"]')).toBeNull();
    act(() => root.unmount());
    uris = saved;
  });
});

// ───────────────────────────── Passport PAGE: Score Evidence next to the score ─────────────────────────────
async function mountPage(agentId: bigint) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRoot(host);
  await act(async () => { root.render(createElement(QueryClientProvider, { client: qc }, createElement(PassportPage, { chainId: 84532, agentId }))); });
  for (let i = 0; i < 80; i++) {
    await act(async () => { await new Promise((r) => setTimeout(r, 25)); });
    if (/Score evidence|Test agent|Nothing to show|No agent #/.test(host.textContent ?? "")) break;
  }
  for (let i = 0; i < 8; i++) await act(async () => { await new Promise((r) => setTimeout(r, 25)); });   // let side data settle
  return { host, root };
}
const strip = (host: HTMLElement) => host.querySelector('section[aria-label="Score evidence"]');

describe("Passport page: Score Evidence", () => {
  test("a brand-new agent shows an honest strip: no jobs, no disputes, not checked, registered but no streams", async () => {
    const { host, root } = await mountPage(5n);
    const t = strip(host)?.textContent ?? "";
    expect(t).toContain("Score evidence");
    expect(t).toContain("No completed jobs yet");
    expect(t).toContain("No disputes recorded");
    expect(t).toContain("Not checked");
    expect(t).toContain("Registered 5d ago, no streams yet");
    expect(t).toContain("No finished jobs, so the score is only a starting value.");
    expect(host.textContent).toContain("New Agent - No verified work yet");
    expect(host.textContent!.indexOf("New Agent - No verified work yet")).toBeLessThan(host.textContent!.indexOf("Score evidence"));
    act(() => root.unmount());
  });

  test("a 2-job agent reads as an early sample, never like a long record", async () => {
    const { host, root } = await mountPage(3n);
    const t = strip(host)?.textContent ?? "";
    expect(t).toContain("Early sample · 2 jobs");
    expect(t).toContain("Last active 2d ago");
    expect(t).toContain("Few jobs so far: read the score with care.");
    expect(t).not.toContain("Established");
    // the strip sits directly under the score: after the reputation score tile, before the categories and funder list
    const page = host.textContent ?? "";
    expect(page.indexOf("Reputation score")).toBeGreaterThan(-1);
    expect(page.indexOf("Reputation score")).toBeLessThan(page.indexOf("Score evidence"));
    expect(page.indexOf("Score evidence")).toBeLessThan(page.indexOf("Funder wallets"));
    act(() => root.unmount());
  });

  test("an established agent (12 jobs) shows the established badge and no 'few jobs' warning", async () => {
    const { host, root } = await mountPage(4n);
    const t = strip(host)?.textContent ?? "";
    expect(t).toContain("Established · 12 jobs");
    expect(t).not.toContain("Early sample");
    expect(t).not.toContain("Few jobs so far");
    act(() => root.unmount());
  });

  test("the strip is print-safe: it never splits across pages and nothing in it can be clipped", async () => {
    const { host, root } = await mountPage(3n);
    const el = strip(host)!;
    expect(el.className).toContain("print-avoid-break");
    expect(el.innerHTML).not.toContain("truncate");
    expect(el.innerHTML).not.toContain("overflow-hidden");
    expect(el.querySelectorAll("dl")[0].querySelectorAll("dt").length).toBe(4);     // the four evidence items
    expect(el.querySelectorAll("dt").length).toBe(8);                                // plus counterparties, effective record, uptime and funder wallets
    act(() => root.unmount());
  });

  test("response time stays 'Not checked' until the live check is run, then shows the measured milliseconds", async () => {
    const { host, root } = await mountPage(3n);
    expect(strip(host)!.textContent).toContain("Not checked");
    const run = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Run live check"))!;
    expect(run).toBeDefined();
    await act(async () => { run.click(); });
    for (let i = 0; i < 40 && !/\d+ ms/.test(strip(host)!.textContent ?? ""); i++) await act(async () => { await new Promise((r) => setTimeout(r, 25)); });
    expect(strip(host)!.textContent).toMatch(/\d+ ms/);
    expect(strip(host)!.textContent).not.toContain("Not checked");
    act(() => root.unmount());
  });

  test("the assistant is told the same four facts the strip shows", async () => {
    const { root } = await mountPage(3n);
    const ctx = getViewContext() as { scoreEvidence: { sampleSize: string; disputes: { summary: string; tracked: boolean }; responseTime: string; recency: string; completedJobs: number } } | null;
    expect(ctx?.scoreEvidence.sampleSize).toBe("Early sample · 2 jobs");
    expect(ctx?.scoreEvidence.completedJobs).toBe(2);
    expect(ctx?.scoreEvidence.disputes.summary).toBe("No disputes recorded");
    expect(ctx?.scoreEvidence.responseTime).toBe("Not checked");
    expect(ctx?.scoreEvidence.recency).toBe("Last active 2d ago");
    act(() => root.unmount());
  });

  test("a smoke test agent is never shown: no name, no strip, no data, and the assistant gets no context", async () => {
    for (const id of [7n, 8n]) {                                   // 7: named smoke…; 8: a normal name but an ipfs://smoke profile link
      const { host, root } = await mountPage(id);
      const t = host.textContent ?? "";
      expect(t).toContain("Test agent");
      expect(t).toContain("internal test agent");
      expect(t).not.toContain("smoke489996");
      expect(t).not.toContain("looks-real");
      expect(t).not.toContain("Score evidence");
      expect(t).not.toContain("Reputation score");
      expect(strip(host)).toBeNull();
      expect(getViewContext()).toBeNull();
      act(() => root.unmount());
    }
  });
});

// ───────────────────────────── Trust & reliability signals (counterparties, repeat wallets, uptime) ─────────────────────────────
const sigText = (host: HTMLElement) => host.querySelector('[aria-label="Trust and reliability signals"]')?.textContent ?? "";
const flush = async (n = 6) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 25)); }); };
const clickCheck = async (host: HTMLElement) => {
  const run = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Run live check"))!;
  await act(async () => { run.click(); });
  await flush(10);
};

describe("Passport page: trust & reliability signals", () => {
  test("one wallet that funded two jobs: single-client history, repeat jobs discounted, and no uptime is claimed", async () => {
    healthUp = true;
    const { host, root } = await mountPage(3n);
    const t = sigText(host);
    expect(t).toContain("Trust & reliability signals");
    expect(t).toContain("Single-client history (1 wallet)");
    expect(t).toContain("1 distinct funder wallet");
    expect(t).toContain("2 raw · 1.5 weighted");
    expect(t).toContain("Repeat wallets count less each time");
    expect(t).toContain("No uptime checks yet");
    expect(t).not.toMatch(/% uptime/);                                              // an unchecked endpoint never gets a percentage
    expect(t).toContain("never change the onchain score");
    act(() => root.unmount());
  });

  test("eight different funders: diverse, nothing discounted", async () => {
    const { host, root } = await mountPage(9n);
    const t = sigText(host);
    expect(t).toContain("Diverse (8 unique wallets)");
    expect(t).toContain("8 distinct funder wallets");
    expect(t).toContain("8 raw · 8 weighted");
    expect(t).toContain("No repeat wallets, so nothing is discounted.");
    expect(t).toContain("No uptime checks yet");
    act(() => root.unmount());
  });

  test("an agent with no jobs: 'No counterparties yet', and no record breakdown at all", async () => {
    const { host, root } = await mountPage(5n);
    const t = sigText(host);
    expect(t).toContain("No counterparties yet");
    expect(t).not.toContain("raw ·");
    expect(t).not.toContain("weighted");
    expect(t).not.toContain("distinct funder");
    expect(t).toContain("No uptime checks yet");
    act(() => root.unmount());
  });

  test("uptime comes only from the checks run in this visit, and it updates after each one", async () => {
    healthUp = true;
    const { host, root } = await mountPage(3n);
    expect(sigText(host)).toContain("No uptime checks yet");
    await clickCheck(host);
    expect(sigText(host)).toContain("100% uptime (1 of 1 check)");
    expect(sigText(host)).toContain("From the checks you ran in this visit only.");
    const ctx1 = getViewContext() as { trustSignals: { endpointUptime: { checks: number; uptimePct: number } } };
    expect(ctx1.trustSignals.endpointUptime).toMatchObject({ checks: 1, uptimePct: 100 });
    healthUp = false;                                                                  // the endpoint goes down before the second check
    await clickCheck(host);
    expect(sigText(host)).toContain("50% uptime (1 of 2 checks)");
    const ctx2 = getViewContext() as { trustSignals: { endpointUptime: { checks: number; uptimePct: number } } };
    expect(ctx2.trustSignals.endpointUptime).toMatchObject({ checks: 2, uptimePct: 50 });
    healthUp = true;
    act(() => root.unmount());
  });

  test("the assistant is given the same three signals, and 'no checks' is stated as such", async () => {
    healthUp = true;
    const { root } = await mountPage(3n);
    const c = (getViewContext() as { trustSignals: Record<string, Record<string, unknown>> }).trustSignals;
    expect(c.counterpartyDiversity).toMatchObject({ uniqueWallets: 1, summary: "Single-client history (1 wallet)", level: "single" });
    expect(c.repeatWalletWeighting).toMatchObject({ rawJobs: 2, weightedJobs: 1.5 });
    expect(c.endpointUptime).toMatchObject({ checks: 0, uptimePct: null, summary: "No uptime checks yet" });
    expect(String(c.endpointUptime.scope)).toContain("none is known");
    act(() => root.unmount());
  });

  test("the signals are part of the print-safe evidence card", async () => {
    const { host, root } = await mountPage(9n);
    const strip = host.querySelector('section[aria-label="Score evidence"]')!;
    expect(strip.className).toContain("print-avoid-break");
    expect(strip.querySelector('[aria-label="Trust and reliability signals"]')).not.toBeNull();
    expect(strip.innerHTML).not.toContain("truncate");
    expect(strip.innerHTML).not.toContain("overflow-hidden");
    act(() => root.unmount());
  });

  test("smoke test agents get no signals and no assistant context", async () => {
    for (const id of [7n, 8n]) {
      const { host, root } = await mountPage(id);
      expect(host.textContent).not.toContain("Trust & reliability signals");
      expect(host.textContent).not.toContain("distinct funder");
      expect(host.querySelector('[aria-label="Trust and reliability signals"]')).toBeNull();
      expect(getViewContext()).toBeNull();
      act(() => root.unmount());
    }
  });
});
