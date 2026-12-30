/**
 * Pure helpers for registering a V3 agent: the form's rules (they mirror PulseRegistryV3, which has the last word),
 * the arguments for registerAgent, and the new agent id read from the receipt. No React, no chain access.
 */
import { parseEventLogs, parseUnits, stringToHex, zeroAddress, zeroHash, type Address, type Hex, type Log } from "viem";
import { registryV3Abi } from "./abi";
import type { Built } from "./write";

/** PulseRegistryV3.isValidName: 3 to 32 bytes of a-z, 0-9, dot, underscore or dash. */
export const V3_NAME_PATTERN = /^[a-z0-9._-]{3,32}$/;
export const MAX_PROFILE_URI_LENGTH = 300;
export const MAX_CARD_DAYS = 365;

export function v3NameError(name: string): string | null {
  if (!V3_NAME_PATTERN.test(name)) return "Use 3 to 32 characters: lowercase letters, numbers, dots, dashes or underscores.";
  return null;
}

/** The name as the registry stores it: ASCII, right-padded with zero bytes to 32 bytes. */
export function nameToBytes32(name: string): Hex {
  return stringToHex(name, { size: 32 });
}

/** A profile link is optional; if given it must be https:// or ipfs:// with no spaces. */
export function profileUriError(uri: string): string | null {
  const t = uri.trim();
  if (t === "") return null;
  if (t.length > MAX_PROFILE_URI_LENGTH) return `The profile link can be at most ${MAX_PROFILE_URI_LENGTH} characters.`;
  if (!/^(https:\/\/|ipfs:\/\/)\S+$/i.test(t)) return "The profile link must start with https:// or ipfs:// and contain no spaces.";
  return null;
}

/** "0", "1", "0.5" to base units (at most `decimals` places); null otherwise. Zero is allowed: the rate is only advertised. */
export function parseUsdcAllowZero(text: string, decimals: number): bigint | null {
  const t = text.trim();
  if (!/^\d+(\.\d+)?$/.test(t)) return null;
  if ((t.split(".")[1]?.length ?? 0) > decimals) return null;
  try { return parseUnits(t, decimals); } catch { return null; }
}

const isAddr = (v: string): v is Address => /^0x[0-9a-fA-F]{40}$/.test(v);

export interface RegistrationInput {
  owner: Address | undefined;
  name: string;
  profileURI: string;
  /** USDC as typed. */
  minDailyRate: string;
  /** Blank means the owner. */
  payout: string;
  /** Blank means none. */
  operator: string;
  usdcDecimals: number;
}

export interface RegisterArgs {
  name: Hex;
  uri: string;
  /** Zero skips the profile integrity check (the app does not hash the profile file). */
  profileHash: Hex;
  minDailyRate: bigint;
  payout: Address;
  /** Added in a second transaction after registration (registerAgent has no operator argument). */
  operator: Address | null;
}

/** The form to registerAgent's arguments, or the first thing wrong, in a sentence. */
export function buildRegistration(i: RegistrationInput): Built<RegisterArgs> {
  if (!i.owner) return { ok: false, error: "Connect the wallet that will own the agent." };
  const name = i.name.trim();
  const nameErr = v3NameError(name);
  if (nameErr) return { ok: false, error: nameErr };
  const uriErr = profileUriError(i.profileURI);
  if (uriErr) return { ok: false, error: uriErr };
  const rate = parseUsdcAllowZero(i.minDailyRate, i.usdcDecimals);
  if (rate === null) return { ok: false, error: "The minimum daily rate is a USDC amount such as 0, 1 or 0.5." };
  const payoutText = i.payout.trim();
  if (payoutText !== "" && !isAddr(payoutText)) return { ok: false, error: "The payout address must be a wallet address starting with 0x." };
  const payout = payoutText === "" ? i.owner : payoutText;
  if (payout.toLowerCase() === zeroAddress) return { ok: false, error: "The payout address cannot be the zero address." };
  const opText = i.operator.trim();
  if (opText !== "" && !isAddr(opText)) return { ok: false, error: "The operator must be a wallet address starting with 0x." };
  if (opText !== "" && opText.toLowerCase() === i.owner.toLowerCase()) return { ok: false, error: "The owner already has full access, so it does not need to be an operator." };
  if (opText.toLowerCase() === zeroAddress) return { ok: false, error: "The operator cannot be the zero address." };
  return { ok: true, value: { name: nameToBytes32(name), uri: i.profileURI.trim(), profileHash: zeroHash, minDailyRate: rate, payout, operator: opText === "" ? null : (opText) } };
}

/** The new agent's id, read from the AgentRegistered log the registry emitted in this transaction. */
export function registeredAgentId(logs: readonly Log[], registry: Address): bigint | null {
  const mine = logs.filter((l) => l.address.toLowerCase() === registry.toLowerCase());
  const parsed = parseEventLogs({ abi: registryV3Abi, eventName: "AgentRegistered", logs: mine });
  const first = parsed[0] as { args?: { agentId?: bigint } } | undefined;
  return first?.args?.agentId ?? null;
}
