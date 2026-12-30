import { describe, expect, test } from "bun:test";
import { decodeFunctionData, encodeFunctionData, keccak256, toBytes, toFunctionSelector, zeroHash } from "viem";
import { registryV3Abi, streamV3Abi } from "../../src/v3/abi";
import { agentActions, claimState, heartbeatWindow, isOpenStatus, isStreamTimedOut, openStreamIds, splitRows, statusHashFor } from "../../src/v3/agent";
import { V3_STATUS, describeV3Error, type V3Stream } from "../../src/v3/write";
import type { PassportRow } from "../../src/passport/compute";

const NOW = 1_800_000_000;
const AGENT_WALLET = "0x00000000000000000000000000000000000000a1";
const FUNDER = "0x00000000000000000000000000000000000000f1";
const STRANGER = "0x00000000000000000000000000000000000000f9";

// MOCK: an Active stream, 30 min duration, started 100 s ago, heartbeat every 300 s with 600 s of grace.
const stream = (over: Partial<V3Stream> = {}): V3Stream => ({
  id: 5n, funder: FUNDER, agentId: 2n, payout: AGENT_WALLET, totalAmount: 1_000_000n, durationSecs: 1800n, mode: 1, status: V3_STATUS.Active,
  startTime: BigInt(NOW - 100), lastHeartbeat: BigInt(NOW - 100), earnedAmount: 0n, pausedAt: 0n, pausedDuration: 0n, livenessTotal: 1_000_000n,
  ratePerSecX18: 0n, heartbeatInterval: 300n, gracePeriod: 600n, ...over,
});
const as = (s: V3Stream, account: string | undefined, party: boolean, nowSec = NOW) => agentActions(s, { account, isAgentParty: party, nowSec });

describe("ABI matches the compiler (forge inspect methodIdentifiers)", () => {
  const sel = (abi: readonly unknown[], name: string) => toFunctionSelector((abi as { type: string; name: string }[]).find((x) => x.type === "function" && x.name === name) as never);
  test("agent-side stream functions", () => {
    expect(sel(streamV3Abi, "acceptStream")).toBe("0x3c6d9583");
    expect(sel(streamV3Abi, "sendHeartbeat")).toBe("0x8a1f7eec");
    expect(sel(streamV3Abi, "triggerReclaim")).toBe("0x5d518e15");
    expect(sel(streamV3Abi, "cancelTimedOutStream")).toBe("0xf20421f0");
    expect(sel(streamV3Abi, "claimPayout")).toBe("0xe88499a9");
    expect(sel(streamV3Abi, "pendingPayouts")).toBe("0x784712f2");
    expect(sel(streamV3Abi, "isTimedOut")).toBe("0xcc8ac988");
  });
  test("registry functions", () => {
    expect(sel(registryV3Abi, "isAuthorizedFor")).toBe("0x837f65ef");
    expect(sel(registryV3Abi, "payoutOf")).toBe("0xdd14fde2");
  });
  test("sendHeartbeat(streamId, statusHash) encodes both arguments and decodes back", () => {
    const hash = keccak256(toBytes("ok"));
    const data = encodeFunctionData({ abi: streamV3Abi, functionName: "sendHeartbeat", args: [5n, hash] });
    expect(data.startsWith("0x8a1f7eec")).toBe(true);
    expect(decodeFunctionData({ abi: streamV3Abi, data }).args).toEqual([5n, hash]);
    expect(encodeFunctionData({ abi: streamV3Abi, functionName: "claimPayout" })).toBe("0xe88499a9");
  });
  test("the contract's custom errors for these actions are in the ABI", () => {
    const names = (streamV3Abi as readonly { type: string; name?: string }[]).filter((x) => x.type === "error").map((x) => x.name);
    for (const n of ["HeartbeatTooEarly", "StreamNotTimedOut", "NoPayout", "WrongStatus", "NotAuthorized"]) expect(names).toContain(n);
  });
});

