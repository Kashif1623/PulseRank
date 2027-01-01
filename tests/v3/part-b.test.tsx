// Part B: version tags on stream cards, V3 events in the Live Event Feed with a filter, and one ranking per version.
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { Window } from "happy-dom";
import { renderToStaticMarkup } from "react-dom/server";
import { encodeAbiParameters, encodeEventTopics, type AbiEvent, type Hex } from "viem";
import { installWagmiMock, wagmiState } from "../helpers/wagmi-mock";
import { StreamVersionTag } from "../../src/StreamVersionTag";
import { decodeV3Log, decodeV3Logs, FEED_FILTERS, filterForVersion, mergeFeeds, V3_FEED_ABI } from "../../src/v3/feedEvents";
import { clearV3FeedCache, loadV3Feed, V3_FEED_ERROR_TTL_MS, V3_FEED_PAGES, V3_FEED_TTL_MS } from "../../src/v3/feedLoad";
import { compareRank, loadAgentList, successRatePct, type AgentListRow } from "../../src/passport/list";
import { resetSelection, setSelection } from "../../src/v3/selection";
import { V3_WRITE_CHAINS, v3Deployment } from "../../src/v3/deployments";
import type { ExplorerLog } from "../../src/passport/explorerLogs";
import type { V3Stream } from "../../src/v3/write";

installWagmiMock();
mock.module("connectkit", () => ({ ConnectKitButton: () => <button>Connect wallet</button> }));
const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { ActivityFeed, FeedControls } = await import("../../src/ActivityFeed");
const { V3AgentStreamCard } = await import("../../src/v3/V3AgentStreamCard");

const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
const BASE = 84532, ARC = 5042002;
const ME = "0x1111111111111111111111111111111111111111";
const FUNDER = "0x2222222222222222222222222222222222222222";
const TX = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex;

// ── log builders: real topics and data, encoded with the same ABI the app decodes with ────────────────────────────────
function mkLog(eventName: string, args: Record<string, unknown>, meta: { block: number; index?: number; ts: number; tx?: number }): ExplorerLog {
  const item = V3_FEED_ABI.find((i) => i.type === "event" && i.name === eventName) as AbiEvent;
  const topics = encodeEventTopics({ abi: [item], eventName, args } as never) as Hex[];
  const plain = item.inputs.filter((i) => !i.indexed);
  const data = plain.length ? encodeAbiParameters(plain, plain.map((i) => args[i.name as string]) as never) : "0x";
  return { blockNumber: BigInt(meta.block), timestamp: meta.ts, index: meta.index ?? 0, txHash: TX(meta.tx ?? meta.block), topics, data };
}
const USDC1 = 1_000_000n;
const T0 = 1_798_700_000;
const LOGS = {
  proposed: mkLog("StreamProposed", { streamId: 7n, funder: FUNDER, agentId: 4n, totalAmount: 2n * USDC1, durationSecs: 720n, mode: 1, livenessBps: 10000, agentBond: 0n }, { block: 100, ts: T0 }),
  accepted: mkLog("StreamActivated", { streamId: 7n, bondPayer: ME, payout: ME, startTime: BigInt(T0 + 5), heartbeatInterval: 300n, gracePeriod: 600n, selfFunded: false }, { block: 101, ts: T0 + 5 }),
  heartbeat: mkLog("HeartbeatSent", { streamId: 7n, timestamp: BigInt(T0 + 305), earnedAmount: 500_000n, statusHash: TX(0) }, { block: 102, ts: T0 + 305 }),
  settled: mkLog("StreamCompleted", { streamId: 7n, earned: 1_999_990n, refund: 10n, fullDuration: true }, { block: 103, ts: T0 + 725 }),
  claimed: mkLog("PayoutClaimed", { recipient: ME, amount: 1_999_990n }, { block: 104, ts: T0 + 800 }),
  cancelled: mkLog("StreamCancelled", { streamId: 8n }, { block: 105, ts: T0 + 900 }),
  reclaimed: mkLog("StreamReclaimed", { streamId: 9n, caller: ME, earned: 100n, refund: 900n }, { block: 106, ts: T0 + 950 }),
  timedOut: mkLog("StreamTimedOut", { streamId: 10n, keeper: ME, earned: 0n, penalty: 0n, bondSlashed: 0n, bounty: 0n, refund: USDC1 }, { block: 107, ts: T0 + 990 }),
};
const CTX = { chainId: ARC, network: "Arc Testnet", usdcDecimals: 6 };

