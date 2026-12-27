// Anti-Sybil signals for a passport, worked out from real data only:
//   - how many different wallets the agent has really worked for (counterparty diversity),
//   - how much a wallet that comes back again and again is worth (repeat-wallet decay),
//   - how often a live endpoint check answered (uptime), from checks that were really run.
// Everything here is pure and deterministic: no network, no clock, no randomness. With no input it returns zeros, nulls and
// plain "none yet" sentences, never a made-up percentage. The signals are informational: they never change the onchain score.
//
// PulseRank has no ratings list. A "counterparty" is the wallet that funded a counted job (see countedJobWallets), the same
// people the passport already lists as funder wallets. The helpers take plain wallet lists, so a real ratings list could use them too.
import { isAddress } from "viem";
import { classifyRow, MIN_VERIFIED_AMOUNT, type PassportRow } from "./compute";
import { HIGH_SHARE_PCT, MIN_ITEMS } from "./concentration";
import type { LiveCheck } from "./health";

/** The first interaction with a wallet is worth 1, the next half of that, the next a quarter, and so on. */
export const REPEAT_DECAY = 0.5;
/** Fewer different wallets than this is "limited diversity", however evenly the jobs are spread. */
export const MIN_DIVERSE_WALLETS = 3;

const round2 = (n: number): number => Math.round(n * 100) / 100;
const round1 = (n: number): number => Math.round(n * 10) / 10;

/** Lower-cased, de-duplicated key for every real wallet in the list. Anything that is not an address is ignored. */
function wallets(list: readonly string[]): string[] {
  const out: string[] = [];
  for (const w of list) {
    if (typeof w !== "string") continue;
    const k = w.trim();
    if (isAddress(k, { strict: false })) out.push(k.toLowerCase());
  }
  return out;
}

function perWallet(list: readonly string[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const k of wallets(list)) m.set(k, (m.get(k) ?? 0) + 1);
  return m;
}

/** The weight of one wallet's n-th interaction (n starts at 1): 1, 0.5, 0.25, 0.125 ... */
export function decayWeight(n: number): number {
  if (!Number.isInteger(n) || n < 1) return 0;
  return REPEAT_DECAY ** (n - 1);
}

/** Exact number of different wallets. */
export function uniqueCounterparties(list: readonly string[]): number {
  return perWallet(list).size;
}

export interface RepeatRaterDecay {
  /** Every interaction, however many wallets they came from. */
  rawCount: number;
  /** The same interactions after repeats are discounted, rounded to 2 decimals. One wallet can never be worth more than 2. */
  effectiveWeightedCount: number;
}

/**
 * Repeat wallets count for less each time. A wallet that did 5 jobs is worth 1 + 0.5 + 0.25 + 0.125 + 0.0625 = 1.94, not 5,
 * and no wallet, however often it returns, can add more than 2. Five different wallets are worth exactly 5.
 */
export function repeatRaterDecay(list: readonly string[]): RepeatRaterDecay {
  let raw = 0;
  let eff = 0;
  for (const count of perWallet(list).values()) {
    raw += count;
    // 1 + 1/2 + ... + 1/2^(count-1): written as a closed form so a huge count cannot loop or lose exactness.
    eff += (1 - REPEAT_DECAY ** count) / (1 - REPEAT_DECAY);
  }
  return { rawCount: raw, effectiveWeightedCount: round2(eff) };
}

export type DiversityLevel = "none" | "single" | "too_few" | "limited" | "concentrated" | "diverse";
export interface CounterpartyDiversity { level: DiversityLevel; unique: number; total: number; label: string }

/** The plain-English picture: how many wallets, across how many jobs. */
export function counterpartyDiversity(list: readonly string[]): CounterpartyDiversity {
  const per = perWallet(list);
  const total = [...per.values()].reduce((a, b) => a + b, 0);
  const unique = per.size;
  const top = Math.max(0, ...per.values());
  const done = (level: DiversityLevel, label: string): CounterpartyDiversity => ({ level, unique, total, label });
  if (total === 0) return done("none", "No counterparties yet");
  if (unique === 1) return done("single", "Single-client history (1 wallet)");
  if (total < MIN_ITEMS) return done("too_few", `Too few jobs to judge diversity (${unique} wallets across ${total} jobs)`);
  if (top * 100 >= HIGH_SHARE_PCT * total) return done("concentrated", `Concentrated (${unique} wallets across ${total} jobs)`);
  if (unique < MIN_DIVERSE_WALLETS) return done("limited", `Limited diversity (${unique} wallets across ${total} jobs)`);
  return done("diverse", `Diverse (${unique} unique wallets)`);
}

export function concentrationNote(list: readonly string[]): string {
  return counterpartyDiversity(list).label;
}

export interface EndpointUptime {
  /** How many real checks were recorded. */
  checks: number;
  /** Share of those checks that answered, 0 to 100 with one decimal. null when there are no checks at all. */
  uptimePct: number | null;
  label: string;
}

/**
 * Uptime from checks that were really run, each one "reachable" or "unreachable". With none it says so: a percentage is
 * never made up. Anything that is not one of those two results is not a check and is ignored.
 */
export function endpointUptime(checks: readonly Pick<LiveCheck, "state">[]): EndpointUptime {
  let total = 0;
  let ok = 0;
  for (const c of checks) {
    if (!c || (c.state !== "reachable" && c.state !== "unreachable")) continue;
    total++;
    if (c.state === "reachable") ok++;
  }
  if (total === 0) return { checks: 0, uptimePct: null, label: "No uptime checks yet" };
  const pct = round1((ok / total) * 100);
  return { checks: total, uptimePct: pct, label: `${pct}% uptime (${ok} of ${total} ${total === 1 ? "check" : "checks"})` };
}

/** The wallets that funded the counted jobs, one entry per job. Self-funded, early, tiny and unfinished streams are not jobs. */
export function countedJobWallets(rows: readonly PassportRow[], minVerified: bigint = MIN_VERIFIED_AMOUNT): string[] {
  return rows.map((r) => classifyRow(r, minVerified)).filter((c) => c.bucket === "verified").map((c) => c.row.funder);
}

export interface SybilSignals {
  uniqueCounterparties: number;
  concentrationNote: string;
  diversity: DiversityLevel;
  repeatRaterDecay: RepeatRaterDecay;
  endpointUptime: EndpointUptime;
}

export function computeSybilSignals(i: { rows: readonly PassportRow[]; healthChecks?: readonly Pick<LiveCheck, "state">[]; minVerified?: bigint }): SybilSignals {
  const w = countedJobWallets(i.rows, i.minVerified);
  const d = counterpartyDiversity(w);
  return {
    uniqueCounterparties: d.unique,
    concentrationNote: d.label,
    diversity: d.level,
    repeatRaterDecay: repeatRaterDecay(w),
    endpointUptime: endpointUptime(i.healthChecks ?? []),
  };
}
