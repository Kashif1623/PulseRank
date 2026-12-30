/**
 * The V3 Agent Card: an owner-signed EIP-712 message (nine fields) that PulseRegistryV3.registerAgentWithSig accepts
 * from anyone. It is bound to one network's registry by the signing domain, so a card signed for Base Sepolia cannot
 * register an agent on Arc Testnet. V2 cards (six fields, chain 5042, V2 registry) are a different thing: they keep
 * their own code in src/agentCard.ts and are never touched here. The link formats differ by the version number in the
 * payload (v: 1 for V2, v: 2 for V3), so each decoder rejects the other's payload.
 */
import { verifyTypedData, zeroAddress, zeroHash, type Address, type Hex } from "viem";
import { CARD_BASE_URL, decodeCard, fromBase64Url, toBase64Url, type SignedAgentCard } from "../agentCard";
import type { V3Deployment } from "./deployments";
import { MAX_CARD_DAYS, buildRegistration, nameToBytes32, type RegisterArgs } from "./registration";
import type { Built } from "./write";

export const CARD3_VERSION = 2;

export const CARD3_TYPES = {
  AgentCard: [
    { name: "owner", type: "address" },
    { name: "name", type: "bytes32" },
    { name: "profileURI", type: "string" },
    { name: "profileHash", type: "bytes32" },
    { name: "minDailyRate", type: "uint256" },
    { name: "payout", type: "address" },
    { name: "operator", type: "address" },
    { name: "expiry", type: "uint64" },
    { name: "nonce", type: "bytes32" },
  ],
} as const;

/** The signing domain of one network's registry (name and version match PulseRegistryV3's EIP712 constructor). */
export function card3Domain(chainId: number, registry: Address) {
  return { name: "PulseRank AgentCard", version: "1", chainId, verifyingContract: registry } as const;
}

/** The card as it travels in the link: text name, numbers as strings, and the network it was signed for. */
export interface AgentCardWire3 {
  chainId: number;
  owner: Address;
  name: string;
  profileURI: string;
  profileHash: Hex;
  minDailyRate: string;
  payout: Address;
  operator: Address;
  expiry: string;
  nonce: Hex;
}
export interface SignedAgentCard3 { card: AgentCardWire3; signature: Hex }

export interface AgentCardMessage3 {
  owner: Address; name: Hex; profileURI: string; profileHash: Hex; minDailyRate: bigint; payout: Address; operator: Address; expiry: bigint; nonce: Hex;
}

/** The exact struct the contract and the signature use (bytes32 name, bigint numbers). */
export function toMessage3(c: AgentCardWire3): AgentCardMessage3 {
  return {
    owner: c.owner, name: nameToBytes32(c.name), profileURI: c.profileURI, profileHash: c.profileHash, minDailyRate: BigInt(c.minDailyRate),
    payout: c.payout, operator: c.operator, expiry: BigInt(c.expiry), nonce: c.nonce,
  };
}

export interface CardForm {
  owner: Address | undefined;
  chainId: number;
  name: string;
  profileURI: string;
  minDailyRate: string;
  payout: string;
  operator: string;
  validDays: string;
  usdcDecimals: number;
  nowSec: number;
  nonce: Hex;
}

/** Validates the form with the same rules as direct registration and fills in the expiry. */
export function buildCard3(f: CardForm): Built<AgentCardWire3> {
  const days = Number(f.validDays);
  if (!Number.isInteger(days) || days < 1 || days > MAX_CARD_DAYS) return { ok: false, error: `The card can be valid for 1 to ${MAX_CARD_DAYS} days.` };
  const reg = buildRegistration({ owner: f.owner, name: f.name, profileURI: f.profileURI, minDailyRate: f.minDailyRate, payout: f.payout, operator: f.operator, usdcDecimals: f.usdcDecimals });
  if (!reg.ok) return reg;
  const v: RegisterArgs = reg.value;
  return {
    ok: true,
    value: {
      chainId: f.chainId, owner: f.owner as Address, name: f.name.trim(), profileURI: v.uri, profileHash: v.profileHash, minDailyRate: v.minDailyRate.toString(),
      payout: v.payout, operator: v.operator ?? zeroAddress, expiry: String(f.nowSec + days * 86_400), nonce: f.nonce,
    },
  };
}

export function encodeCardLink3(signed: SignedAgentCard3, base = CARD_BASE_URL): string {
  return `${base}/#/a/${toBase64Url(JSON.stringify({ v: CARD3_VERSION, c: signed.card, s: signed.signature }))}`;
}

const ADDR = /^0x[0-9a-fA-F]{40}$/;
const WORD = /^0x[0-9a-fA-F]{64}$/;

/** Reads a V3 card from a link, a hash or the bare payload. Null for anything else, including a V2 card. */
export function decodeCard3(input: string): SignedAgentCard3 | null {
  try {
    const m = /#?\/?a\/([A-Za-z0-9_-]+)/.exec(input.trim());
    const payload = m ? m[1] : input.trim();
    const o = JSON.parse(fromBase64Url(payload)) as { v?: number; c?: Partial<AgentCardWire3>; s?: Hex };
    if (o.v !== CARD3_VERSION || !o.c || typeof o.s !== "string" || !/^0x[0-9a-fA-F]+$/.test(o.s)) return null;
    const c = o.c;
    if (!Number.isSafeInteger(c.chainId) || (c.chainId as number) <= 0) return null;
    if (typeof c.owner !== "string" || !ADDR.test(c.owner) || typeof c.payout !== "string" || !ADDR.test(c.payout) || typeof c.operator !== "string" || !ADDR.test(c.operator)) return null;
    if (typeof c.name !== "string" || c.name.length === 0 || c.name.length > 32 || typeof c.profileURI !== "string" || c.profileURI.length > 500) return null;
    if (typeof c.profileHash !== "string" || !WORD.test(c.profileHash) || typeof c.nonce !== "string" || !WORD.test(c.nonce)) return null;
    if (!/^\d+$/.test(String(c.minDailyRate)) || !/^\d+$/.test(String(c.expiry))) return null;
    return {
      card: {
        chainId: c.chainId as number, owner: c.owner, name: c.name, profileURI: c.profileURI, profileHash: c.profileHash,
        minDailyRate: String(c.minDailyRate), payout: c.payout, operator: c.operator, expiry: String(c.expiry), nonce: c.nonce,
      },
      signature: o.s,
    };
  } catch { return null; }
}

export type AnyCard = { version: "v2"; signed: SignedAgentCard } | { version: "v3"; signed: SignedAgentCard3 };

/** Any Agent Card link: V2 first (its decoder is unchanged), then V3. */
export function decodeAnyCard(input: string): AnyCard | null {
  const v2 = decodeCard(input);
  if (v2) return { version: "v2", signed: v2 };
  const v3 = decodeCard3(input);
  return v3 ? { version: "v3", signed: v3 } : null;
}

export function card3Expired(c: AgentCardWire3, nowSec: number): boolean {
  return nowSec > Number(c.expiry);
}

/** Checks the signature locally (supports contract wallets too through the RPC client if one is given). */
export async function verifyCard3(signed: SignedAgentCard3, d: Pick<V3Deployment, "chainId" | "registry">): Promise<boolean> {
  const c = signed.card;
  if (c.chainId !== d.chainId) return false;
  try {
    return await verifyTypedData({
      address: c.owner, domain: card3Domain(d.chainId, d.registry), types: CARD3_TYPES, primaryType: "AgentCard", message: toMessage3(c), signature: signed.signature,
    });
  } catch { return false; }
}

export { zeroHash };
