/**
 * Pure helpers for the V3 agent side: which stream actions the agent's wallet may take and why a button is off, the
 * heartbeat window (when the next heartbeat is allowed, when the stream times out), and the payout claim state.
 * The rules mirror PulseStreamV3; the contract stays the final judge (every write is simulated first).
 * No React, no chain access, no clock: the caller passes `nowSec`.
 */
import { keccak256, toBytes, zeroHash, type Hex } from "viem";
import { formatSecs } from "../core/heartbeat";
import type { PassportRow } from "../passport/compute";
import { V3_STATUS, hasFinished, type ActionCheck, type V3Stream } from "./write";

const yes: ActionCheck = { allowed: true, reason: null };
const no = (reason: string): ActionCheck => ({ allowed: false, reason });

// ── Heartbeat window ──────────────────────────────────────────────────────────

export type WindowPhase = "not-started" | "paused" | "finished" | "closed" | "wait" | "due" | "timed-out";

export interface HeartbeatWindow {
  phase: WindowPhase;
  intervalSecs: number;
  graceSecs: number;
  /** Unix seconds: earliest time the next heartbeat is accepted (last heartbeat plus interval). 0 when not running. */
  nextAt: number;
  /** Unix seconds: after this the stream counts as timed out (last heartbeat plus interval plus grace). 0 when not running. */
  deadline: number;
  secsToNext: number;
  secsToDeadline: number;
  headline: string;
  detail: string;
}

/** Where an Active stream is in its heartbeat cycle. A timed-out stream can still be rescued by a heartbeat until someone reclaims it. */
export function heartbeatWindow(s: V3Stream, nowSec: number): HeartbeatWindow {
  const intervalSecs = Number(s.heartbeatInterval), graceSecs = Number(s.gracePeriod);
  const base = { intervalSecs, graceSecs, nextAt: 0, deadline: 0, secsToNext: 0, secsToDeadline: 0 };
  const windowText = `Heartbeat every ${formatSecs(intervalSecs)}, then ${formatSecs(graceSecs)} of grace.`;
  if (s.status === V3_STATUS.Proposed) return { ...base, phase: "not-started", headline: "Waiting for you to accept", detail: windowText };
  if (s.status === V3_STATUS.Paused) return { ...base, phase: "paused", headline: "Paused by the funder", detail: `${windowText} The clock restarts when the funder resumes.` };
  if (s.status !== V3_STATUS.Active) return { ...base, phase: "closed", headline: "Stream closed", detail: "No more heartbeats are needed." };
  if (hasFinished(s, nowSec)) return { ...base, phase: "finished", headline: "Time is up", detail: "The stream has run its full time. No more heartbeats; it can be settled." };

  const last = Number(s.lastHeartbeat);
  const nextAt = last + intervalSecs;
  const deadline = nextAt + graceSecs;
  const w = { ...base, nextAt, deadline, secsToNext: Math.max(0, nextAt - nowSec), secsToDeadline: Math.max(0, deadline - nowSec) };
  if (nowSec < nextAt) return { ...w, phase: "wait", headline: `Next heartbeat in ${formatSecs(w.secsToNext)}`, detail: `${windowText} Allowed from ${clock(nextAt)}; times out after ${clock(deadline)}.` };
  if (nowSec <= deadline) return { ...w, phase: "due", headline: "Heartbeat due now", detail: `${windowText} Send one within ${formatSecs(w.secsToDeadline)} (by ${clock(deadline)}) to avoid a timeout.` };
  return { ...w, phase: "timed-out", headline: `Timed out ${formatSecs(nowSec - deadline)} ago`, detail: `${windowText} Anyone can reclaim it now. A heartbeat sent first still rescues it.` };
}

/** True when anyone may call cancelTimedOutStream: Active, not finished, and past the heartbeat deadline. */
export function isStreamTimedOut(s: V3Stream, nowSec: number): boolean {
  return s.status === V3_STATUS.Active && !hasFinished(s, nowSec) && nowSec > Number(s.lastHeartbeat + s.heartbeatInterval + s.gracePeriod);
}

