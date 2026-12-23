import { describe, expect, test } from "bun:test";
import { encodeAbiParameters, encodeEventTopics, stringToHex, type Hex } from "viem";
import { fetchAddressLogs, parseExplorerLog, type ExplorerLog } from "../../src/passport/explorerLogs";
import { REGISTRY_EVENTS_ABI, decodeRegistryLog, fetchRegistryHistory, labelText, summariseRegistry, type RegistryEvent } from "../../src/passport/registryHistory";
import { decodeHeartbeatLog, fetchAgentHeartbeats } from "../../src/passport/heartbeats";
import { INITIAL_HEARTBEAT_MARKER } from "../../src/v3/status";

const OWNER = "0x00000000000000000000000000000000000000a1" as const;
const PAYOUT1 = "0x00000000000000000000000000000000000000b1" as const;
const PAYOUT2 = "0x00000000000000000000000000000000000000b2" as const;
const hash = (n: number) => (`0x${n.toString(16).padStart(64, "0")}`) as Hex;
const label = (s: string) => stringToHex(s, { size: 32 });

/** Builds a log exactly as the chain would emit it for one registry event. */
function log(name: (typeof REGISTRY_EVENTS_ABI)[number]["name"], args: Record<string, unknown>, block: number, index = 0): ExplorerLog {
  const ev = REGISTRY_EVENTS_ABI.find((e) => e.name === name)!;
  const topics = encodeEventTopics({ abi: [ev], eventName: name as never, args: Object.fromEntries(ev.inputs.filter((i) => i.indexed).map((i) => [i.name, args[i.name!]])) as never });
  const data = encodeAbiParameters(ev.inputs.filter((i) => !i.indexed) as never, ev.inputs.filter((i) => !i.indexed).map((i) => args[i.name!]) as never);
  return { blockNumber: BigInt(block), timestamp: 1_700_000_000 + block * 10, index, txHash: hash(block * 100 + index), topics: topics as Hex[], data };
}

const registered = (id: bigint, block: number) => log("AgentRegistered", { agentId: id, owner: OWNER, name: label("bot"), payout: PAYOUT1, profileURI: "https://example.com/a.json", profileHash: hash(7), minDailyRate: 0n }, block);

describe("registry events decode", () => {
  test("each event type", () => {
    expect(decodeRegistryLog(registered(2n, 10))?.type).toBe("registered");
    expect(decodeRegistryLog(log("AgentDeactivated", { agentId: 2n }, 11))?.type).toBe("deactivated");
    expect(decodeRegistryLog(log("AgentReactivated", { agentId: 2n }, 12))?.type).toBe("reactivated");
    const p = decodeRegistryLog(log("PayoutProposed", { agentId: 2n, payout: PAYOUT2, effectiveAt: 5000n }, 13));
    expect(p).toMatchObject({ type: "payoutProposed", effectiveAt: 5000 });
    expect(p?.payout?.toLowerCase()).toBe(PAYOUT2);
    const e = decodeRegistryLog(log("ExternalIdLinked", { agentId: 2n, label: label("erc8004"), value: "eip155:84532:0xabc/7" }, 14));
    expect(e).toMatchObject({ type: "externalIdLinked", value: "eip155:84532:0xabc/7" });
  });
  test("a log that is not a registry event (or is mangled) is dropped, not guessed", () => {
    expect(decodeRegistryLog({ ...registered(2n, 10), topics: [hash(1)] })).toBeNull();
    expect(decodeRegistryLog({ ...registered(2n, 10), data: "0x1234" })).toBeNull();
  });
  test("explorer items are validated before use", () => {
    const good = { block_number: 5, block_timestamp: "2026-12-22T07:28:10.000000Z", index: 3, transaction_hash: hash(9), topics: [hash(1)], data: "0x" };
    expect(parseExplorerLog(good)?.timestamp).toBe(Date.parse("2026-12-22T07:28:10Z") / 1000);
    expect(parseExplorerLog({ ...good, transaction_hash: "0x12" })).toBeNull();
    expect(parseExplorerLog({ ...good, topics: ["nope"] })).toBeNull();
    expect(parseExplorerLog({ ...good, topics: [] })).toBeNull();
    expect(parseExplorerLog({ ...good, topics: [null, null] })).toBeNull();
    expect(parseExplorerLog({ ...good, topics: [hash(1), null, hash(2)] })).toBeNull();      // a gap in the middle is not padding
    expect(parseExplorerLog({ ...good, block_number: "x" })).toBeNull();
  });
  test("the explorer's padding with null (real Blockscout format) is dropped, not treated as an error", () => {
    const padded = { block_number: 5, block_timestamp: "2026-12-22T07:28:10.000000Z", index: 3, transaction_hash: hash(9), topics: [hash(1), hash(2), null, null], data: "0x" };
    expect(parseExplorerLog(padded)?.topics).toEqual([hash(1), hash(2)]);
  });
});

