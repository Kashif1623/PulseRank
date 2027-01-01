// Fresh-wallet signal: how many of the wallets that funded an agent's counted jobs look fresh, or were funded by the agent's own wallets.
// INFORMATIONAL ONLY: it reads public explorer data, says so, and never changes the PulseRank score. It cannot see a second wallet the
// agent controls, a fresh wallet funded through an exchange, or anything older than the explorer's window.
import { MIN_VERIFIED_AMOUNT, classifyRow, type PassportRow } from "./compute";
import { EXPLORER_API } from "./history";

/** A funder wallet is "fresh" when its first transaction on this network was less than this long before it funded the job (or it had none). */
export const FRESH_WINDOW_SECS = 24 * 3600;
/** The explorer is a public service: only the newest few distinct funders are asked about. */
export const MAX_FUNDERS_CHECKED = 8;

export interface FunderJob { funder: string; /** unix seconds: when the wallet's first counted job opened */ fundedAt: number }

/** The distinct wallets behind the counted jobs, each with the time its first counted job opened. Newest funders first, at most 8. */
export function funderJobs(rows: readonly PassportRow[], minVerified: bigint = MIN_VERIFIED_AMOUNT): { jobs: FunderJob[]; total: number } {
  const first = new Map<string, number>();
  const order: string[] = [];
  for (const r of rows) {
    const c = classifyRow(r, minVerified);
    if (c.bucket !== "verified") continue;
    const k = r.funder.toLowerCase();
    const t = Number(r.startTime);
    if (!first.has(k)) order.push(k);
    first.set(k, Math.min(first.get(k) ?? Infinity, t > 0 ? t : Infinity));
  }
  const all = order.map((funder) => ({ funder, fundedAt: first.get(funder) as number })).filter((j) => Number.isFinite(j.fundedAt));
  return { jobs: all.slice(0, MAX_FUNDERS_CHECKED), total: all.length };
}

export type FunderFacts = { status: "ok"; firstTxAt: number | null; fundedByAgent: boolean; /** the second lookup failed, so only part was seen */ partial: boolean } | { status: "unavailable" };

type FetchLike = (url: string) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;
interface RawAddr { hash?: string }
interface RawTx { timestamp?: string; from?: RawAddr | null; to?: RawAddr | null; value?: string }

const lower = (s: string | undefined | null) => (s ?? "").toLowerCase();
const isAgent = (a: string | undefined | null, agent: ReadonlySet<string>) => agent.has(lower(a));

/** One wallet's facts from the public explorer: its oldest transactions and the token transfers it received. Never throws. */
export async function fetchFunderFacts(o: { chainId: number; funder: string; agentWallets: readonly string[]; fetchImpl?: FetchLike }): Promise<FunderFacts> {
  const base = EXPLORER_API[o.chainId];
  if (!base) return { status: "unavailable" };
  const f: FetchLike = o.fetchImpl ?? ((u) => fetch(u));
  const addr = encodeURIComponent(o.funder);
  const agent = new Set(o.agentWallets.map((w) => w.toLowerCase()).filter(Boolean));
  const me = o.funder.toLowerCase();
  try {
    const tx = await f(`${base}/addresses/${addr}/transactions?sort=block_number&order=asc`);
    if (!tx.ok) return { status: "unavailable" };
    const txJson = (await tx.json()) as { items?: RawTx[] };
    if (!Array.isArray(txJson.items)) return { status: "unavailable" };
    let firstTxAt: number | null = null;
    let fundedByAgent = false;
    for (const t of txJson.items) {
      const ts = typeof t.timestamp === "string" ? Math.floor(Date.parse(t.timestamp) / 1000) : NaN;
      if (Number.isFinite(ts) && (firstTxAt === null || ts < firstTxAt)) firstTxAt = ts;
      // A plain transfer of the network's own coin from one of the agent's wallets to this wallet.
      if (isAgent(t.from?.hash, agent) && lower(t.to?.hash) === me && t.value !== undefined && /^\d+$/.test(t.value) && BigInt(t.value) > 0n) fundedByAgent = true;
    }
    let partial = false;
    try {
      const tr = await f(`${base}/addresses/${addr}/token-transfers?type=ERC-20`);
      if (!tr.ok) partial = true;
      else {
        const trJson = (await tr.json()) as { items?: RawTx[] };
        if (!Array.isArray(trJson.items)) partial = true;
        else for (const t of trJson.items) if (isAgent(t.from?.hash, agent) && lower(t.to?.hash) === me) fundedByAgent = true;
      }
    } catch { partial = true; }
    return { status: "ok", firstTxAt, fundedByAgent, partial };
  } catch {
    return { status: "unavailable" };
  }
}

