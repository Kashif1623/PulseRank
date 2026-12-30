import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { decodeFunctionData, encodeFunctionData, getAddress, hashTypedData, keccak256, toBytes, verifyTypedData, zeroAddress, zeroHash } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { CARD_DOMAIN, CARD_TYPES, CARD_VERSION, REGISTRY_ADDRESS, decodeCard, encodeCardLink, nameBytes32, toMessage, type SignedAgentCard } from "../../src/agentCard";
import { parseOpenInput } from "../../src/agentLink";
import { registryV3Abi } from "../../src/v3/abi";
import {
  CARD3_TYPES, CARD3_VERSION, buildCard3, card3Domain, card3Expired, decodeAnyCard, decodeCard3, encodeCardLink3, toMessage3, verifyCard3, type AgentCardWire3, type SignedAgentCard3,
} from "../../src/v3/card3";
import { v3Deployment } from "../../src/v3/deployments";

const arc = v3Deployment(5042002)!;
const base = v3Deployment(84532)!;
const OP = "0x00000000000000000000000000000000000000c3" as const;
const NONCE = `0x${"ab".repeat(32)}` as const;
const NOW = 1_800_000_000;

// Test-only throwaway key, generated fresh on every run; it is never written anywhere.
const account = privateKeyToAccount(generatePrivateKey());

const form = { owner: account.address, chainId: 5042002, name: "phone-test-1", profileURI: "https://example.com/a.json", minDailyRate: "1.5", payout: "", operator: "", validDays: "7", usdcDecimals: 6, nowSec: NOW, nonce: NONCE } as const;

async function signed3(over: Partial<AgentCardWire3> = {}): Promise<SignedAgentCard3> {
  const built = buildCard3(form);
  if (!built.ok) throw new Error(built.error);
  const card = { ...built.value, ...over };
  const signature = await account.signTypedData({ domain: card3Domain(card.chainId, arc.registry), types: CARD3_TYPES, primaryType: "AgentCard", message: toMessage3(card) });
  return { card, signature };
}

async function signed2(): Promise<SignedAgentCard> {
  const card = { owner: account.address, name: "Sentinel", profileURI: "https://example.com/agent", minDailyRate: "1000000", expiry: "4102444800", nonce: NONCE } as const;
  const signature = await account.signTypedData({ domain: CARD_DOMAIN, types: CARD_TYPES, primaryType: "AgentCard", message: toMessage(card) });
  return { card, signature };
}

describe("the V3 typed data is the registry's: nine fields in the contract's order", () => {
  const source = readFileSync("contracts/v3/PulseRegistryV3.sol", "utf8");
  test("the type string equals the contract's AGENT_CARD_TYPEHASH input", () => {
    const m = /AGENT_CARD_TYPEHASH = keccak256\(\s*"([^"]+)"/.exec(source);
    expect(m).not.toBeNull();
    const ours = `AgentCard(${CARD3_TYPES.AgentCard.map((f) => `${f.type} ${f.name}`).join(",")})`;
    expect(ours).toBe(m![1]);
    expect(CARD3_TYPES.AgentCard).toHaveLength(9);
  });
  test("the signing domain is name PulseRank AgentCard, version 1, the network's id and its registry", () => {
    expect(source).toContain('EIP712("PulseRank AgentCard", "1")');
    expect(card3Domain(5042002, arc.registry)).toEqual({ name: "PulseRank AgentCard", version: "1", chainId: 5042002, verifyingContract: arc.registry });
  });
  test("registerAgentWithSig(card, sig) calldata round-trips the exact struct", async () => {
    const s = await signed3();
    const data = encodeFunctionData({ abi: registryV3Abi, functionName: "registerAgentWithSig", args: [toMessage3(s.card), s.signature] });
    expect(data.startsWith("0xf28dbbd2")).toBe(true);
    const back = decodeFunctionData({ abi: registryV3Abi, data }).args as readonly [Record<string, unknown>, string];
    expect(back[0]).toMatchObject({ name: toMessage3(s.card).name, minDailyRate: 1_500_000n, expiry: BigInt(NOW + 7 * 86_400), nonce: NONCE });
    expect(back[1]).toBe(s.signature);
  });
});