describe("the version tag", () => {
  test("V2.3 is green and has no network; V3 is violet and names its test network", () => {
    const v2 = renderToStaticMarkup(<StreamVersionTag version="V2.3" network="Arc Testnet" />);
    expect(v2).toContain('data-stream-version="V2.3"');
    expect(v2).toContain(">V2.3<");
    expect(v2).not.toContain("Arc Testnet");                     // V2.3 never shows a test network
    const v3 = renderToStaticMarkup(<StreamVersionTag version="V3" network="Base Sepolia" />);
    expect(v3).toContain('data-stream-version="V3"');
    expect(v3).toContain('data-stream-network="Base Sepolia"');
    expect(v3).toContain(">Base Sepolia<");
    expect(v3).toContain("#6d28d9");                              // the same violet as the score tag
    expect(renderToStaticMarkup(<StreamVersionTag version="V2.3" />)).toContain("#15803d");
  });
});

describe("every stream card is tagged", () => {
  test("V2.3 stream cards", () => expect(read("src/StreamCard.tsx")).toContain('<StreamVersionTag version="V2.3" />'));
  test("V3 funder rows and passport rows name their network", () => {
    expect(read("src/v3/V3StreamList.tsx")).toContain('<StreamVersionTag version="V3" network={d.name}');
    expect(read("src/passport/PassportSections.tsx")).toContain('<StreamVersionTag version="V3" network={chain.name} />');
  });
  test("a V3 agent stream card shows V3 and the network it lives on", () => {
    const s = { id: 7n, agentId: 4n, funder: FUNDER, status: 1, totalAmount: 2n * USDC1, durationSecs: 720n, mode: 1, startTime: BigInt(T0), lastHeartbeat: BigInt(T0), pausedDuration: 0n, pausedAt: 0n, earnedAmount: 0n, heartbeatInterval: 300n, gracePeriod: 600n, livenessTotal: 0n, payout: ME } as unknown as V3Stream;
    for (const net of ["Arc Testnet", "Base Sepolia"]) {
      const out = renderToStaticMarkup(<V3AgentStreamCard s={s} network={net} usdcDecimals={6} isAgentParty={false} nowSec={T0 + 10} pending={null} onTx={() => undefined} />);
      expect(out).toContain('data-stream-version="V3"');
      expect(out).toContain(`data-stream-network="${net}"`);
    }
  });
});

