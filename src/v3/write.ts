/**
 * Pure helpers for the V3 funder actions (propose, pause, unpause, settle). No React, no chain access: the rules
 * below mirror PulseStreamV3 so the screen can say why a button is off, and the tests can pin them. The contract is
 * always the final judge; every write is simulated first and a revert is shown in plain words.
 */
import { hexToString, parseEventLogs, parseUnits, type Address, type Hex, type Log } from "viem";
import { streamV3Abi } from "./abi";

/** StreamStatus in contracts/v3/IPulseV3.sol. */
export const V3_STATUS = { Proposed: 0, Active: 1, Paused: 2, Completed: 3, Reclaimed: 4, Cancelled: 5 } as const;
const STATUS_LABEL = ["Proposed", "Active", "Paused", "Completed", "Reclaimed", "Cancelled"] as const;
export function v3StatusLabel(status: number): string {
  return STATUS_LABEL[status] ?? `Unknown (${status})`;
}

/** A plain liveness-only stream pays the whole budget by time: 10000 basis points, no agent bond. */
export const PLAIN_LIVENESS_BPS = 10_000;
/** MIN_AMOUNT in PulseStreamV3 and the default policy: 0.20 USDC. The policy may differ; the simulation decides. */
export const V3_MIN_AMOUNT = 200_000n;
/** Smallest duration the screen offers. The deployed policy decides what is really allowed (60 s on the test deployments). */
export const V3_MIN_DURATION_SECS = 60;
export const V3_MAX_DURATION_SECS = 365 * 86_400;

export interface StreamParamsStruct {
  agentId: bigint;
  totalAmount: bigint;
  durationSecs: bigint;
  mode: number;
  livenessBps: number;
  agentBond: bigint;
}

export interface ProposeInput {
  agentId: bigint | null;
  /** USDC as typed, a decimal string. */
  amount: string;
  durationSecs: number;
  mode: number;
  usdcDecimals: number;
}

export type Built<T> = { ok: true; value: T } | { ok: false; error: string };

/** "12.5" to base units, or null when the text is not a positive number with at most `decimals` places. */
export function parseUsdcAmount(text: string, decimals: number): bigint | null {
  const t = text.trim();
  if (!/^\d*\.?\d+$/.test(t) && !/^\d+\.$/.test(t)) return null;
  const places = t.split(".")[1]?.length ?? 0;
  if (places > decimals) return null;
  try { const v = parseUnits(t.endsWith(".") ? t.slice(0, -1) : t, decimals); return v > 0n ? v : null; } catch { return null; }
}

/** The one struct proposeStream takes, keyed by agentId. Anything wrong comes back as a sentence, never a throw. */
export function buildStreamParams(i: ProposeInput): Built<StreamParamsStruct> {
  if (i.agentId === null || i.agentId <= 0n) return { ok: false, error: "Choose an agent by its V3 agent ID or its owner address." };
  const total = parseUsdcAmount(i.amount, i.usdcDecimals);
  if (total === null) return { ok: false, error: "Enter a USDC amount, for example 5 or 0.25." };
  if (total < V3_MIN_AMOUNT) return { ok: false, error: "Minimum stream amount is 0.20 USDC." };
  if (!Number.isSafeInteger(i.durationSecs) || i.durationSecs < V3_MIN_DURATION_SECS) return { ok: false, error: "Duration must be at least 1 minute." };
  if (i.durationSecs > V3_MAX_DURATION_SECS) return { ok: false, error: "Duration can be at most 365 days." };
  if (!Number.isInteger(i.mode) || i.mode < 1 || i.mode > 3) return { ok: false, error: "Choose a heartbeat mode: Strict, Normal or Relaxed." };
  return { ok: true, value: { agentId: i.agentId, totalAmount: total, durationSecs: BigInt(i.durationSecs), mode: i.mode, livenessBps: PLAIN_LIVENESS_BPS, agentBond: 0n } };
}

export type AgentInput = { kind: "id"; id: bigint } | { kind: "owner"; address: Address } | { kind: "none" };

/** The agent box accepts a V3 agent ID (digits) or the owner's wallet address (0x...). */
export function parseAgentInput(text: string): AgentInput {
  const t = text.trim();
  if (/^\d{1,18}$/.test(t) && BigInt(t) > 0n) return { kind: "id", id: BigInt(t) };
  if (/^0x[0-9a-fA-F]{40}$/.test(t)) return { kind: "owner", address: t as Address };
  return { kind: "none" };
}

/** bytes32 name to text, without the zero padding. */
export function agentNameFromBytes32(name: Hex): string {
  try { return hexToString(name).replace(/\0+$/g, "") || "(unnamed)"; } catch { return "(unnamed)"; }
}

// ── The stream as read from the chain ──────────────────────────────────────────

