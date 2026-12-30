/**
 * Agent Card: a signed, shareable description of an agent that turns into a QR code / link.
 * The agent's owner signs it (free, no gas), so nobody can change the details or register an agent in the
 * owner's name without that signature. The card never contains a private key.
 *
 * In v2.3 the registry registers the wallet that sends the transaction, so only the owner can register.
 * A funder who scans a card can verify it and start a stream once the agent is registered.
 */
import { stringToBytes, stringToHex, type Hex } from "viem";
import contractsJson from "./contracts.json";

export const CARD_CHAIN_ID = 5042;
export const REGISTRY_ADDRESS = contractsJson.contracts.PulseRegistryV2.address as `0x${string}`;
export const CARD_BASE_URL = "https://www.pulserank.tech";
export const CARD_VERSION = 1;
export const MAX_NAME_BYTES = 32;

export const CARD_DOMAIN = {
  name: "PulseRank AgentCard", version: "1", chainId: CARD_CHAIN_ID, verifyingContract: REGISTRY_ADDRESS,
} as const;

export const CARD_TYPES = {
  AgentCard: [
    { name: "owner",        type: "address" },
    { name: "name",         type: "string"  },
    { name: "profileURI",   type: "string"  },
    { name: "minDailyRate", type: "uint256" },
    { name: "expiry",       type: "uint64"  },
    { name: "nonce",        type: "bytes32" },
  ],
} as const;

/** The card as it travels in the link (numbers as strings so it survives JSON). */
export interface AgentCardWire {
  owner: `0x${string}`;
  name: string;
  profileURI: string;
  minDailyRate: string; // USDC base units (6 decimals)
  expiry: string;       // unix seconds
  nonce: Hex;
}

export type AgentCardMessage = {
  owner: `0x${string}`;
  name: string;
  profileURI: string;
  minDailyRate: bigint;
  expiry: bigint;
  nonce: Hex;
};

export interface SignedAgentCard { card: AgentCardWire; signature: Hex }

export function toMessage(c: AgentCardWire): AgentCardMessage {
  return { ...c, minDailyRate: BigInt(c.minDailyRate), expiry: BigInt(c.expiry) };
}

export function nameBytes32(name: string): Hex {
  return stringToHex(name, { size: 32 });
}

export function nameByteLength(name: string): number {
  return stringToBytes(name).length;
}

/** Returns an error message, or null when the fields are acceptable. */
export function validateCardFields(f: { name: string; profileURI: string; minDailyRate: string }): string | null {
  const name = f.name.trim();
  if (!name) return "Give the agent a name.";
  if (nameByteLength(name) > MAX_NAME_BYTES) return `The name can be at most ${MAX_NAME_BYTES} bytes.`;
  if (!/^[\w.\- ]+$/.test(name)) return "Use letters, numbers, spaces, dots, dashes or underscores in the name.";
  if (!/^https?:\/\/\S+$/i.test(f.profileURI.trim()) && !/^ipfs:\/\/\S+$/i.test(f.profileURI.trim())) {
    return "The profile link must start with https:// or ipfs://.";
  }
  if (!/^\d+(\.\d{1,6})?$/.test(f.minDailyRate.trim())) return "The minimum daily rate is a USDC amount such as 1 or 0.5.";
  return null;
}

export function toBase64Url(s: string): string {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  bytes.forEach(b => { bin += String.fromCharCode(b); });
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromBase64Url(s: string): string {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4);
  const bin = atob(b64);
  const bytes = Uint8Array.from(bin, ch => ch.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

export function encodeCardLink(signed: SignedAgentCard, base = CARD_BASE_URL): string {
  return `${base}/#/a/${toBase64Url(JSON.stringify({ v: CARD_VERSION, c: signed.card, s: signed.signature }))}`;
}

/** Reads a card from a link, a hash (`#/a/...`) or the bare payload. Returns null for anything malformed. */
export function decodeCard(input: string): SignedAgentCard | null {
  try {
    const m = /#?\/?a\/([A-Za-z0-9_-]+)/.exec(input.trim());
    const payload = m ? m[1] : input.trim();
    const o = JSON.parse(fromBase64Url(payload)) as { v?: number; c?: AgentCardWire; s?: Hex };
    if (o.v !== CARD_VERSION || !o.c || !o.s) return null;
    const c = o.c;
    if (!/^0x[0-9a-fA-F]{40}$/.test(c.owner) || typeof c.name !== "string" || typeof c.profileURI !== "string") return null;
    if (!/^\d+$/.test(String(c.minDailyRate)) || !/^\d+$/.test(String(c.expiry)) || !/^0x[0-9a-fA-F]{64}$/.test(c.nonce)) return null;
    if (!/^0x[0-9a-fA-F]+$/.test(o.s)) return null;
    return { card: { ...c, minDailyRate: String(c.minDailyRate), expiry: String(c.expiry) }, signature: o.s };
  } catch { return null; }
}

export function randomNonce(): Hex {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return `0x${Array.from(b, x => x.toString(16).padStart(2, "0")).join("")}`;
}

export function usdcToBase(amount: string): string {
  const [whole, frac = ""] = amount.trim().split(".");
  return (BigInt(whole || "0") * 1_000_000n + BigInt((frac + "000000").slice(0, 6))).toString();
}