describe("V3 events as feed rows", () => {
  test("the V3 event signatures are exactly the ones in the stream contract", () => {
    const src = read("contracts/v3/PulseStreamV3.sol").replace(/\s+/g, " ");
    for (const item of V3_FEED_ABI) {
      if (item.type !== "event") continue;
      const params = item.inputs.map((i) => `${i.type}${i.indexed ? " indexed" : ""} ${i.name}`).join(", ");
      expect(src).toContain(`event ${item.name}(${params});`);
    }
  });
  test("proposed, accepted, heartbeat, settled, claimed and refunded each become a row with the version and network", () => {
    const rows = Object.fromEntries(Object.entries(LOGS).map(([k, l]) => [k, decodeV3Log(l, CTX)!]));
    expect(rows.proposed).toMatchObject({ stage: "proposed", label: "Stream #7 proposed", version: "V3", network: "Arc Testnet", ts: T0 * 1000 });
    expect(rows.proposed.detail).toBe("2 USDC for agent #4 from 0x2222…2222");
    expect(rows.accepted).toMatchObject({ stage: "accepted", label: "Stream #7 accepted", detail: "Agent accepted the stream" });
    expect(rows.heartbeat).toMatchObject({ stage: "heartbeat", kind: "heartbeat", label: "Heartbeat OK — Stream #7", detail: "0.5 USDC earned so far" });
    expect(rows.settled).toMatchObject({ stage: "settled", label: "Stream #7 settled" });
    expect(rows.settled.detail).toBe("1.99999 USDC to the agent, 0.00001 USDC refunded to the funder");
    expect(rows.claimed).toMatchObject({ stage: "claimed", label: "Payout claimed" });
    expect(rows.claimed.detail).toBe("1.99999 USDC withdrawn by 0x1111…1111");
    expect(rows.cancelled).toMatchObject({ stage: "refunded", label: "Stream #8 cancelled" });
    expect(rows.reclaimed).toMatchObject({ stage: "reclaimed", positive: false });
    expect(rows.timedOut).toMatchObject({ stage: "timed-out", positive: false, label: "Stream #10 timed out" });
    for (const r of Object.values(rows)) expect(r.version).toBe("V3");
  });
  test("a self-funded stream says so, and an early settle says it ended early", () => {
    const self = mkLog("StreamActivated", { streamId: 1n, bondPayer: ME, payout: ME, startTime: 1n, heartbeatInterval: 300n, gracePeriod: 600n, selfFunded: true }, { block: 1, ts: T0 });
    expect(decodeV3Log(self, CTX)!.detail).toBe("Self-funded stream started");
    const early = mkLog("StreamCompleted", { streamId: 2n, earned: USDC1, refund: 0n, fullDuration: false }, { block: 2, ts: T0 });
    expect(decodeV3Log(early, CTX)!.detail).toBe("1 USDC to the agent (ended early)");
  });
  test("logs that are not feed events, or that do not decode, are skipped, never guessed", () => {
    const other: ExplorerLog = { blockNumber: 1n, timestamp: T0, index: 0, txHash: TX(1), topics: [TX(99)], data: "0x" };
    const broken: ExplorerLog = { ...LOGS.proposed, data: "0x1234" };
    expect(decodeV3Log(other, CTX)).toBeNull();
    expect(decodeV3Log(broken, CTX)).toBeNull();
    expect(decodeV3Logs([other, broken, LOGS.heartbeat], CTX).map((e) => e.stage)).toEqual(["heartbeat"]);
  });
  test("rows come newest first, each once, and the list is capped", () => {
    const rows = decodeV3Logs([LOGS.proposed, LOGS.settled, LOGS.accepted, LOGS.settled], CTX);
    expect(rows.map((r) => r.stage)).toEqual(["settled", "accepted", "proposed"]);
    const many = Array.from({ length: 100 }, (_, i) => mkLog("HeartbeatSent", { streamId: 1n, timestamp: 1n, earnedAmount: 1n, statusHash: TX(0) }, { block: 10 + i, ts: T0 + i }));
    expect(decodeV3Logs(many, CTX)).toHaveLength(60);
    expect(decodeV3Logs(many, CTX, 5)).toHaveLength(5);
  });
  test("V2.3 and V3 rows are merged by time, not by block number", () => {
    const merged = mergeFeeds([{ ts: 3000, id: "a" }, { ts: 1000, id: "b" }], [{ ts: 2000, id: "c" }, { ts: 4000, id: "d" }]);
    expect(merged.map((e) => e.id)).toEqual(["d", "a", "c", "b"]);
  });
  test("the filter is All, V2.3 Mainnet and V3 Testnet, and follows the shared version", () => {
    expect(FEED_FILTERS.map((f) => f.label)).toEqual(["All", "V2.3 Mainnet", "V3 Testnet"]);
    expect(filterForVersion("v2")).toBe("v2");
    expect(filterForVersion("v3")).toBe("v3");
  });
});

