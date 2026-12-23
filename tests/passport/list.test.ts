import { describe, expect, test } from "bun:test";
import { loadAgentList, passportPath } from "../../src/passport/list";

const chain = { chainId: 84532, registry: `0x${"11".repeat(20)}` as const, passportViews: `0x${"22".repeat(20)}` as const };
const snap = (owner: string, score: number, init: boolean, streams = 1n) => ({
  owner, name: `0x${"61".repeat(8)}${"00".repeat(24)}`, active: true, scoreInitialized: init, score: BigInt(score), totalStreams: streams,
});

function client(total: bigint, byId: Record<string, unknown>, fail: string[] = []) {
  const reads: string[] = [];
  return {
    reads,
    c: {
      getBlockNumber: async () => 500n,
      readContract: async (a: { functionName: string; args?: readonly unknown[]; blockNumber?: bigint }) => {
        reads.push(a.functionName);
        expect(a.blockNumber).toBe(500n); // everything is read at one block
        if (a.functionName === "agentCount") return total;
        const id = String(a.args![0]);
        if (fail.includes(id)) throw new Error("revert");
        return byId[id];
      },
    },
  };
}

describe("V3 agent list", () => {
  test("rows are sorted by score, agents without a score come last, and every row has a passport path", async () => {
    const k = client(3n, { "1": snap("0xa", 410, true), "2": snap("0xb", 0, false), "3": snap("0xc", 650, true) });
    const { rows, total } = await loadAgentList(k.c as never, chain);
    expect(total).toBe(3n);
    expect(rows.map(r => r.agentId)).toEqual([3n, 1n, 2n]);
    expect(rows.map(r => passportPath(r.chainId, r.agentId))).toEqual(["/agent/84532/3", "/agent/84532/1", "/agent/84532/2"]);
  });
  test("one unreadable agent never hides the others", async () => {
    const k = client(2n, { "1": snap("0xa", 400, true), "2": snap("0xb", 400, true) }, ["2"]);
    const { rows } = await loadAgentList(k.c as never, chain);
    expect(rows.map(r => r.agentId)).toEqual([1n]);
  });
  test("an empty chain gives an empty list, with no snapshot reads", async () => {
    const k = client(0n, {});
    const { rows } = await loadAgentList(k.c as never, chain);
    expect(rows).toEqual([]);
    expect(k.reads).toEqual(["agentCount"]);
  });
  test("the number of reads is bounded by the limit", async () => {
    const byId: Record<string, unknown> = {};
    for (let i = 1; i <= 100; i++) byId[String(i)] = snap("0xa", 400, true);
    const k = client(100n, byId);
    const { rows, total } = await loadAgentList(k.c as never, chain, 25);
    expect(rows).toHaveLength(25);
    expect(total).toBe(100n);
    expect(k.reads.length).toBe(26); // one count + 25 snapshots, newest first
    expect(Math.max(...rows.map(r => Number(r.agentId)))).toBe(100);
  });
  test("passportPath is a same-origin path that the passport route accepts", () => {
    expect(passportPath(5042002, 12n)).toBe("/agent/5042002/12");
  });
});