function clock(unixSec: number): string {
  return new Date(unixSec * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

// ── Which buttons are on ──────────────────────────────────────────────────────

export interface AgentActions { accept: ActionCheck; heartbeat: ActionCheck; settle: ActionCheck; reclaim: ActionCheck; timeout: ActionCheck }

export interface AgentContext {
  account: string | undefined;
  /** The connected wallet is the agent's owner or operator (read from the registry). */
  isAgentParty: boolean;
  nowSec: number;
}

/**
 * What the connected wallet may do to a stream as the agent:
 *  - accept: agent owner or operator, on a Proposed stream;
 *  - heartbeat: agent owner or operator, on an Active stream that is not finished, once the interval has passed;
 *  - settle: an Active stream; before its full time only the funder or the agent, afterwards anyone;
 *  - reclaim (triggerReclaim): the funder or the agent, on an Active or Paused stream, with no timeout penalty;
 *  - timeout (cancelTimedOutStream): anyone, on an Active stream past its heartbeat deadline that is not finished.
 */
export function agentActions(s: V3Stream, ctx: AgentContext): AgentActions {
  const isFunder = !!ctx.account && ctx.account.toLowerCase() === s.funder.toLowerCase();
  const party = ctx.isAgentParty;
  const finished = hasFinished(s, ctx.nowSec);
  const win = heartbeatWindow(s, ctx.nowSec);

  let accept: ActionCheck;
  if (s.status !== V3_STATUS.Proposed) accept = no(s.status === V3_STATUS.Active || s.status === V3_STATUS.Paused ? "Already accepted." : "This stream is closed.");
  else if (!party) accept = no("Only the agent's owner or operator can accept.");
  else accept = yes;

  let heartbeat: ActionCheck;
  if (!party) heartbeat = no("Only the agent's owner or operator can send heartbeats.");
  else if (s.status === V3_STATUS.Proposed) heartbeat = no("Accept the stream first.");
  else if (s.status === V3_STATUS.Paused) heartbeat = no("The funder paused this stream. Heartbeats start again when it is resumed.");
  else if (s.status !== V3_STATUS.Active) heartbeat = no("This stream is closed.");
  else if (finished) heartbeat = no("The stream's time is up. Settle it instead.");
  else if (win.phase === "wait") heartbeat = no(`Too early. The next heartbeat is allowed in ${formatSecs(win.secsToNext)}.`);
  else heartbeat = yes;

  let settle: ActionCheck;
  if (s.status === V3_STATUS.Paused) settle = no("The funder paused this stream. It must be resumed before it can be settled.");
  else if (s.status === V3_STATUS.Proposed) settle = no("Accept the stream first.");
  else if (s.status !== V3_STATUS.Active) settle = no("This stream is already closed.");
  else if (!finished && !isFunder && !party) settle = no("Before the full time has passed only the funder or the agent can settle.");
  else settle = yes;

  let reclaim: ActionCheck;
  if (!isFunder && !party) reclaim = no("Only the funder or the agent can end a stream early.");
  else if (s.status !== V3_STATUS.Active && s.status !== V3_STATUS.Paused) reclaim = no(s.status === V3_STATUS.Proposed ? "Nothing to reclaim yet: the stream has not started." : "This stream is already closed.");
  else reclaim = yes;

  let timeout: ActionCheck;
  if (s.status !== V3_STATUS.Active) timeout = no(s.status === V3_STATUS.Paused ? "A paused stream cannot time out." : s.status === V3_STATUS.Proposed ? "The stream has not started." : "This stream is already closed.");
  else if (finished) timeout = no("The stream's time is up, so it cannot time out. Settle it instead.");
  else if (!isStreamTimedOut(s, ctx.nowSec)) timeout = no(`Not timed out yet. It times out in ${formatSecs(win.secsToDeadline + 1)} if no heartbeat arrives.`);
  else timeout = yes;

  return { accept, heartbeat, settle, reclaim, timeout };
}

/** Optional status note to commit with a heartbeat: empty means no commitment (zero hash); text is hashed, never sent in clear. */
export function statusHashFor(note: string): Hex {
  const t = note.trim();
  return t === "" ? zeroHash : keccak256(toBytes(t.slice(0, 280)));
}

// ── Claiming payouts ──────────────────────────────────────────────────────────

export interface ClaimState {
  check: ActionCheck;
  /** Claimable now by the connected wallet. */
  connectedAmount: bigint;
  /** Waiting at the agent's payout address (may be another wallet). */
  payoutAmount: bigint;
}

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/**
 * claimPayout pays whatever is credited to the wallet that calls it. Streams credit the agent's PAYOUT address, so a
 * claim only works from that wallet. `fmt` formats base units for the message.
 */
export function claimState(i: { account: string | undefined; payout: string | undefined; pendingConnected: bigint | undefined; pendingPayout: bigint | undefined; fmt: (v: bigint) => string }): ClaimState {
  const connectedAmount = i.pendingConnected ?? 0n;
  const payoutAmount = i.pendingPayout ?? 0n;
  if (!i.account) return { check: no("Connect a wallet to claim."), connectedAmount, payoutAmount };
  if (connectedAmount > 0n) return { check: yes, connectedAmount, payoutAmount };
  const other = i.payout && i.account.toLowerCase() !== i.payout.toLowerCase() && payoutAmount > 0n;
  return {
    check: no(other ? `${i.fmt(payoutAmount)} USDC is waiting at the payout address ${short(i.payout as string)}. Connect that wallet to claim.` : "Nothing to claim yet. Payouts appear after a stream is settled or reclaimed."),
    connectedAmount, payoutAmount,
  };
}

// ── The agent's streams from the passport view ────────────────────────────────

/** Open means still needs the agent's attention: Proposed, Active or Paused. */
export function isOpenStatus(status: number): boolean {
  return status === V3_STATUS.Proposed || status === V3_STATUS.Active || status === V3_STATUS.Paused;
}

export function splitRows(rows: readonly PassportRow[], maxClosed = 5): { open: PassportRow[]; closed: PassportRow[] } {
  const open = rows.filter((r) => isOpenStatus(r.status));
  const closed = rows.filter((r) => !isOpenStatus(r.status)).slice(0, maxClosed);
  return { open, closed };
}

/** Newest first, capped, so the detail read stays small even if someone spams proposals at the agent. */
export function openStreamIds(rows: readonly PassportRow[], cap = 30): bigint[] {
  return rows.filter((r) => isOpenStatus(r.status)).slice(0, cap).map((r) => r.streamId);
}