describe("reading V3 events from the explorer", () => {
  const d = v3Deployment(ARC)!;
  beforeEach(() => clearV3FeedCache());
  const page = (logs: ExplorerLog[], unavailable?: string) => async () => ({ logs, complete: !unavailable, unavailable });

  test("one read per network: the stream contract's address, a few pages at most", async () => {
    const calls: { chainId: number; address: string; maxPages?: number }[] = [];
    const r = await loadV3Feed(ARC, { read: (async (o: { chainId: number; address: string; maxPages?: number }) => { calls.push(o); return { logs: [LOGS.heartbeat, LOGS.proposed], complete: true }; }) as never });
    expect(calls).toEqual([expect.objectContaining({ chainId: ARC, address: d.stream, maxPages: V3_FEED_PAGES })]);
    expect(V3_FEED_PAGES).toBeLessThanOrEqual(3);
    expect(r.unavailable).toBe(false);
    expect(r.events.map((e) => e.stage)).toEqual(["heartbeat", "proposed"]);
    expect(r.events.every((e) => e.network === "Arc Testnet")).toBe(true);
  });
  test("a failed read keeps what was read and says so; a thrown error gives an empty, flagged result", async () => {
    const part = await loadV3Feed(ARC, { read: page([LOGS.heartbeat], "The explorer answered 429.") as never });
    expect(part.unavailable).toBe(true);
    expect(part.events).toHaveLength(1);
    clearV3FeedCache();
    const thrown = await loadV3Feed(ARC, { read: (async () => { throw new Error("offline"); }) as never });
    expect(thrown).toEqual({ events: [], unavailable: true });
  });
  test("answers are reused for a minute (a failure only for a shorter time), and an unknown network is flagged, not read", async () => {
    let n = 0, t = 1_000_000;
    const read = (async () => { n++; return { logs: [LOGS.heartbeat], complete: true }; }) as never;
    await loadV3Feed(ARC, { read, now: () => t });
    await loadV3Feed(ARC, { read, now: () => t + V3_FEED_TTL_MS - 1 });
    expect(n).toBe(1);
    await loadV3Feed(ARC, { read, now: () => t + V3_FEED_TTL_MS + 1 });
    expect(n).toBe(2);
    expect(V3_FEED_ERROR_TTL_MS).toBeLessThan(V3_FEED_TTL_MS);
    expect(await loadV3Feed(1, { read })).toEqual({ events: [], unavailable: true });
    expect(n).toBe(2);
  });
  test("end to end through the explorer helper: Blockscout-shaped items become feed rows", async () => {
    const item = (l: ExplorerLog) => ({ block_number: Number(l.blockNumber), block_timestamp: new Date(l.timestamp * 1000).toISOString(), index: l.index, transaction_hash: l.txHash, topics: [...l.topics, null, null, null].slice(0, 4), data: l.data });
    const fetchImpl = (async (url: string) => {
      expect(String(url)).toContain(`/addresses/${d.stream}/logs`);
      return new Response(JSON.stringify({ items: [item(LOGS.accepted), item(LOGS.proposed)], next_page_params: null }));
    }) as unknown as typeof fetch;
    const r = await loadV3Feed(ARC, { fetchImpl });
    expect(r.unavailable).toBe(false);
    expect(r.events.map((e) => e.label)).toEqual(["Stream #7 accepted", "Stream #7 proposed"]);
    clearV3FeedCache();
    const down = await loadV3Feed(ARC, { fetchImpl: (async () => new Response("no", { status: 503 })) as unknown as typeof fetch });
    expect(down).toEqual({ events: [], unavailable: true });
  });
});

