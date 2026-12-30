import { describe, expect, test } from "bun:test";
import { decodeFunctionData, decodeFunctionResult, encodeEventTopics, encodeFunctionData, encodeFunctionResult, encodeAbiParameters, stringToHex, toFunctionSelector, type Log } from "viem";
import { registryV3Abi, streamV3Abi } from "../../src/v3/abi";
import {
  PLAIN_LIVENESS_BPS, V3_STATUS, activeElapsedSecs, agentNameFromBytes32, buildStreamParams, describeV3Error, fundedStreamId, funderActions,
  hasFinished, parseAgentInput, parseUsdcAmount, parseV3Stream, recentStreamIds, v3StatusLabel, type V3Stream,
} from "../../src/v3/write";

const CORE = "0x5289b8942fd8981fc85a6e56f09a1972307daf5c" as const;
const FUNDER = "0x00000000000000000000000000000000000000f1" as const;
const OTHER = "0x00000000000000000000000000000000000000f2" as const;
const NOW = 1_800_000_000;

// MOCK stream rows in the shape getStream decodes to.
const stream = (over: Partial<V3Stream> = {}): V3Stream => ({
  id: 7n, funder: FUNDER, agentId: 2n, payout: OTHER, totalAmount: 1_000_000n, durationSecs: 600n, mode: 2, status: V3_STATUS.Active,
  startTime: BigInt(NOW - 100), lastHeartbeat: BigInt(NOW - 100), earnedAmount: 0n, pausedAt: 0n, pausedDuration: 0n, livenessTotal: 1_000_000n, ratePerSecX18: 0n, heartbeatInterval: 1800n, gracePeriod: 1800n, ...over,
});

describe("ABI matches the compiler: function selectors from `forge inspect PulseStreamV3 / PulseRegistryV3 methodIdentifiers`", () => {
  const sel = (abi: readonly unknown[], name: string) => {
    const f = (abi as { type: string; name: string }[]).find((x) => x.type === "function" && x.name === name);
    return toFunctionSelector(f as never);
  };
  test("stream functions", () => {
    expect(sel(streamV3Abi, "proposeStream")).toBe("0x44c1607e");
    expect(sel(streamV3Abi, "pauseStream")).toBe("0x746ff13d");
    expect(sel(streamV3Abi, "unpauseStream")).toBe("0x2f3ef0e2");
    expect(sel(streamV3Abi, "settleStream")).toBe("0x367c8022");
    expect(sel(streamV3Abi, "getStream")).toBe("0x894e9a0d");
    expect(sel(streamV3Abi, "nextStreamId")).toBe("0x1e99d569");
  });
  test("registry functions", () => {
    expect(sel(registryV3Abi, "getAgentsByOwner")).toBe("0x1ab6f888");
    expect(sel(registryV3Abi, "getAgent")).toBe("0x2de5aaf7");
    expect(sel(registryV3Abi, "agentIdByName")).toBe("0x6546b1c5");
  });
});