describe("heartbeat window", () => {
  test("a fresh Active stream: wait, with the exact next time, deadline and grace", () => {
    const w = heartbeatWindow(stream(), NOW);
    expect(w.phase).toBe("wait");
    expect(w).toMatchObject({ intervalSecs: 300, graceSecs: 600, nextAt: NOW - 100 + 300, deadline: NOW - 100 + 900, secsToNext: 200, secsToDeadline: 800 });
    expect(w.headline).toBe("Next heartbeat in 3m 20s");
    expect(w.detail).toContain("Heartbeat every 5m 00s, then 10m 00s of grace.");
  });
  test("due exactly at the interval and until the deadline; timed out one second after", () => {
    const s = stream();
    expect(heartbeatWindow(s, NOW + 200).phase).toBe("due");           // now - last == interval
    expect(heartbeatWindow(s, NOW + 200).headline).toBe("Heartbeat due now");
    expect(heartbeatWindow(s, NOW + 800).phase).toBe("due");           // now == deadline
    const late = heartbeatWindow(s, NOW + 801);
    expect(late.phase).toBe("timed-out");
    expect(late.headline).toBe("Timed out 1s ago");
    expect(late.detail).toContain("A heartbeat sent first still rescues it");
    expect(late.secsToDeadline).toBe(0);
  });
  test("the other states have no running clock", () => {
    expect(heartbeatWindow(stream({ status: V3_STATUS.Proposed, startTime: 0n }), NOW)).toMatchObject({ phase: "not-started", nextAt: 0, deadline: 0 });
    expect(heartbeatWindow(stream({ status: V3_STATUS.Paused, pausedAt: BigInt(NOW - 5) }), NOW)).toMatchObject({ phase: "paused", headline: "Paused by the funder" });
    expect(heartbeatWindow(stream({ status: V3_STATUS.Completed }), NOW).phase).toBe("closed");
    expect(heartbeatWindow(stream(), NOW + 5000).phase).toBe("finished");   // full 1800 s used
  });
  test("a finished stream is never timed out: the clock stops at the end", () => {
    expect(isStreamTimedOut(stream(), NOW + 801)).toBe(true);
    expect(isStreamTimedOut(stream(), NOW + 800)).toBe(false);
    expect(isStreamTimedOut(stream(), NOW + 1700)).toBe(false);              // 1800 s used by then
    expect(isStreamTimedOut(stream({ status: V3_STATUS.Paused }), NOW + 9000)).toBe(false);
    expect(isStreamTimedOut(stream({ status: V3_STATUS.Proposed }), NOW + 9000)).toBe(false);
  });
});

