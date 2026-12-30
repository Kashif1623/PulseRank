import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { decodeFunctionData, encodeAbiParameters, getAddress, encodeEventTopics, encodeFunctionData, toFunctionSelector, zeroAddress, zeroHash, type Log } from "viem";
import { registryV3Abi } from "../../src/v3/abi";
import { V3_NAME_PATTERN, buildRegistration, nameToBytes32, parseUsdcAllowZero, profileUriError, registeredAgentId, v3NameError } from "../../src/v3/registration";
import { describeV3Error } from "../../src/v3/write";

const OWNER = "0x00000000000000000000000000000000000000a1" as const;
const OTHER = "0x00000000000000000000000000000000000000b2" as const;
const REGISTRY = "0xc2262ef8c90ed4a6b104b4c8fd1ad00f8c4e8ec7" as const;
const base = { owner: OWNER, name: "phone-test-1", profileURI: "", minDailyRate: "0", payout: "", operator: "", usdcDecimals: 6 };

describe("registry ABI matches the compiler (forge inspect methodIdentifiers)", () => {
  const sel = (name: string) => toFunctionSelector((registryV3Abi as readonly { type: string; name: string }[]).find((x) => x.type === "function" && x.name === name) as never);
  test("registration functions", () => {
    expect(sel("registerAgent")).toBe("0xc18fd830");
    expect(sel("registerAgentWithSig")).toBe("0xf28dbbd2");
    expect(sel("isValidCardSignature")).toBe("0x19803943");
    expect(sel("addOperator")).toBe("0x7d46a713");
  });
  test("the contract's custom errors for registration are in the ABI", () => {
    const names = (registryV3Abi as readonly { type: string; name?: string }[]).filter((x) => x.type === "error").map((x) => x.name);
    for (const n of ["InvalidName", "NameTaken", "NonceUsed", "InvalidSignature", "SignatureExpired", "InvalidOperator", "OperatorLimit", "NotAgentOwner"]) expect(names).toContain(n);
  });
});

describe("names follow PulseRegistryV3.isValidName", () => {
  // The contract: bytes of a-z, 0-9, '.', '_', '-'; zero padding only at the end; at least 3 characters (32 bytes max).
  const source = readFileSync("contracts/v3/PulseRegistryV3.sol", "utf8");
  test("the contract source still has the rules this pattern copies", () => {
    expect(source).toContain("(c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c == 46 || c == 95 || c == 45");
    expect(source).toContain("return length >= 3;");
  });
  test("good names", () => {
    for (const n of ["abc", "my-agent", "agent_2", "a.b.c", "x".repeat(32), "0-9", "phone-test-1"]) expect(v3NameError(n)).toBeNull();
  });
  test("bad names: too short or long, capitals, spaces, symbols", () => {
    for (const n of ["", "ab", "x".repeat(33), "Agent", "my agent", "agent!", "agent/1", "ünïcode", "tab\t"]) expect(v3NameError(n)).not.toBeNull();
    expect(V3_NAME_PATTERN.test("abc")).toBe(true);
  });
  test("the stored name is ASCII right-padded with zero bytes to 32 bytes", () => {
    expect(nameToBytes32("abc")).toBe(`0x616263${"00".repeat(29)}`);
    expect(nameToBytes32("x".repeat(32))).toBe(`0x${"78".repeat(32)}`);
  });
});

describe("form fields", () => {
  test("profile link is optional, https or ipfs, no spaces, bounded", () => {
    for (const ok of ["", "  ", "https://example.com/agent.json", "ipfs://bafy123", "HTTPS://Example.com"]) expect(profileUriError(ok)).toBeNull();
    for (const bad of ["http://example.com", "example.com", "https://a b", "ftp://x", `https://${"a".repeat(300)}`]) expect(profileUriError(bad)).not.toBeNull();
  });
  test("the rate allows zero and up to the token's decimals", () => {
    expect(parseUsdcAllowZero("0", 6)).toBe(0n);
    expect(parseUsdcAllowZero("1.5", 6)).toBe(1_500_000n);
    expect(parseUsdcAllowZero("0.000001", 6)).toBe(1n);
    for (const bad of ["", "-1", "1e3", "1.1234567", "abc", ".5", "1,5"]) expect(parseUsdcAllowZero(bad, 6)).toBeNull();
  });
});