export interface FunderVerdict { fresh: boolean; fundedByAgent: boolean }
/** One wallet's verdict. A wallet whose explorer data is unavailable has no verdict: it is left out, never guessed. */
export function judgeFunder(facts: FunderFacts, fundedAt: number): FunderVerdict | null {
  if (facts.status !== "ok") return null;
  const fresh = facts.firstTxAt === null || facts.firstTxAt > fundedAt || fundedAt - facts.firstTxAt < FRESH_WINDOW_SECS;
  return { fresh, fundedByAgent: facts.fundedByAgent };
}

export interface FunderSignals {
  /** Distinct funder wallets behind the counted jobs. */
  totalFunders: number;
  /** How many of them were looked at (the newest few), and how many of those got an answer. */
  asked: number;
  checked: number;
  fresh: number;
  fundedByAgent: number;
  /** Fresh or funded by the agent's own wallet (counted once). */
  flagged: number;
}

export function summarizeFunders(verdicts: readonly (FunderVerdict | null)[], totalFunders: number): FunderSignals {
  const ok = verdicts.filter((v): v is FunderVerdict => v !== null);
  return {
    totalFunders, asked: verdicts.length, checked: ok.length,
    fresh: ok.filter((v) => v.fresh).length,
    fundedByAgent: ok.filter((v) => v.fundedByAgent).length,
    flagged: ok.filter((v) => v.fresh || v.fundedByAgent).length,
  };
}

export async function loadFunderSignals(o: { chainId: number; rows: readonly PassportRow[]; agentWallets: readonly string[]; fetchImpl?: FetchLike }): Promise<FunderSignals> {
  const { jobs, total } = funderJobs(o.rows);
  const verdicts: (FunderVerdict | null)[] = [];
  // Three at a time, so the page never hammers a public explorer.
  for (let i = 0; i < jobs.length; i += 3) {
    const batch = jobs.slice(i, i + 3);
    verdicts.push(...(await Promise.all(batch.map(async (j) => judgeFunder(await fetchFunderFacts({ chainId: o.chainId, funder: j.funder, agentWallets: o.agentWallets, fetchImpl: o.fetchImpl }), j.fundedAt)))));
  }
  return summarizeFunders(verdicts, total);
}

export interface FunderSignalsView { headline: string; detail: string; tone: "ok" | "watch" | "none" }

/** Plain words. "Flagged" is a hint to look closer, never a verdict. */
export function funderSignalsView(s: FunderSignals): FunderSignalsView {
  if (s.totalFunders === 0) return { headline: "No counted funders yet", detail: "Funder wallets are checked once the agent has counted jobs.", tone: "none" };
  if (s.checked === 0) return { headline: "Funder wallets could not be checked right now", detail: "The public explorer did not answer. Nothing is assumed.", tone: "none" };
  const of = `of ${s.checked} checked`;
  const looked = s.asked < s.totalFunders ? ` (the newest ${s.asked} of ${s.totalFunders} funder wallets)` : "";
  const headline = `${s.fresh} looked fresh, ${s.fundedByAgent} funded by the agent's own wallet ${of}${looked}`;
  const detail = s.flagged === 0 ? "None of the checked funders looks fresh or funded by the agent's own wallets." : `${s.flagged} ${s.flagged === 1 ? "wallet" : "wallets"} worth a closer look.`;
  return { headline, detail, tone: s.flagged === 0 ? "ok" : "watch" };
}

export const FUNDER_SIGNAL_NOTE = `"Fresh" means the wallet's first transaction on this network was less than 24 hours before it funded a job. This can't catch everything: a second wallet the agent controls, a fresh wallet funded through an exchange, or older history the explorer doesn't show. It is a hint, it is informational only, and it never changes the score.`;