describe("propose parameters (struct keyed by agentId)", () => {
  const ok = { agentId: 2n, amount: "1.00", durationSecs: 3600, mode: 2, usdcDecimals: 6 };
  test("a good input becomes the exact struct: plain stream, 10000 bps, no bond, USDC in 6 decimals", () => {
    const r = buildStreamParams(ok);
    expect(r).toEqual({ ok: true, value: { agentId: 2n, totalAmount: 1_000_000n, durationSecs: 3600n, mode: 2, livenessBps: PLAIN_LIVENESS_BPS, agentBond: 0n } });
    expect(PLAIN_LIVENESS_BPS).toBe(10_000);
  });
  test("the calldata is proposeStream((agentId,total,duration,mode,10000,0)) and decodes back to the same struct", () => {
    const r = buildStreamParams(ok);
    if (!r.ok) throw new Error("expected ok");
    const data = encodeFunctionData({ abi: streamV3Abi, functionName: "proposeStream", args: [r.value] });
    expect(data.startsWith("0x44c1607e")).toBe(true);
    const back = decodeFunctionData({ abi: streamV3Abi, data });
    expect(back.functionName).toBe("proposeStream");
    expect(back.args?.[0]).toEqual(r.value);
  });
  test("exactly 0.20 USDC is the smallest accepted amount", () => {
    expect(buildStreamParams({ ...ok, amount: "0.20" }).ok).toBe(true);
    const low = buildStreamParams({ ...ok, amount: "0.199999" });
    expect(low).toEqual({ ok: false, error: "Minimum stream amount is 0.20 USDC." });
  });
  test("no agent, bad amounts, bad durations and bad modes are sentences, never throws", () => {
    expect(buildStreamParams({ ...ok, agentId: null }).ok).toBe(false);
    expect(buildStreamParams({ ...ok, agentId: 0n }).ok).toBe(false);
    for (const amount of ["", "abc", "-1", "0", "1e3", "1.1234567"]) expect(buildStreamParams({ ...ok, amount }).ok).toBe(false);
    for (const durationSecs of [0, -5, 59, 1.5, Number.NaN, 366 * 86_400]) expect(buildStreamParams({ ...ok, durationSecs }).ok).toBe(false);
    expect(buildStreamParams({ ...ok, durationSecs: 60 }).ok).toBe(true);
    expect(buildStreamParams({ ...ok, durationSecs: 365 * 86_400 }).ok).toBe(true);
    for (const mode of [0, 4, 1.5, -1]) expect(buildStreamParams({ ...ok, mode }).ok).toBe(false);
  });
  test("parseUsdcAmount: exact base units, at most the token's decimals", () => {
    expect(parseUsdcAmount("5", 6)).toBe(5_000_000n);
    expect(parseUsdcAmount("0.000001", 6)).toBe(1n);
    expect(parseUsdcAmount(".5", 6)).toBe(500_000n);
    expect(parseUsdcAmount("5.", 6)).toBe(5_000_000n);
    expect(parseUsdcAmount("0.0000001", 6)).toBeNull();
    expect(parseUsdcAmount(" 2.50 ", 6)).toBe(2_500_000n);
    expect(parseUsdcAmount("1,5", 6)).toBeNull();
  });
});

describe("agent input", () => {
  test("a number is a V3 agent ID, an address is an owner, anything else is nothing", () => {
    expect(parseAgentInput("2")).toEqual({ kind: "id", id: 2n });
    expect(parseAgentInput(" 15 ")).toEqual({ kind: "id", id: 15n });
    expect(parseAgentInput(FUNDER)).toEqual({ kind: "owner", address: FUNDER });
    for (const bad of ["", "0", "-3", "1.5", "0x1234", "agent", "99999999999999999999"]) expect(parseAgentInput(bad)).toEqual({ kind: "none" });
  });
  test("a bytes32 name loses its zero padding", () => {
    expect(agentNameFromBytes32(stringToHex("pulserank-demo", { size: 32 }))).toBe("pulserank-demo");
    expect(agentNameFromBytes32(stringToHex("", { size: 32 }))).toBe("(unnamed)");
  });
});

describe("reading a stream", () => {
  test("getStream's result round-trips through the ABI into the fields the screen uses", () => {
    const full = {
      funder: FUNDER, agentId: 2n, payout: OTHER, totalAmount: 1_000_000n, durationSecs: 600n, mode: 2, livenessBps: 10_000, agentBond: 0n,
      livenessTotal: 1_000_000n, milestoneTotal: 0n, ratePerSecX18: 5n, startTime: 100n, lastHeartbeat: 100n, earnedAmount: 0n, pausedAt: 0n,
      pausedDuration: 0n, heartbeatInterval: 1800n, gracePeriod: 1800n, taskId: 0n, status: 1, policyId: 1n, penaltyBps: 0, keeperBountyBps: 0,
      keeperFixedFee: 0n, scoreModule: OTHER, taskModule: OTHER, disputeModule: OTHER, receiptModule: OTHER, scoreVersion: 1n, taskVersion: 1n,
      disputeVersion: 0n, receiptVersion: 1n, treasury: "0x0000000000000000000000000000000000000000",
    } as const;
    const data = encodeFunctionResult({ abi: streamV3Abi, functionName: "getStream", result: full });
    // what viem hands the app after reading getStream: decode the encoded result with the same ABI
    const decodedResult = decodeFunctionResult({ abi: streamV3Abi, functionName: "getStream", data });
    const s = parseV3Stream(7n, decodedResult);
    expect(s).toMatchObject({ id: 7n, funder: FUNDER, agentId: 2n, totalAmount: 1_000_000n, durationSecs: 600n, mode: 2, status: 1, startTime: 100n });
  });
  test("anything that is not a stream is null", () => {
    expect(parseV3Stream(1n, null)).toBeNull();
    expect(parseV3Stream(1n, [])).toBeNull();
    expect(parseV3Stream(1n, { funder: "nope" })).toBeNull();
    expect(parseV3Stream(1n, { ...stream(), funder: 5 })).toBeNull();
    expect(parseV3Stream(1n, { ...stream(), totalAmount: 5 })).toBeNull();
  });
  test("status labels follow the contract's enum", () => {
    expect([0, 1, 2, 3, 4, 5].map(v3StatusLabel)).toEqual(["Proposed", "Active", "Paused", "Completed", "Reclaimed", "Cancelled"]);
    expect(v3StatusLabel(9)).toBe("Unknown (9)");
  });
  test("recentStreamIds: newest first, ids start at 1, bounded", () => {
    expect(recentStreamIds(1n, 50)).toEqual([]);
    expect(recentStreamIds(4n, 50)).toEqual([3n, 2n, 1n]);
    expect(recentStreamIds(200n, 3)).toEqual([199n, 198n, 197n]);
  });
});