describe("building a card", () => {
  test("a good form: payout defaults to the owner, no operator is the zero address, expiry is days from now", () => {
    const r = buildCard3(form);
    expect(r).toEqual({ ok: true, value: {
      chainId: 5042002, owner: account.address, name: "phone-test-1", profileURI: "https://example.com/a.json", profileHash: zeroHash, minDailyRate: "1500000",
      payout: account.address, operator: zeroAddress, expiry: String(NOW + 7 * 86_400), nonce: NONCE,
    } });
  });
  test("an operator and a payout address are carried into the card", () => {
    const r = buildCard3({ ...form, operator: OP, payout: "0x00000000000000000000000000000000000000b2" });
    expect(r.ok && r.value.operator).toBe(OP);
    expect(r.ok && r.value.payout).toBe("0x00000000000000000000000000000000000000b2");
  });
  test("the same rules as registration, plus a validity of 1 to 365 days", () => {
    expect(buildCard3({ ...form, name: "Bad Name" }).ok).toBe(false);
    expect(buildCard3({ ...form, owner: undefined }).ok).toBe(false);
    for (const validDays of ["0", "366", "1.5", "abc", ""]) expect(buildCard3({ ...form, validDays }).ok).toBe(false);
    for (const validDays of ["1", "365"]) expect(buildCard3({ ...form, validDays }).ok).toBe(true);
  });
  test("expiry check", () => {
    const r = buildCard3(form);
    if (!r.ok) throw new Error("ok");
    expect(card3Expired(r.value, NOW)).toBe(false);
    expect(card3Expired(r.value, NOW + 7 * 86_400)).toBe(false);
    expect(card3Expired(r.value, NOW + 7 * 86_400 + 1)).toBe(true);
  });
});

describe("signature checks", () => {
  test("a card signed with the V3 typed data verifies for its own network", async () => {
    expect(await verifyCard3(await signed3(), arc)).toBe(true);
  });
  test("it does not verify on another network or against another registry", async () => {
    const s = await signed3();
    expect(await verifyCard3(s, base)).toBe(false);
    expect(await verifyCard3({ ...s, card: { ...s.card, chainId: 84532 } }, base)).toBe(false);
  });
  test("changing any signed field breaks it", async () => {
    const s = await signed3();
    for (const change of [{ name: "phone-test-2" }, { payout: OP }, { operator: OP }, { minDailyRate: "9" }, { expiry: String(NOW + 1) }, { profileURI: "https://evil.example" }] as Partial<AgentCardWire3>[]) {
      expect(await verifyCard3({ ...s, card: { ...s.card, ...change } }, arc)).toBe(false);
    }
  });
  test("another wallet's signature does not verify", async () => {
    const other = privateKeyToAccount(generatePrivateKey());
    const s = await signed3();
    const forged = await other.signTypedData({ domain: card3Domain(5042002, arc.registry), types: CARD3_TYPES, primaryType: "AgentCard", message: toMessage3(s.card) });
    expect(await verifyCard3({ ...s, signature: forged }, arc)).toBe(false);
  });
  test("the digest depends on the registry address (same card, other registry, other hash)", async () => {
    const s = await signed3();
    const h = (registry: `0x${string}`) => hashTypedData({ domain: card3Domain(5042002, registry), types: CARD3_TYPES, primaryType: "AgentCard", message: toMessage3(s.card) });
    expect(h(arc.registry)).not.toBe(h(base.registry));
  });
});

describe("V2 cards already shared keep verifying and keep opening", () => {
  test("the V2 domain, version and registry are exactly what shared cards were signed with", () => {
    expect(CARD_DOMAIN).toEqual({ name: "PulseRank AgentCard", version: "1", chainId: 5042, verifyingContract: "0x43d74ECe631598746E137CC43a81dFE5C8565aD1" });
    expect(REGISTRY_ADDRESS).toBe("0x43d74ECe631598746E137CC43a81dFE5C8565aD1");
    expect(CARD_VERSION).toBe(1);
    expect(CARD_TYPES.AgentCard.map((f) => f.name)).toEqual(["owner", "name", "profileURI", "minDailyRate", "expiry", "nonce"]);
  });
  test("a V2 card signed with the V2 typed data verifies as before", async () => {
    const s = await signed2();
    expect(await verifyTypedData({ address: s.card.owner, domain: CARD_DOMAIN, types: CARD_TYPES, primaryType: "AgentCard", message: toMessage(s.card), signature: s.signature })).toBe(true);
  });
  test("a V2 link decodes with the old decoder, unchanged, and the new scanner reads it as V2", async () => {
    const link = encodeCardLink(await signed2());
    expect(link).toContain("/#/a/");
    expect(decodeCard(link)?.card.name).toBe("Sentinel");
    const any = decodeAnyCard(link);
    expect(any?.version).toBe("v2");
    expect(decodeCard3(link)).toBeNull();                     // a V2 payload is never read as V3
    const open = parseOpenInput(link);
    expect(open.kind).toBe("card");
  });
  test("a V2 card does not verify as a V3 card, and a V3 card does not verify as a V2 card", async () => {
    const v2 = await signed2();
    const fake3: SignedAgentCard3 = { card: { chainId: 5042002, owner: v2.card.owner, name: "sentinel", profileURI: v2.card.profileURI, profileHash: zeroHash, minDailyRate: v2.card.minDailyRate, payout: v2.card.owner, operator: zeroAddress, expiry: v2.card.expiry, nonce: v2.card.nonce }, signature: v2.signature };
    expect(await verifyCard3(fake3, arc)).toBe(false);
    const s3 = await signed3();
    const asV2 = { owner: s3.card.owner, name: s3.card.name, profileURI: s3.card.profileURI, minDailyRate: s3.card.minDailyRate, expiry: s3.card.expiry, nonce: s3.card.nonce };
    expect(await verifyTypedData({ address: s3.card.owner, domain: CARD_DOMAIN, types: CARD_TYPES, primaryType: "AgentCard", message: toMessage(asV2), signature: s3.signature })).toBe(false);
  });
  test("V2 helpers are untouched: name encoding is still stringToHex size 32", () => {
    expect(nameBytes32("Sentinel")).toBe(`0x53656e74696e656c${"00".repeat(24)}`);
  });
});