export interface V3Stream {
  id: bigint;
  funder: Address;
  agentId: bigint;
  payout: Address;
  totalAmount: bigint;
  durationSecs: bigint;
  mode: number;
  status: number;
  startTime: bigint;
  lastHeartbeat: bigint;
  earnedAmount: bigint;
  pausedAt: bigint;
  pausedDuration: bigint;
  livenessTotal: bigint;
  ratePerSecX18: bigint;
  /** Heartbeat spacing and grace snapshotted when the stream was proposed, in seconds. */
  heartbeatInterval: bigint;
  gracePeriod: bigint;
}

const bigintFields = ["agentId", "totalAmount", "durationSecs", "startTime", "lastHeartbeat", "earnedAmount", "pausedAt", "pausedDuration", "livenessTotal", "ratePerSecX18", "heartbeatInterval", "gracePeriod"] as const;

/** getStream's result (an object from viem) to the fields the screen uses; null when it is not a stream. */
export function parseV3Stream(id: bigint, raw: unknown): V3Stream | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.funder !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(r.funder)) return null;
  if (typeof r.payout !== "string") return null;
  for (const k of bigintFields) if (typeof r[k] !== "bigint") return null;
  const status = Number(r.status), mode = Number(r.mode);
  if (!Number.isInteger(status) || !Number.isInteger(mode)) return null;
  return {
    id, funder: r.funder as Address, payout: r.payout as Address, status, mode,
    agentId: r.agentId as bigint, totalAmount: r.totalAmount as bigint, durationSecs: r.durationSecs as bigint,
    startTime: r.startTime as bigint, lastHeartbeat: r.lastHeartbeat as bigint, earnedAmount: r.earnedAmount as bigint,
    pausedAt: r.pausedAt as bigint, pausedDuration: r.pausedDuration as bigint, livenessTotal: r.livenessTotal as bigint,
    ratePerSecX18: r.ratePerSecX18 as bigint,
    heartbeatInterval: r.heartbeatInterval as bigint, gracePeriod: r.gracePeriod as bigint,
  };
}

/** Active seconds so far, capped at the duration. A paused stream stops counting at the moment it was paused. */
export function activeElapsedSecs(s: V3Stream, nowSec: number): bigint {
  if (s.status === V3_STATUS.Proposed || s.startTime === 0n) return 0n;
  const now = BigInt(Math.max(0, Math.floor(nowSec)));
  const at = s.status === V3_STATUS.Paused && s.pausedAt > 0n ? s.pausedAt : now;
  if (at <= s.startTime) return 0n;
  const raw = at - s.startTime;
  const active = raw > s.pausedDuration ? raw - s.pausedDuration : 0n;
  return active > s.durationSecs ? s.durationSecs : active;
}

/** True once an Active stream has used its whole duration (the contract's `_elapsed`). */
export function hasFinished(s: V3Stream, nowSec: number): boolean {
  return s.durationSecs > 0n && activeElapsedSecs(s, nowSec) >= s.durationSecs;
}

export interface ActionCheck { allowed: boolean; reason: string | null }
const yes: ActionCheck = { allowed: true, reason: null };
const no = (reason: string): ActionCheck => ({ allowed: false, reason });

export interface FunderActions { pause: ActionCheck; unpause: ActionCheck; settle: ActionCheck; cancel: ActionCheck }

/**
 * What the connected wallet may do to a stream, mirroring PulseStreamV3:
 *  - pause: the funder, on an Active stream that has not used its whole duration;
 *  - unpause: the funder, on a Paused stream;
 *  - cancel: the funder, on a Proposed stream the agent has not accepted; the whole budget goes back to the funder's claimable balance;
 *  - settle: needs an Active stream (a paused one must be resumed first). Before the full duration only the funder or
 *    the agent may settle; afterwards anyone may. `isAgentParty` is the agent's owner or operator.
 */
export function funderActions(s: V3Stream, ctx: { account: string | undefined; isAgentParty?: boolean; nowSec: number }): FunderActions {
  const isFunder = !!ctx.account && ctx.account.toLowerCase() === s.funder.toLowerCase();
  const finished = hasFinished(s, ctx.nowSec);
  let pause: ActionCheck, unpause: ActionCheck, settle: ActionCheck, cancel: ActionCheck;

  if (!isFunder) pause = no("Only the funder can pause.");
  else if (s.status !== V3_STATUS.Active) pause = no(s.status === V3_STATUS.Paused ? "Already paused." : "Only an Active stream can be paused.");
  else if (finished) pause = no("The stream has run its full time. Settle it instead.");
  else pause = yes;

  if (!isFunder) unpause = no("Only the funder can resume.");
  else if (s.status !== V3_STATUS.Paused) unpause = no("Only a Paused stream can be resumed.");
  else unpause = yes;

  if (s.status === V3_STATUS.Paused) settle = no("Resume the stream first. A paused stream cannot be settled.");
  else if (s.status !== V3_STATUS.Active) settle = no(s.status === V3_STATUS.Proposed ? "The agent has not accepted yet." : "This stream is already closed.");
  else if (!finished && !isFunder && !ctx.isAgentParty) settle = no("Before the full time has passed only the funder or the agent can settle.");
  else settle = yes;

  if (!isFunder) cancel = no("Only the funder can cancel a proposal.");
  else if (s.status === V3_STATUS.Proposed) cancel = yes;
  else if (s.status === V3_STATUS.Active || s.status === V3_STATUS.Paused) cancel = no("The agent already accepted. Settle or end the stream instead.");
  else cancel = no("This stream is already closed.");

  return { pause, unpause, settle, cancel };
}