describe("pause, unpause and settle follow the contract's rules", () => {
  const as = (s: V3Stream, account: string | undefined, extra: { isAgentParty?: boolean; nowSec?: number } = {}) => funderActions(s, { account, nowSec: NOW, ...extra });

  test("elapsed time: counted from the start, minus paused time, capped at the duration", () => {
    expect(activeElapsedSecs(stream(), NOW)).toBe(100n);
    expect(activeElapsedSecs(stream({ pausedDuration: 30n }), NOW)).toBe(70n);
    expect(activeElapsedSecs(stream(), NOW + 10_000)).toBe(600n);
    expect(activeElapsedSecs(stream({ status: V3_STATUS.Proposed, startTime: 0n }), NOW)).toBe(0n);
    // a paused stream stops counting at the moment it was paused
    expect(activeElapsedSecs(stream({ status: V3_STATUS.Paused, pausedAt: BigInt(NOW - 40) }), NOW + 5_000)).toBe(60n);
    expect(hasFinished(stream(), NOW)).toBe(false);
    expect(hasFinished(stream(), NOW + 500)).toBe(true);
  });
  test("an Active running stream: the funder can pause and settle, not resume", () => {
    const a = as(stream(), FUNDER);
    expect(a.pause.allowed).toBe(true);
    expect(a.settle.allowed).toBe(true);
    expect(a.unpause).toEqual({ allowed: false, reason: "Only a Paused stream can be resumed." });
  });
  test("a Paused stream: the funder can resume; settle says to resume first", () => {
    const s = stream({ status: V3_STATUS.Paused, pausedAt: BigInt(NOW - 20) });
    const a = as(s, FUNDER);
    expect(a.unpause.allowed).toBe(true);
    expect(a.pause).toEqual({ allowed: false, reason: "Already paused." });
    expect(a.settle.allowed).toBe(false);
    expect(a.settle.reason).toContain("Resume the stream first");
  });
  test("a stranger can do nothing to a running stream; pause and resume are funder-only even afterwards", () => {
    const a = as(stream(), OTHER);
    expect(a.pause).toEqual({ allowed: false, reason: "Only the funder can pause." });
    expect(a.unpause.allowed).toBe(false);
    expect(a.settle.allowed).toBe(false);
    expect(as(stream(), undefined).pause.allowed).toBe(false);
  });
  test("the agent's owner or operator may settle early; a stranger may not", () => {
    expect(as(stream(), OTHER, { isAgentParty: true }).settle.allowed).toBe(true);
    expect(as(stream(), OTHER, { isAgentParty: false }).settle.allowed).toBe(false);
  });
  test("once the full time has passed anyone may settle, and pausing is closed", () => {
    const late = stream({ startTime: BigInt(NOW - 700) });
    const a = as(late, OTHER);
    expect(a.settle.allowed).toBe(true);
    const f = as(late, FUNDER);
    expect(f.pause).toEqual({ allowed: false, reason: "The stream has run its full time. Settle it instead." });
    expect(f.settle.allowed).toBe(true);
  });
  test("a stream the agent has not accepted cannot be settled; closed streams offer nothing", () => {
    expect(as(stream({ status: V3_STATUS.Proposed, startTime: 0n }), FUNDER).settle.reason).toBe("The agent has not accepted yet.");
    for (const status of [V3_STATUS.Completed, V3_STATUS.Reclaimed, V3_STATUS.Cancelled]) {
      const a = as(stream({ status }), FUNDER);
      expect([a.pause.allowed, a.unpause.allowed, a.settle.allowed]).toEqual([false, false, false]);
    }
    expect(as(stream({ status: V3_STATUS.Completed }), FUNDER).settle.reason).toBe("This stream is already closed.");
  });
  test("account comparison ignores address case", () => {
    expect(as(stream(), FUNDER.toUpperCase().replace("0X", "0x")).pause.allowed).toBe(true);
  });
  test("the calldata for each action is the right selector with the stream id", () => {
    for (const [fn, selector] of [["pauseStream", "0x746ff13d"], ["unpauseStream", "0x2f3ef0e2"], ["settleStream", "0x367c8022"]] as const) {
      const data = encodeFunctionData({ abi: streamV3Abi, functionName: fn, args: [7n] });
      expect(data.startsWith(selector)).toBe(true);
      expect(decodeFunctionData({ abi: streamV3Abi, data }).args).toEqual([7n]);
    }
  });
});

