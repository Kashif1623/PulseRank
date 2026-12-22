import { describe, expect, test } from "bun:test";
import { encodeAbiParameters, encodeEventTopics, parseAbiParameters, type Abi } from "viem";
import { streamProofEventsAbi, workTagsAbi } from "../../src/passport/abi.generated";
import { fetchRowProof, type RpcLike } from "../../src/passport/proofs";

const CORE = "0x00000000000000000000000000000000000c0123";
const TAGS = "0x00000000000000000000000000000000000a0456";
const FUNDER = "0x00000000000000000000000000000000000000f1";
const AGENT = "0x00000000000000000000000000000000000000a9";
const hash = (n: number) => `0x${n.toString(16).padStart(64, "0")}`;

interface MockLog { address: string; topics: string[]; data: string; transactionHash: string; blockNumber: string }
type EvItem = { type: string; name?: string; inputs: readonly { name: string; type: string; indexed: boolean }[] };

function lifecycleLog(eventName: string, streamId: bigint, tx: number, block: bigint): MockLog {
  const abi = streamProofEventsAbi as unknown as Abi;
  const ev = (abi as unknown as EvItem[]).find((i) => i.type === "event" && i.name === eventName)!;
  const value = (name: string, type: string): unknown => {
    if (name === "streamId") return streamId;
    if (type === "address") return name === "agent" ? AGENT : FUNDER;
    if (type === "bool") return true;
    if (type === "bytes32") return `0x${"11".repeat(32)}`;
    if (type.startsWith("uint8")) return 1;
    return 123n;
  };
  const args: Record<string, unknown> = {};
  for (const i of ev.inputs) args[i.name] = value(i.name, i.type);
  const topics = encodeEventTopics({ abi, eventName, args } as never) as string[];
  const nonIndexed = ev.inputs.filter((i) => !i.indexed);
  const data = nonIndexed.length
    ? encodeAbiParameters(nonIndexed.map((i) => ({ name: i.name, type: i.type })) as never, nonIndexed.map((i) => args[i.name]) as never)
    : "0x";
  return { address: CORE, topics, data, transactionHash: hash(tx), blockNumber: `0x${block.toString(16)}` };
}

function tagLog(streamId: bigint, tx: number, block: bigint): MockLog {
  const abi = workTagsAbi as unknown as Abi;
  const topics = encodeEventTopics({ abi, eventName: "WorkTagged", args: { core: CORE, streamId, funder: FUNDER } } as never) as string[];
  const data = encodeAbiParameters(parseAbiParameters("uint256 agentId, uint8 category"), [1n, 2]);
  return { address: TAGS, topics, data, transactionHash: hash(tx), blockNumber: `0x${block.toString(16)}` };
}

/** A node that, like the public Base Sepolia RPC, refuses any range wider than 200 blocks. */
function mockRpc(logs: MockLog[]): RpcLike & { calls: { from: bigint; to: bigint }[] } {
  const calls: { from: bigint; to: bigint }[] = [];
  return {
    calls,
    async request({ method, params }) {
      if (method !== "eth_getLogs") throw new Error("unexpected method " + method);
      const f = params[0] as { address: string; topics: (string | string[])[]; fromBlock: string; toBlock: string };
      const from = BigInt(f.fromBlock);
      const to = BigInt(f.toBlock);
      calls.push({ from, to });
      if (to - from + 1n > 200n) throw new Error("eth_getLogs is limited to a 200 range");
      return logs.filter((l) => {
        if (l.address.toLowerCase() !== f.address.toLowerCase()) return false;
        const bn = BigInt(l.blockNumber);
        if (bn < from || bn > to) return false;
        return f.topics.every((t, i) => {
          if (t === null) return true;
          const want = Array.isArray(t) ? t : [t];
          return want.map((x) => x.toLowerCase()).includes((l.topics[i] ?? "").toLowerCase());
        });
      });
    },
  };
}

const base = { core: CORE, tags: TAGS, streamId: 1n, status: 3, proposedBlock: 100n, settledBlock: 150n, taggedBlock: 160n };

describe("row proof from exact blocks", () => {
  const logs = [
    lifecycleLog("StreamProposed", 1n, 0x11, 100n),
    lifecycleLog("StreamProposed", 2n, 0x21, 100n), // same block, another stream
    lifecycleLog("StreamActivated", 1n, 0x12, 101n),
    lifecycleLog("StreamCompleted", 1n, 0x13, 150n),
    lifecycleLog("StreamReclaimed", 1n, 0x14, 150n), // a different event in the same block must not match a Completed row
    tagLog(1n, 0x15, 160n),
  ];

  test("finds the proposal, settlement and tag transactions for a completed, tagged stream", async () => {
    const proof = await fetchRowProof({ rpc: mockRpc(logs), ...base });
    expect(proof).toEqual({ proposedTx: hash(0x11), settledTx: hash(0x13), settledEvent: "StreamCompleted", taggedTx: hash(0x15) });
  });

  test("a reclaimed row looks for the reclaim event, not the completion", async () => {
    const proof = await fetchRowProof({ rpc: mockRpc(logs), ...base, status: 4 });
    expect(proof.settledTx).toBe(hash(0x14));
    expect(proof.settledEvent).toBe("StreamReclaimed");
  });

  test("another stream in the same block is never mixed in", async () => {
    const proof = await fetchRowProof({ rpc: mockRpc(logs), ...base, streamId: 2n, status: 1, settledBlock: 0n, taggedBlock: 0n });
    expect(proof).toEqual({ proposedTx: hash(0x21) });
  });

  test("unsettled and untagged rows ask for nothing they cannot have", async () => {
    const rpc = mockRpc(logs);
    const proof = await fetchRowProof({ rpc, ...base, status: 1, settledBlock: 0n, taggedBlock: 0n });
    expect(proof).toEqual({ proposedTx: hash(0x11) });
    expect(rpc.calls.length).toBe(1);
  });

  test("every query is a single block, so a 200-block RPC limit never matters", async () => {
    const rpc = mockRpc(logs);
    await fetchRowProof({ rpc, ...base });
    expect(rpc.calls.length).toBe(3);
    for (const c of rpc.calls) expect(c.from).toBe(c.to);
  });

  test("a missing log leaves the proof empty; nothing is invented", async () => {
    const proof = await fetchRowProof({ rpc: mockRpc([]), ...base });
    expect(proof).toEqual({});
  });

  test("a failing RPC fails the lookup loudly instead of returning a fake proof", async () => {
    const rpc: RpcLike = { request: async () => { throw new Error("rpc down"); } };
    await expect(fetchRowProof({ rpc, ...base })).rejects.toThrow("rpc down");
  });
});