describe("agent actions", () => {
  test("a Proposed stream: the owner or operator can accept; nothing else is possible", () => {
    const p = stream({ status: V3_STATUS.Proposed, startTime: 0n, lastHeartbeat: 0n });
    const a = as(p, AGENT_WALLET, true);
    expect(a.accept.allowed).toBe(true);
    expect(a.heartbeat).toEqual({ allowed: false, reason: "Accept the stream first." });
    expect(a.settle.reason).toBe("Accept the stream first.");
    expect(a.timeout.reason).toBe("The stream has not started.");
    expect(a.reclaim.reason).toBe("Nothing to reclaim yet: the stream has not started.");
    expect(as(p, STRANGER, false).accept).toEqual({ allowed: false, reason: "Only the agent's owner or operator can accept." });
    expect(as(p, FUNDER, false).accept.allowed).toBe(false);                  // the funder is not the agent
  });
  test("accept is closed once the stream has started or ended", () => {
    expect(as(stream(), AGENT_WALLET, true).accept.reason).toBe("Already accepted.");
    expect(as(stream({ status: V3_STATUS.Completed }), AGENT_WALLET, true).accept.reason).toBe("This stream is closed.");
  });
  test("heartbeat: too early says how long, then it opens, and stays open past the deadline (a rescue)", () => {
    expect(as(stream(), AGENT_WALLET, true).heartbeat).toEqual({ allowed: false, reason: "Too early. The next heartbeat is allowed in 3m 20s." });
    expect(as(stream(), AGENT_WALLET, true, NOW + 200).heartbeat.allowed).toBe(true);
    expect(as(stream(), AGENT_WALLET, true, NOW + 801).heartbeat.allowed).toBe(true);
  });
  test("heartbeat: only the agent's owner or operator; not on paused, finished or closed streams", () => {
    expect(as(stream(), STRANGER, false, NOW + 200).heartbeat.reason).toBe("Only the agent's owner or operator can send heartbeats.");
    expect(as(stream(), FUNDER, false, NOW + 200).heartbeat.allowed).toBe(false);
    expect(as(stream({ status: V3_STATUS.Paused }), AGENT_WALLET, true).heartbeat.reason).toContain("paused");
    expect(as(stream(), AGENT_WALLET, true, NOW + 5000).heartbeat.reason).toBe("The stream's time is up. Settle it instead.");
    expect(as(stream({ status: V3_STATUS.Reclaimed }), AGENT_WALLET, true).heartbeat.reason).toBe("This stream is closed.");
  });
  test("settle: the agent may settle early; a stranger only after the full time; a paused stream must be resumed first", () => {
    expect(as(stream(), AGENT_WALLET, true).settle.allowed).toBe(true);
    expect(as(stream(), FUNDER, false).settle.allowed).toBe(true);
    expect(as(stream(), STRANGER, false).settle.reason).toBe("Before the full time has passed only the funder or the agent can settle.");
    expect(as(stream(), STRANGER, false, NOW + 5000).settle.allowed).toBe(true);
    expect(as(stream({ status: V3_STATUS.Paused }), AGENT_WALLET, true).settle.reason).toContain("must be resumed");
    expect(as(stream({ status: V3_STATUS.Completed }), AGENT_WALLET, true).settle.reason).toBe("This stream is already closed.");
  });
  test("end early (triggerReclaim): funder or agent, on Active or Paused only", () => {
    expect(as(stream(), AGENT_WALLET, true).reclaim.allowed).toBe(true);
    expect(as(stream(), FUNDER, false).reclaim.allowed).toBe(true);
    expect(as(stream({ status: V3_STATUS.Paused }), AGENT_WALLET, true).reclaim.allowed).toBe(true);
    expect(as(stream(), STRANGER, false).reclaim.reason).toBe("Only the funder or the agent can end a stream early.");
    expect(as(stream({ status: V3_STATUS.Completed }), AGENT_WALLET, true).reclaim.reason).toBe("This stream is already closed.");
  });
  test("reclaim timed out (cancelTimedOutStream): anyone, but only past the deadline and before the end", () => {
    expect(as(stream(), STRANGER, false).timeout.reason).toBe("Not timed out yet. It times out in 13m 21s if no heartbeat arrives.");
    expect(as(stream(), STRANGER, false, NOW + 801).timeout.allowed).toBe(true);
    expect(as(stream(), undefined, false, NOW + 801).timeout.allowed).toBe(true);
    expect(as(stream(), STRANGER, false, NOW + 5000).timeout.reason).toBe("The stream's time is up, so it cannot time out. Settle it instead.");
    expect(as(stream({ status: V3_STATUS.Paused }), STRANGER, false, NOW + 9000).timeout.reason).toBe("A paused stream cannot time out.");
  });
  test("every disabled button carries a non-empty reason, and every enabled one has none", () => {
    const states = [V3_STATUS.Proposed, V3_STATUS.Active, V3_STATUS.Paused, V3_STATUS.Completed, V3_STATUS.Reclaimed, V3_STATUS.Cancelled];
    for (const status of states) for (const party of [true, false]) for (const dt of [0, 200, 801, 5000]) {
      const a = as(stream({ status }), party ? AGENT_WALLET : STRANGER, party, NOW + dt);
      for (const c of Object.values(a)) expect(c.allowed ? c.reason === null : typeof c.reason === "string" && c.reason.length > 5).toBe(true);
    }
  });
});

