import { describe, expect, test } from "bun:test";
import { deriveAgentView, statsFromRaw, type AgentStatsInput } from "../../src/agentDerive";
import { sharedWalletNote, walletCounts } from "../../src/sharedWallet";
import type { AgentLive } from "../../src/useAgentLive";

const stats = (over: Partial<AgentStatsInput> = {}): AgentStatsInput => ({ score: 302, tier: "Silver", success: 0, failed: 0, disputesAgainst: 0, disputesWon: 0, ...over });
const live = (over: Partial<AgentLive> = {}): AgentLive => ({ state: "idle", activeStreamId: null, lastHeartbeat: 0, streak: 0, automated: false, awaitingSettlement: false, ...over });
const view = (s: AgentStatsInput, l: AgentLive, completed = 0, reclaimed = 0, running = 0) =>
  deriveAgentView({ stats: s, live: l, outcomes: { completed, reclaimed, running }, nowSec: 1_800_000_000 });

describe("one source of truth for an agent's status", () => {
  test("an agent with no active stream reads 'No active stream' and is never AT RISK anywhere", () => {
    const v = view(stats(), live());
    expect(v.statusLine).toBe("No active stream");
    expect(v.heartbeat).toBe("idle");
    expect(v.analysis.status).not.toBe("AT RISK");
    expect(v.tierShown).toBe("Silver");
  });

  test("the two screens cannot disagree: the row verdict and the inspector read the same object", () => {
    // 'AT RISK 60%' next to 'No Active Stream · 302 Silver' came from two separate calculations. Now there is one result:
    const v = view(stats({ score: 302, tier: "Silver", success: 1, failed: 0 }), live({ state: "idle" }), 3, 0, 0);
    expect(v.heartbeat).toBe("idle");
    expect(v.statusLine).toBe("No active stream");
    expect(v.analysis.status).not.toBe("AT RISK");
    expect(v.winRate).toBe(100);
    expect(v.running).toBe(0);
  });

  test("an overdue heartbeat with no failure on record is a heads-up, never AT RISK", () => {
    const v = view(stats(), live({ state: "critical", activeStreamId: 5, lastHeartbeat: 1_799_990_000 }), 0, 0, 1);
    expect(v.heartbeat).toBe("atRisk");
    expect(v.statusLine).toBe("Active stream, heartbeat overdue");
    expect(v.analysis.status).not.toBe("AT RISK");
  });

  test("a recorded failure does make it AT RISK", () => {
    const v = view(stats({ failed: 1 }), live({ state: "critical", activeStreamId: 5, lastHeartbeat: 1_799_990_000 }), 0, 0, 1);
    expect(v.analysis.status).toBe("AT RISK");
  });

  test("a finished stream waiting to settle says so and is not a timeout", () => {
    const v = view(stats(), live({ awaitingSettlement: true }));
    expect(v.statusLine).toBe("Stream finished, waiting to be settled");
    expect(v.heartbeat).toBe("idle");
  });

  test("status lines for every running state", () => {
    const line = (state: AgentLive["state"]) => view(stats(), live({ state, activeStreamId: 1, lastHeartbeat: 1_799_999_000 }), 0, 0, 1).statusLine;
    expect(line("ok")).toBe("Active stream, heartbeat on time");
    expect(line("warn")).toBe("Active stream, heartbeat due soon");
    expect(line("critical")).toBe("Active stream, heartbeat overdue");
    expect(line("timedout")).toBe("Active stream, timed out");
  });

  test("settled streams count as wins (the v2.3 score never records successes); failures still count against", () => {
    expect(view(stats({ success: 0, failed: 0 }), live(), 3).winRate).toBe(100);
    expect(view(stats({ success: 0, failed: 1 }), live(), 3).winRate).toBe(75);
    expect(view(stats({ success: 0, failed: 0 }), live(), 0).winRate).toBeNull();
    expect(view(stats({ success: 5, failed: 0 }), live(), 2).winSuccess).toBe(5);                // never fewer than the score says
  });

  test("score 0 is shown as Unrated in the shared view too", () => {
    const v = view(stats({ score: 0, tier: "Bronze" }), live());
    expect(v.tierShown).toBe("Unrated");
    expect(v.tier).toBe("Bronze");                                                              // the contract's raw value is kept
  });

  test("the raw getStats result becomes the same numbers everywhere", () => {
    expect(statsFromRaw([302n, "Silver", 1n, 2n, 3n, 4n])).toEqual({ score: 302, tier: "Silver", success: 1, failed: 2, disputesAgainst: 3, disputesWon: 4 });
  });
});

describe("both screens are wired to it, with no private copy of the logic", () => {
  const read = (f: string) => Bun.file(`src/${f}`).text();
  test("the row verdict and the floating inspector both go through deriveAgentView / useAgentView", async () => {
    const row = await read("AiInspector.tsx");
    const widget = await read("AiWidget.tsx");
    expect(row).toContain("deriveAgentView");
    expect(widget).toContain("useAgentView");
    expect(await read("agentView.ts")).toContain("deriveAgentView");
    for (const src of [row, widget]) {
      expect(src).not.toContain("MODE_BUFFER");           // no second heartbeat-window table
      expect(src).not.toContain("const isAlive");
      expect(src).not.toContain("generateVerdict(");     // only agentDerive calls the verdict engine
    }
  });
});

describe("agents that share a wallet are marked, never hidden", () => {
  const A = "0x8FAa000000000000000000000000000000000EA81";
  test("counts per wallet, case-insensitively", () => {
    const c = walletCounts([A, "0x1111111111111111111111111111111111111111", A.toLowerCase(), A]);
    expect(c.get(A.toLowerCase())).toBe(3);
    expect(sharedWalletNote(c, A)).toBe("Shared wallet: 3 agents use this wallet");
    expect(sharedWalletNote(c, "0x1111111111111111111111111111111111111111")).toBeNull();
    expect(sharedWalletNote(c, "0x2222222222222222222222222222222222222222")).toBeNull();
  });
  test("both lists show it as a small neutral note", async () => {
    expect(await Bun.file("src/App.tsx").text()).toContain("Shared wallet");
    expect(await Bun.file("src/passport/PassportsList.tsx").text()).toContain("Shared wallet");
  });
});