describe("the Live Event Feed (real DOM)", () => {
  const win = new Window({ url: "https://www.pulserank.tech/" });
  Object.assign(globalThis, { window: win, document: win.document, navigator: win.navigator, HTMLElement: win.HTMLElement, Node: win.Node, IS_REACT_ACT_ENVIRONMENT: true });
  // Other test files also install a DOM; some make localStorage read-only. Use ours when it can be replaced, else theirs.
  try { Object.defineProperty(globalThis, "localStorage", { value: win.localStorage, configurable: true, writable: true }); } catch { /* keep the existing one */ }
  type Root = ReturnType<typeof createRoot>;
  let host: HTMLElement, root: Root;
  let explorer: "ok" | "down" = "ok";
  const realFetch = globalThis.fetch;
  const item = (l: ExplorerLog) => ({ block_number: Number(l.blockNumber), block_timestamp: new Date(l.timestamp * 1000).toISOString(), index: l.index, transaction_hash: l.txHash, topics: [...l.topics, null, null, null].slice(0, 4), data: l.data });
  const v2Calls: unknown[] = [];

  beforeEach(() => {
    resetSelection(); clearV3FeedCache(); explorer = "ok"; v2Calls.length = 0;
    wagmiState.account = { isConnected: false };
    wagmiState.read = (a) => { if (a.functionName === "nextStreamId") v2Calls.push((a as { query?: unknown }).query); return undefined; };
    globalThis.fetch = (async (url: string) => {
      if (String(url).includes("explorer")) return explorer === "down" ? new Response("busy", { status: 429 }) : new Response(JSON.stringify({ items: [item(LOGS.heartbeat), item(LOGS.accepted), item(LOGS.proposed)], next_page_params: null }));
      return new Response("{}", { status: 404 });
    }) as unknown as typeof fetch;
    try { globalThis.localStorage?.clear(); } catch { /* none */ }
  });
  afterEach(() => { globalThis.fetch = realFetch; });

  const text = () => host.textContent ?? "";
  const press = (label: string) => [...host.querySelectorAll("button")].find((b) => (b.textContent ?? "").trim() === label) as HTMLElement | undefined;
  const pressed = (label: string) => press(label)?.getAttribute("aria-pressed") === "true";
  const click = async (el: Element | undefined) => { if (!el) throw new Error("button not found"); await act(async () => { el.dispatchEvent(new win.MouseEvent("click", { bubbles: true })); }); };
  const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 40)); });
  async function mount() {
    host = win.document.createElement("div") as unknown as HTMLElement; win.document.body.appendChild(host as never);
    root = createRoot(host);
    const ref = { current: null as { push: (e: unknown) => void } | null };
    await act(async () => { root.render(createElement(ActivityFeed, { ref: ref as never })); });
    await settle();
    return ref;
  }
  async function unmount() { await act(async () => { root.unmount(); }); host.remove(); }
  const V2EVENT = { id: "v2-1", kind: "heartbeat", label: "Heartbeat OK — Stream #3", detail: "Agent 0xabcd…", ts: (T0 + 400) * 1000, positive: true, blockNumber: 999n, logIndex: 0 };

  test("picking V3 shows V3 rows with the V3 tag and the network, and no V2.3 request is made", async () => {
    setSelection({ version: "v3", chainId: ARC });
    await mount();
    expect(pressed("V3 Testnet")).toBe(true);
    expect(text()).toContain("Stream #7 proposed");
    expect(text()).toContain("Heartbeat OK — Stream #7");
    const tags = [...host.querySelectorAll("[data-stream-version]")];
    expect(tags.length).toBeGreaterThanOrEqual(3);
    expect(tags.every((t) => t.getAttribute("data-stream-version") === "V3" && t.getAttribute("data-stream-network") === "Arc Testnet")).toBe(true);
    expect(text()).toContain("Arc Testnet");
    expect(v2Calls.every((q) => (q as { enabled?: boolean }).enabled === false)).toBe(true);   // the Arc Mainnet reads stay off
    await unmount();
  });

  test("the filter: V2.3 Mainnet, V3 Testnet and All, each row tagged with its own version", async () => {
    setSelection({ version: "v2", chainId: ARC });
    const ref = await mount();
    await act(async () => { ref.current!.push(V2EVENT); });
    expect(pressed("V2.3 Mainnet")).toBe(true);                       // follows the shared version
    expect(text()).toContain("Stream #3");
    expect(text()).not.toContain("Stream #7");
    expect(host.querySelectorAll('[data-stream-version="V3"]').length).toBe(0);
    expect(host.querySelector('[aria-label="V3 test network"]')).toBeNull();

    await click(press("All"));
    await settle();
    expect(pressed("All")).toBe(true);
    expect(text()).toContain("Stream #3");
    expect(text()).toContain("Stream #7 proposed");
    const versions = [...host.querySelectorAll("[data-stream-version]")].map((t) => t.getAttribute("data-stream-version"));
    expect(versions).toContain("V2.3");
    expect(versions).toContain("V3");
    // time order across both versions: V2.3 heartbeat at T0+400 sits between the V3 heartbeat (T0+305) and nothing newer
    expect(text().indexOf("Stream #3")).toBeLessThan(text().indexOf("Heartbeat OK — Stream #7"));

    await click(press("V3 Testnet"));
    expect(text()).not.toContain("Stream #3");
    expect(text()).toContain("Stream #7 proposed");
    await click(press("V2.3 Mainnet"));
    expect(text()).toContain("Stream #3");
    expect(text()).not.toContain("Stream #7 proposed");
    await unmount();
  });

  test("the V3 network chips change the shared choice, and the feed reads that network", async () => {
    setSelection({ version: "v3", chainId: ARC });
    await mount();
    expect(pressed("Arc Testnet")).toBe(true);
    await click(press("Base Sepolia"));
    await settle();
    expect(pressed("Base Sepolia")).toBe(true);
    expect(text()).toContain("Base Sepolia");
    expect(text()).not.toContain('Arc Testnet</span>');
    await unmount();
  });

  test("a failed V3 read shows one small line and the rest of the feed (never a broken feed)", async () => {
    explorer = "down";
    setSelection({ version: "v2", chainId: ARC });
    const ref = await mount();
    await act(async () => { ref.current!.push(V2EVENT); });
    await click(press("All"));
    await settle();
    expect(text()).toContain("V3 events unavailable right now");
    expect(text()).toContain("Stream #3");                            // the V2.3 rows are still there
    expect(host.querySelectorAll("[data-v3-unavailable]").length).toBe(1);
    await click(press("V3 Testnet"));
    await settle();
    expect(text()).toContain("V3 events unavailable right now");
    expect(text()).toContain("No V3 events yet");
    expect(text()).not.toMatch(/error|TypeError|undefined/i);
    await unmount();
  });

  test("the controls on their own", () => {
    const out = renderToStaticMarkup(<FeedControls filter="all" onFilter={() => undefined} chainId={BASE} onChain={() => undefined} />);
    for (const l of ["All", "V2.3 Mainnet", "V3 Testnet", "Base Sepolia", "Arc Testnet"]) expect(out).toContain(l);
    expect(renderToStaticMarkup(<FeedControls filter="v2" onFilter={() => undefined} chainId={BASE} onChain={() => undefined} />)).not.toContain("Base Sepolia");
  });
});