// ── Errors and receipts ────────────────────────────────────────────────────────

const ERROR_TEXT: Record<string, string> = {
  AmountTooLow: "That amount is below the minimum the contract allows.",
  InvalidDuration: "That duration is outside what the contract allows.",
  InvalidMode: "That heartbeat mode is not valid.",
  InvalidBps: "The stream split is not valid.",
  AgentInactive: "That agent is deactivated and cannot receive streams.",
  NotAuthorized: "Your wallet is not allowed to do that on this stream.",
  WrongStatus: "The stream is not in a state that allows that action.",
  IntakePaused: "New streams are paused on this deployment.",
  UnknownStream: "That stream does not exist.",
  HeartbeatTooEarly: "Too early for a heartbeat. Wait for the next heartbeat time.",
  StreamNotTimedOut: "This stream has not timed out yet.",
  NoPayout: "There is nothing to claim for this wallet.",
  NameTaken: "That agent name is already taken on this network. Choose another.",
  InvalidName: "That name is not allowed. Use 3 to 32 lowercase letters, numbers, dots, dashes or underscores.",
  SignatureExpired: "This Agent Card has expired. Ask the owner to sign a new one.",
  NonceUsed: "This Agent Card was already used to register an agent.",
  InvalidSignature: "The card's signature does not match its owner.",
  InvalidOperator: "That wallet is already an operator, or is not allowed to be one.",
  OperatorLimit: "This agent already has the maximum number of operators.",
  NotAgentOwner: "Only the agent's owner can do that.",
  UnknownAgent: "That agent does not exist on this network.",
  ZeroAddress: "A required contract address is missing.",
};

export type V3ErrorKind = "rejected" | "failed";
export interface V3ErrorInfo { kind: V3ErrorKind; message: string }

/** A wallet rejection is not a failure; a known contract error gets plain words; anything else is shortened. */
export function describeV3Error(e: unknown): V3ErrorInfo {
  const seen: { name?: string; code?: number; message?: string; shortMessage?: string; data?: { errorName?: string }; cause?: unknown }[] = [];
  let cur: unknown = e;
  for (let i = 0; cur && typeof cur === "object" && i < 8; i++) { seen.push(cur); cur = (cur as { cause?: unknown }).cause; }
  if (seen.some((x) => x.name === "UserRejectedRequestError" || x.code === 4001 || /user (rejected|denied)|rejected the request/i.test(x.message ?? ""))) {
    return { kind: "rejected", message: "Cancelled in your wallet." };
  }
  for (const x of seen) {
    const name = x.data?.errorName;
    if (name && ERROR_TEXT[name]) return { kind: "failed", message: ERROR_TEXT[name] };
  }
  const text = seen.map((x) => `${x.shortMessage ?? ""} ${x.message ?? ""}`).join(" ");
  const named = Object.keys(ERROR_TEXT).find((n) => new RegExp(`\\b${n}\\b`).test(text));
  if (named) return { kind: "failed", message: ERROR_TEXT[named] };
  if (/insufficient funds|exceeds balance/i.test(text)) return { kind: "failed", message: "Not enough balance for this transaction. Add test funds and try again." };
  const first = (seen[0]?.shortMessage ?? seen[0]?.message ?? "Something went wrong.").split("\n")[0];
  return { kind: "failed", message: first.length > 160 ? `${first.slice(0, 157)}…` : first };
}

/** The new stream's id, read from the funding receipt log the core emitted in this transaction. */
export function fundedStreamId(logs: readonly Log[], core: Address): bigint | null {
  const mine = logs.filter((l) => l.address.toLowerCase() === core.toLowerCase());
  const parsed = parseEventLogs({ abi: streamV3Abi, eventName: "StreamFundingReceipt", logs: mine });
  const first = parsed[0] as { args?: { streamId?: bigint } } | undefined;
  return first?.args?.streamId ?? null;
}

/** Newest first, at most `limit` ids, for a contract whose next id is `nextId`. Ids start at 1. */
export function recentStreamIds(nextId: bigint, limit: number): bigint[] {
  const ids: bigint[] = [];
  for (let id = nextId - 1n; id >= 1n && ids.length < limit; id--) ids.push(id);
  return ids;
}