describe("V3 links", () => {
  test("encode then decode returns the same card; the payload version is 2", async () => {
    const s = await signed3();
    const link = encodeCardLink3(s);
    expect(link).toContain("/#/a/");
    expect(decodeCard3(link)).toEqual(s);
    const payload = JSON.parse(Buffer.from(/\/a\/([\w-]+)/.exec(link)![1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString());
    expect(payload.v).toBe(CARD3_VERSION);
    expect(CARD3_VERSION).not.toBe(CARD_VERSION);
  });
  test("a V3 link is not read by the V2 decoder, and the scanner knows it is V3", async () => {
    const link = encodeCardLink3(await signed3());
    expect(decodeCard(link)).toBeNull();                      // the V2 code path is not affected
    expect(decodeAnyCard(link)?.version).toBe("v3");
    const open = parseOpenInput(link);
    expect(open.kind).toBe("card3");
  });
  test("works from a bare hash, the bare payload, or with surrounding spaces", async () => {
    const link = encodeCardLink3(await signed3());
    const payload = /\/a\/([\w-]+)/.exec(link)![1];
    expect(decodeCard3(`#/a/${payload}`)?.card.name).toBe("phone-test-1");
    expect(decodeCard3(payload)?.card.name).toBe("phone-test-1");
    expect(decodeCard3(`  ${link}  `)?.card.name).toBe("phone-test-1");
  });
  test("garbage and broken cards are null, not exceptions", async () => {
    const s = await signed3();
    const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
    for (const bad of ["", "nonsense", "#/a/xx", enc({ v: 2 }), enc({ v: 3, c: s.card, s: s.signature }), enc({ v: 2, c: { ...s.card, owner: "0x1" }, s: s.signature }),
      enc({ v: 2, c: { ...s.card, chainId: 0 }, s: s.signature }), enc({ v: 2, c: { ...s.card, nonce: "0x12" }, s: s.signature }), enc({ v: 2, c: { ...s.card, name: "" }, s: s.signature }),
      enc({ v: 2, c: { ...s.card, profileURI: "x".repeat(501) }, s: s.signature }), enc({ v: 2, c: { ...s.card, minDailyRate: "-1" }, s: s.signature }), enc({ v: 2, c: s.card, s: "nothex" })]) {
      expect(decodeCard3(bad)).toBeNull();
      expect(decodeAnyCard(bad)).toBeNull();
    }
  });
  test("passport links still open the passport, and junk is still an error", () => {
    expect(parseOpenInput("/agent/84532/2", { knownChain: (id) => id === 84532 }).kind).toBe("passport");
    expect(parseOpenInput("hello").kind).toBe("error");
    expect(parseOpenInput("").kind).toBe("error");
  });
  test("the card's text name is stored padded the way the contract hashes it", async () => {
    const s = await signed3();
    expect(toMessage3(s.card).name).toBe(`0x${Buffer.from("phone-test-1").toString("hex").padEnd(64, "0")}`);
    expect(getAddress(toMessage3(s.card).owner)).toBe(account.address);
    expect(keccak256(toBytes(s.card.profileURI))).toMatch(/^0x[0-9a-f]{64}$/);
  });
});