describe("registry history from the explorer (mock)", () => {
  const raw = (l: ExplorerLog) => ({ block_number: Number(l.blockNumber), block_timestamp: new Date(l.timestamp * 1000).toISOString(), index: l.index, transaction_hash: l.txHash, topics: l.topics, data: l.data });
  const pages = (all: ExplorerLog[][]): typeof fetch => {
    let i = 0;
    return (async () => {
      const items = (all[i] ?? []).map(raw);
      const more = i + 1 < all.length;
      i++;
      return new Response(JSON.stringify({ items, next_page_params: more ? { block_number: 1, index: 0 } : null }));
    }) as unknown as typeof fetch;
  };
  test("reads pages newest first, keeps only this agent, and stops at its registration", async () => {
    const f = pages([
      [log("AgentDeactivated", { agentId: 2n }, 30), log("AgentDeactivated", { agentId: 9n }, 29)],
      [registered(2n, 10), log("PayoutProposed", { agentId: 2n, payout: PAYOUT2, effectiveAt: 99n }, 20)],
      [registered(1n, 5)],
    ]);
    const h = await fetchRegistryHistory({ chainId: 84532, registry: "0xreg", agentId: 2n, fetchImpl: f });
    expect(h.complete).toBe(true);
    expect(h.events.map((e) => e.type)).toEqual(["deactivated", "payoutProposed", "registered"]);
    expect(h.events.every((e) => e.agentId === 2n)).toBe(true);
  });
  test("events with fewer than four topics (padded with null by the explorer) are still read", async () => {
    const deact = log("AgentDeactivated", { agentId: 2n }, 40);
    const items = [{ ...raw(deact), topics: [...deact.topics, null, null] }, raw(registered(2n, 10))];
    const f = (async () => new Response(JSON.stringify({ items, next_page_params: null }))) as unknown as typeof fetch;
    const h = await fetchRegistryHistory({ chainId: 84532, registry: "0xreg", agentId: 2n, fetchImpl: f });
    expect(h.events.map((e) => e.type)).toEqual(["deactivated", "registered"]);
  });
  test("paging works and an unavailable explorer is reported, not hidden", async () => {
    const page = await fetchAddressLogs({ chainId: 84532, address: "0xreg", fetchImpl: pages([[registered(1n, 5)], [registered(2n, 6)]]) });
    expect(page.logs).toHaveLength(2);
    expect(page.complete).toBe(true);
    const down = await fetchAddressLogs({ chainId: 84532, address: "0xreg", fetchImpl: (async () => new Response("slow down", { status: 429 })) as unknown as typeof fetch });
    expect(down.complete).toBe(false);
    expect(down.unavailable).toContain("429");
    expect((await fetchAddressLogs({ chainId: 1, address: "0xreg" })).unavailable).toBeTruthy();
    const capped = await fetchAddressLogs({ chainId: 84532, address: "0xreg", maxPages: 1, fetchImpl: pages([[registered(1n, 5)], [registered(2n, 6)]]) });
    expect(capped.complete).toBe(false);
  });
});