describe("buildRegistration", () => {
  test("a minimal form: payout defaults to the owner, no operator, zero profile hash", () => {
    const r = buildRegistration(base);
    expect(r).toEqual({ ok: true, value: { name: nameToBytes32("phone-test-1"), uri: "", profileHash: zeroHash, minDailyRate: 0n, payout: OWNER, operator: null } });
  });
  test("a full form keeps the payout, operator and rate", () => {
    const r = buildRegistration({ ...base, profileURI: " https://example.com/a.json ", minDailyRate: "2.5", payout: OTHER, operator: "0x00000000000000000000000000000000000000c3" });
    expect(r.ok && r.value).toMatchObject({ uri: "https://example.com/a.json", minDailyRate: 2_500_000n, payout: OTHER, operator: "0x00000000000000000000000000000000000000c3" });
  });
  test("the arguments encode to registerAgent(name, uri, hash, rate, payout) and decode back", () => {
    const r = buildRegistration({ ...base, minDailyRate: "1" });
    if (!r.ok) throw new Error("expected ok");
    const args = [r.value.name, r.value.uri, r.value.profileHash, r.value.minDailyRate, r.value.payout] as const;
    const data = encodeFunctionData({ abi: registryV3Abi, functionName: "registerAgent", args });
    expect(data.startsWith("0xc18fd830")).toBe(true);
    expect(decodeFunctionData({ abi: registryV3Abi, data }).args).toEqual([args[0], args[1], args[2], args[3], getAddress(args[4])]);
  });
  test("every mistake is a sentence, never a throw", () => {
    expect(buildRegistration({ ...base, owner: undefined })).toEqual({ ok: false, error: "Connect the wallet that will own the agent." });
    expect(buildRegistration({ ...base, name: "Ab" }).ok).toBe(false);
    expect(buildRegistration({ ...base, profileURI: "http://x" }).ok).toBe(false);
    expect(buildRegistration({ ...base, minDailyRate: "-1" }).ok).toBe(false);
    expect(buildRegistration({ ...base, payout: "0x123" }).ok).toBe(false);
    expect(buildRegistration({ ...base, payout: zeroAddress }).ok).toBe(false);
    expect(buildRegistration({ ...base, operator: "nope" }).ok).toBe(false);
    expect(buildRegistration({ ...base, operator: zeroAddress }).ok).toBe(false);
    expect(buildRegistration({ ...base, operator: OWNER.toUpperCase().replace("0X", "0x") })).toEqual({ ok: false, error: "The owner already has full access, so it does not need to be an operator." });
  });
});

describe("the new agent id comes from the registry's AgentRegistered log", () => {
  const log = (address: string, agentId: bigint): Log => ({
    address: address as `0x${string}`, blockHash: null, blockNumber: null, logIndex: 0, transactionHash: null, transactionIndex: null, removed: false,
    topics: encodeEventTopics({ abi: registryV3Abi, eventName: "AgentRegistered", args: { agentId, owner: OWNER, name: nameToBytes32("abc") } }) as [`0x${string}`],
    data: encodeAbiParameters([{ type: "address" }, { type: "string" }, { type: "bytes32" }, { type: "uint256" }], [OWNER, "", zeroHash, 0n]),
  });
  test("reads the id, ignores logs from other contracts", () => {
    expect(registeredAgentId([log(REGISTRY, 4n)], REGISTRY)).toBe(4n);
    expect(registeredAgentId([log(OTHER, 99n), log(REGISTRY, 4n)], REGISTRY)).toBe(4n);
    expect(registeredAgentId([log(OTHER, 99n)], REGISTRY)).toBeNull();
    expect(registeredAgentId([], REGISTRY)).toBeNull();
  });
});

describe("registration errors in plain words", () => {
  test("name taken, bad signature, expired card, used card, operator problems", () => {
    expect(describeV3Error({ cause: { data: { errorName: "NameTaken" } } }).message).toContain("already taken");
    expect(describeV3Error(new Error("reverted with InvalidSignature()")).message).toBe("The card's signature does not match its owner.");
    expect(describeV3Error(new Error("SignatureExpired")).message).toContain("expired");
    expect(describeV3Error(new Error("NonceUsed")).message).toContain("already used");
    expect(describeV3Error(new Error("OperatorLimit")).message).toContain("maximum number of operators");
    expect(describeV3Error(new Error("InvalidOperator")).message).toContain("already an operator");
    expect(describeV3Error(new Error("InvalidName")).message).toContain("3 to 32");
  });
});