describe("errors in plain words", () => {
  test("a wallet rejection is not a failure", () => {
    expect(describeV3Error({ name: "UserRejectedRequestError", message: "User rejected the request." })).toEqual({ kind: "rejected", message: "Cancelled in your wallet." });
    expect(describeV3Error({ code: 4001 }).kind).toBe("rejected");
    expect(describeV3Error({ message: "x", cause: { code: 4001 } }).kind).toBe("rejected");
  });
  test("known contract errors, from the decoded name or from the message", () => {
    expect(describeV3Error({ message: "reverted", cause: { data: { errorName: "AgentInactive" } } })).toEqual({ kind: "failed", message: "That agent is deactivated and cannot receive streams." });
    expect(describeV3Error(new Error('The contract function "pauseStream" reverted with the following signature: WrongStatus()')).message).toContain("not in a state that allows that action");
    expect(describeV3Error({ shortMessage: "reverted with AmountTooLow" }).message).toContain("below the minimum");
    expect(describeV3Error({ shortMessage: "execution reverted: IntakePaused" }).message).toBe("New streams are paused on this deployment.");
  });
  test("insufficient funds, unknown errors and long text are tamed", () => {
    expect(describeV3Error(new Error("insufficient funds for gas")).message).toContain("Not enough balance");
    expect(describeV3Error(new Error("boom\nstack line")).message).toBe("boom");
    expect(describeV3Error("weird").message).toBe("Something went wrong.");
    expect(describeV3Error(new Error("x".repeat(400))).message.length).toBeLessThanOrEqual(160);
  });
});

describe("the new stream id comes from the funding receipt log of the core", () => {
  const log = (address: string, streamId: bigint): Log => ({
    address: address as `0x${string}`, blockHash: null, blockNumber: null, data: encodeAbiParameters(
      [{ type: "address" }, { type: "uint256" }, { type: "address" }, { type: "address" }, { type: "uint256" }, { type: "uint64" }, { type: "uint8" }, { type: "uint256" }, { type: "uint256" }, { type: "uint16" }, { type: "uint256" }, { type: "uint256" }],
      [FUNDER, 2n, OTHER, OTHER, 1_000_000n, 600n, 2, 0n, 1n, 0, 0n, BigInt(NOW)],
    ),
    logIndex: 0, transactionHash: null, transactionIndex: null, removed: false,
    topics: encodeEventTopics({ abi: streamV3Abi, eventName: "StreamFundingReceipt", args: { streamId } }) as [`0x${string}`],
  });
  test("reads the id; a same-shaped log from another contract is ignored", () => {
    expect(fundedStreamId([log(CORE, 12n)], CORE)).toBe(12n);
    expect(fundedStreamId([log(OTHER, 99n), log(CORE, 12n)], CORE)).toBe(12n);
    expect(fundedStreamId([log(OTHER, 99n)], CORE)).toBeNull();
    expect(fundedStreamId([], CORE)).toBeNull();
  });
});