describe("status note", () => {
  test("empty means no commitment; text is hashed with keccak256 after trimming", () => {
    expect(statusHashFor("")).toBe(zeroHash);
    expect(statusHashFor("   ")).toBe(zeroHash);
    expect(statusHashFor(" all good ")).toBe(keccak256(toBytes("all good")));
    expect(statusHashFor("x".repeat(500))).toBe(keccak256(toBytes("x".repeat(280))));
  });
});

describe("claiming a payout", () => {
  const fmt = (v: bigint) => (Number(v) / 1e6).toFixed(6);
  test("claim opens when the connected wallet has something credited", () => {
    const c = claimState({ account: AGENT_WALLET, payout: AGENT_WALLET, pendingConnected: 437_499n, pendingPayout: 437_499n, fmt });
    expect(c.check).toEqual({ allowed: true, reason: null });
    expect(c.connectedAmount).toBe(437_499n);
  });
  test("nothing credited: says when payouts appear", () => {
    const c = claimState({ account: AGENT_WALLET, payout: AGENT_WALLET, pendingConnected: 0n, pendingPayout: 0n, fmt });
    expect(c.check.allowed).toBe(false);
    expect(c.check.reason).toBe("Nothing to claim yet. Payouts appear after a stream is settled or reclaimed.");
  });
  test("USDC waits at a different payout address: it says which wallet must claim", () => {
    const c = claimState({ account: STRANGER, payout: AGENT_WALLET, pendingConnected: 0n, pendingPayout: 2_000_000n, fmt });
    expect(c.check.allowed).toBe(false);
    expect(c.check.reason).toBe("2.000000 USDC is waiting at the payout address 0x0000…00a1. Connect that wallet to claim.");
    expect(c.payoutAmount).toBe(2_000_000n);
  });
  test("no wallet and unread balances never claim", () => {
    expect(claimState({ account: undefined, payout: AGENT_WALLET, pendingConnected: undefined, pendingPayout: undefined, fmt }).check.reason).toBe("Connect a wallet to claim.");
    expect(claimState({ account: AGENT_WALLET, payout: undefined, pendingConnected: undefined, pendingPayout: undefined, fmt }).check.allowed).toBe(false);
  });
});

describe("the agent's streams from the passport view", () => {
  const row = (streamId: number, status: number): PassportRow => ({ streamId: BigInt(streamId), status } as PassportRow);
  test("open means Proposed, Active or Paused", () => {
    expect([0, 1, 2, 3, 4, 5].map(isOpenStatus)).toEqual([true, true, true, false, false, false]);
  });
  test("open streams keep the newest-first order; closed ones are trimmed to five", () => {
    const rows = [row(9, 3), row(8, 1), row(7, 0), row(6, 4), row(5, 5), row(4, 3), row(3, 3), row(2, 3), row(1, 2)];
    const { open, closed } = splitRows(rows);
    expect(open.map((r) => r.streamId)).toEqual([8n, 7n, 1n]);
    expect(closed.map((r) => r.streamId)).toEqual([9n, 6n, 5n, 4n, 3n]);
    expect(openStreamIds(rows)).toEqual([8n, 7n, 1n]);
  });
  test("a flood of proposals cannot make the detail read unbounded", () => {
    const spam = Array.from({ length: 200 }, (_, i) => row(500 - i, 0));
    expect(openStreamIds(spam)).toHaveLength(30);
    expect(openStreamIds(spam, 5)).toEqual([500n, 499n, 498n, 497n, 496n]);
  });
});

describe("agent-side contract errors in plain words", () => {
  test("too early, not timed out, nothing to claim", () => {
    expect(describeV3Error({ cause: { data: { errorName: "HeartbeatTooEarly" } } }).message).toBe("Too early for a heartbeat. Wait for the next heartbeat time.");
    expect(describeV3Error(new Error("reverted with StreamNotTimedOut()")).message).toBe("This stream has not timed out yet.");
    expect(describeV3Error(new Error("reverted: NoPayout")).message).toBe("There is nothing to claim for this wallet.");
  });
});