describe("labels stay truthful", () => {
  test("the V2.3 label no longer claims the feed is V2.3 only, now that the feed has a version filter", () => {
    const app = read("src/App.tsx");
    expect(app).toContain("These stats and the activity chart are V2.3 only. The event feed has a version filter.");
    expect(app).not.toContain("and the feed below are V2.3 only");
  });
});

describe("mobile layout", () => {
  test("the feed cards can shrink inside the page grid, so long V3 rows never make the page wider than a phone", () => {
    const app = read("src/App.tsx");
    const cards = app.split(">Live Event Feed <span").slice(0, -1).map((chunk) => chunk.slice(-330));
    expect(cards).toHaveLength(2);                                   // the V2.3 home and the V3 home
    for (const c of cards) expect(c).toContain("min-w-0");
    expect(read("src/ActivityFeed.tsx").match(/<div className="min-w-0">/g)?.length).toBe(2);
    expect(read("src/ActivityFeed.tsx")).toContain('<span className="min-w-0 break-words">{ev.detail}</span>');   // the detail wraps under the tags, it is not cut to "0.999…"
  });
});

describe("one ranking per version", () => {
  const row = (id: number, init: boolean, score: number, extra: Partial<AgentListRow> = {}): AgentListRow => ({ chainId: ARC, agentId: BigInt(id), name: "0x61", owner: ME, active: true, scoreInitialized: init, score, tier: "Silver", success: 0, failed: 0, totalStreams: 1n, profileURI: "", ...extra });
  test("ranked by score, highest first; unscored agents last, newest first; ties go to the newer agent", () => {
    const rows = [row(1, true, 400), row(2, false, 0), row(3, true, 650), row(4, true, 400), row(5, false, 0)];
    expect([...rows].sort(compareRank).map((r) => Number(r.agentId))).toEqual([3, 4, 1, 5, 2]);
  });
  test("Rate is completed over completed plus failed, like V2.3, and a dash when there is no outcome", () => {
    expect(successRatePct({ success: 3, failed: 1 })).toBe(75);
    expect(successRatePct({ success: 0, failed: 2 })).toBe(0);
    expect(successRatePct({ success: 0, failed: 0 })).toBeNull();
  });
  test("the list carries the tier and the counts from the score module, and is sorted by them", async () => {
    const chain = { chainId: ARC, registry: `0x${"11".repeat(20)}` as const, passportViews: `0x${"22".repeat(20)}` as const };
    const snap = (id: number, score: number, init: boolean, tier: string, ok: bigint, bad: bigint) => ({ owner: ME, name: `0x${"61".repeat(8)}${"00".repeat(24)}`, active: true, scoreInitialized: init, score: BigInt(score), tier, stats: { successfulStreams: ok, failedStreams: bad }, totalStreams: 3n, profileURI: "" });
    const byId: Record<string, unknown> = { "1": snap(1, 400, true, "Silver", 0n, 0n), "2": snap(2, 650, true, "Gold", 3n, 1n), "3": snap(3, 0, false, "", 0n, 0n) };
    const client = { getBlockNumber: async () => 9n, readContract: async (a: { functionName: string; args?: readonly unknown[] }) => (a.functionName === "agentCount" ? 3n : byId[String(a.args![0])]) };
    const { rows } = await loadAgentList(client as never, chain);
    expect(rows.map((r) => [Number(r.agentId), r.tier, r.success, r.failed])).toEqual([[2, "Gold", 3, 1], [1, "Silver", 0, 0], [3, "", 0, 0]]);
    expect(successRatePct(rows[0])).toBe(75);
  });
  test("the V3 list has the V2.3 columns, the V3 tag, one network at a time, and never touches V2.3 data", () => {
    const list = read("src/passport/PassportsList.tsx");
    for (const col of ["<span>#</span><span>Agent</span>", ">Score</span>", ">Rate</span>"]) expect(list).toContain(col);
    expect(list).toContain('<ScoreVersionTag version="V3" />');
    expect(list).toContain("data-v3-ranking");
    expect(list).toContain("useSelection()");
    expect(list).toContain("{chain && <ChainList key={chain.chainId} chain={chain} />}");
    expect(list).not.toMatch(/PASSPORT_CHAINS\.map\(\(c\) => <ChainList/);       // no longer one stacked list per network
    expect(list).not.toMatch(/contracts\.json|CONTRACTS|PulseScoreV2|5042\b/);
    expect(V3_WRITE_CHAINS.every((c) => c.chainId !== 5042)).toBe(true);
  });
  test("the V2.3 table and the V3 table are separate lists and the version note stays above both", () => {
    const app = read("src/App.tsx");
    const home = app.slice(app.indexOf("function LeaderboardHome"), app.indexOf("const DURATION_SHORTCUTS"));
    expect(home.indexOf("<ScoreScaleNote />")).toBeLessThan(home.indexOf('net === "v2" ? <LeaderboardPanel'));
    expect(home).toContain("<PassportsList />");
    expect(home).toContain("<V3FeedCard />");
  });
});