describe("summary: status, payouts, linked IDs", () => {
  const ev = (l: ExplorerLog) => decodeRegistryLog(l) as RegistryEvent;
  test("status history is newest first", () => {
    const s = summariseRegistry([ev(registered(2n, 10)), ev(log("AgentDeactivated", { agentId: 2n }, 20)), ev(log("AgentReactivated", { agentId: 2n }, 30)), ev(log("AgentDeactivated", { agentId: 2n }, 40))]);
    expect(s.status.map((x) => x.kind)).toEqual(["deactivated", "reactivated", "deactivated", "registered"]);
  });
  test("a proposed payout is pending until it is committed", () => {
    const proposed = ev(log("PayoutProposed", { agentId: 2n, payout: PAYOUT2, effectiveAt: 9999n }, 20));
    const committed = ev(log("PayoutCommitted", { agentId: 2n, payout: PAYOUT2 }, 30));
    const pending = summariseRegistry([ev(registered(2n, 10)), proposed]);
    expect(pending.pendingPayout?.payout.toLowerCase()).toBe(PAYOUT2);
    expect(pending.pendingPayout?.effectiveAt).toBe(9999);
    const done = summariseRegistry([ev(registered(2n, 10)), proposed, committed]);
    expect(done.pendingPayout).toBeNull();
    expect(done.payouts.map((p) => p.kind)).toEqual(["committed", "proposed"]);
    expect(done.payouts[0].txHash).toBe(committed.txHash);
  });
  test("a commit of a different wallet does not clear the pending change", () => {
    const s = summariseRegistry([
      ev(log("PayoutProposed", { agentId: 2n, payout: PAYOUT2, effectiveAt: 9999n }, 20)),
      ev(log("PayoutCommitted", { agentId: 2n, payout: PAYOUT1 }, 30)),
    ]);
    expect(s.pendingPayout).not.toBeNull();
  });
  test("linked IDs: newest value per label, ERC-8004 recognised, only https/ipfs become links", () => {
    const s = summariseRegistry([
      ev(log("ExternalIdLinked", { agentId: 2n, label: label("erc8004"), value: "eip155:84532:0xabc/7" }, 10)),
      ev(log("ExternalIdLinked", { agentId: 2n, label: label("erc8004"), value: "eip155:84532:0xabc/8" }, 20)),
      ev(log("ExternalIdLinked", { agentId: 2n, label: label("demo"), value: "https://example.com/demo" }, 21)),
      ev(log("ExternalIdLinked", { agentId: 2n, label: label("evil"), value: "javascript:alert(1)" }, 22)),
      ev(log("ExternalIdLinked", { agentId: 2n, label: label("http"), value: "http://example.com" }, 23)),
      ev(log("ExternalIdLinked", { agentId: 2n, label: "0xff" + "00".repeat(30) + "ff" as Hex, value: "x" }, 24)),
    ]);
    const by = Object.fromEntries(s.linkedIds.map((x) => [x.label, x]));
    expect(s.linkedIds).toHaveLength(5);
    expect(by.erc8004.value).toBe("eip155:84532:0xabc/8");
    expect(by.erc8004.isErc8004).toBe(true);
    expect(by.erc8004.href).toBeNull();                              // not a web link: plain text
    expect(by.demo.href).toBe("https://example.com/demo");
    expect(by.evil.href).toBeNull();
    expect(by.evil.value).toBe("javascript:alert(1)");               // shown as text, never as a link
    expect(by.http.href).toBeNull();
    expect(s.linkedIds.some((x) => !x.labelIsText)).toBe(true);      // binary label shown as hex
  });
  test("label text must be clean", () => {
    expect(labelText(label("erc8004"))).toBe("erc8004");
    expect(labelText(label("bad<script>"))).toBeNull();
    expect(labelText(("0x" + "00".repeat(32)) as Hex)).toBeNull();
  });
});

describe("heartbeats from the core", () => {
  const abi = [{ type: "event", name: "HeartbeatSent", inputs: [{ name: "streamId", type: "uint256", indexed: true }, { name: "timestamp", type: "uint256" }, { name: "earnedAmount", type: "uint256" }, { name: "statusHash", type: "bytes32" }] }] as const;
  const hb = (streamId: bigint, block: number, status: Hex): ExplorerLog => ({
    blockNumber: BigInt(block), timestamp: 0, index: 1, txHash: hash(block),
    topics: encodeEventTopics({ abi, eventName: "HeartbeatSent", args: { streamId } }) as Hex[],
    data: encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }, { type: "bytes32" }], [BigInt(1_700_000_000 + block), 5n, status]),
  });
  test("the first heartbeat is marked initial", () => {
    expect(decodeHeartbeatLog(hb(3n, 10, INITIAL_HEARTBEAT_MARKER as Hex))).toMatchObject({ streamId: 3n, kind: "initial", earnedAmount: 5n });
    expect(decodeHeartbeatLog(hb(3n, 11, hash(1)))?.kind).toBe("regular");
    expect(decodeHeartbeatLog({ ...hb(3n, 11, hash(1)), data: "0x" })).toBeNull();
  });
  test("only this agent's streams, newest first", async () => {
    const items = [hb(4n, 12, hash(1)), hb(3n, 11, hash(1)), hb(9n, 10, hash(1))].map((l) => ({ block_number: Number(l.blockNumber), block_timestamp: "2026-12-22T07:28:10Z", index: l.index, transaction_hash: l.txHash, topics: l.topics, data: l.data }));
    const f = (async () => new Response(JSON.stringify({ items, next_page_params: null }))) as unknown as typeof fetch;
    const r = await fetchAgentHeartbeats({ chainId: 84532, core: "0xcore", streamIds: new Set([3n, 4n]), fetchImpl: f });
    expect(r.rows.map((x) => x.streamId)).toEqual([4n, 3n]);
    expect(r.complete).toBe(true);
  });
});
