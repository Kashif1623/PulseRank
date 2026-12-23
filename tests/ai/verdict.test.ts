import { describe, expect, test } from "bun:test";
import { generateVerdict, type EngineInput } from "../../src/ai/verdict";
import { hasEnded } from "../../src/streamVersions";

const NOW = 1_800_000_000;
function input(over: Partial<EngineInput> = {}): EngineInput {
  return {
    score: 400, tier: "Silver", success: 0, failed: 0, disputesAgainst: 0, disputesWon: 0,
    lastHeartbeatSec: 0, missedHeartbeats: 0, isTimedOut: false, mode: 0, streamStatus: -1, nowSec: NOW, ...over,
  };
}
const winRateSignal = (v: ReturnType<typeof generateVerdict>) => v.signals.find(s => s.label === "Stream Win Rate")!.value;

describe("AT RISK needs a real failure", () => {
  test("an overdue heartbeat with no failures or reclaims is only 'needs attention'", () => {
    const v = generateVerdict(input({ hbState: "atRisk", lastHeartbeatSec: NOW - 3000, streamStatus: 1, score: 420 }));
    expect(v.status).toBe("NEEDS ATTENTION");
    expect(v.statusColor).toBe("yellow");
  });
  test("the same overdue heartbeat WITH a failed stream is AT RISK", () => {
    const v = generateVerdict(input({ hbState: "atRisk", lastHeartbeatSec: NOW - 3000, streamStatus: 1, failed: 1, success: 2 }));
    expect(v.status).toBe("AT RISK");
    expect(v.statusColor).toBe("red");
  });
  test("a reclaimed stream also counts as evidence", () => {
    expect(generateVerdict(input({ hbState: "atRisk", streamStatus: 1, reclaimed: 1 })).status).toBe("AT RISK");
  });
  test("a lost dispute counts as evidence", () => {
    expect(generateVerdict(input({ disputesAgainst: 2, disputesWon: 0 })).status).toBe("AT RISK");
  });
  test("a poor win rate cannot happen without failures, so it never appears alone", () => {
    for (const success of [0, 1, 5, 40]) {
      const v = generateVerdict(input({ success, failed: 0, hbState: "live", streamStatus: 1 }));
      expect(v.status).not.toBe("AT RISK");
    }
  });
  test("a real timeout is still DEAD", () => {
    const v = generateVerdict(input({ hbState: "timedOut", streamStatus: 1, isTimedOut: true }));
    expect(v.status).toBe("DEAD");
  });
});

describe("idle and finished streams expect no heartbeat", () => {
  test("a finished stream waiting to be settled is not at risk, however old its last heartbeat is", () => {
    const v = generateVerdict(input({ streamStatus: 1, streamEnded: true, lastHeartbeatSec: NOW - 86_400 * 20, mode: 1, score: 500, success: 1 }));
    expect(v.status).not.toBe("AT RISK");
    expect(v.status).not.toBe("DEAD");
    expect(v.signals.find(s => s.label === "Heartbeat Status")!.value).toBe("No active stream");
  });
  test("without the leaderboard state, an ended stream's old heartbeat is not 'critical' either", () => {
    const v = generateVerdict(input({ streamStatus: 1, streamEnded: true, lastHeartbeatSec: NOW - 900_000, mode: 2 }));
    expect(v.signals.find(s => s.label === "Heartbeat Status")!.value).toBe("No active stream");
  });
  test("an agent with no stream at all is idle", () => {
    expect(generateVerdict(input({ hbState: "idle", score: 450, success: 2 })).signals.find(s => s.label === "Heartbeat Status")!.value).toBe("No active stream");
  });
  test("hasEnded: exactly at the end counts, paused time pushes the end back", () => {
    const s = { startTime: 1000, durationSecs: 600, pausedDuration: 0 };
    expect(hasEnded(s, 1599)).toBe(false);
    expect(hasEnded(s, 1600)).toBe(true);
    expect(hasEnded({ ...s, pausedDuration: 100 }, 1650)).toBe(false);
    expect(hasEnded({ ...s, pausedDuration: 100 }, 1700)).toBe(true);
    expect(hasEnded({ startTime: 0, durationSecs: 0, pausedDuration: 0 }, NOW)).toBe(false); // unknown duration: never "ended"
  });
});

describe("win rate counts settled streams", () => {
  test("settled streams are completed work even though the v2.3 score never records them", () => {
    const v = generateVerdict(input({ success: 0, failed: 0, completed: 3, hbState: "idle" }));
    expect(winRateSignal(v)).toBe("100% (3W / 0L)");
    expect(v.status).not.toBe("AT RISK");
  });
  test("no streams at all is 'No streams yet', not 0 percent", () => {
    expect(winRateSignal(generateVerdict(input()))).toBe("No streams yet");
  });
  test("failures lower it honestly", () => {
    expect(winRateSignal(generateVerdict(input({ success: 3, failed: 1 })))).toBe("75% (3W / 1L)");
    expect(winRateSignal(generateVerdict(input({ completed: 1, failed: 1 })))).toBe("50% (1W / 1L)");
  });
  test("the larger of the score's successes and the settled streams is used, not their sum", () => {
    expect(winRateSignal(generateVerdict(input({ success: 2, completed: 2 })))).toBe("100% (2W / 0L)");
  });
  test("a brand new agent with no history is still UNVERIFIED", () => {
    expect(generateVerdict(input({ score: 0, tier: "Bronze", hbState: "idle" })).status).toBe("UNVERIFIED");
  });
  test("an agent with settled streams is no longer shown as unverified", () => {
    expect(generateVerdict(input({ score: 400, completed: 2, hbState: "idle" })).status).not.toBe("UNVERIFIED");
  });
});
