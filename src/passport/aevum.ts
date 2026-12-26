// Optional, read-only "Aevum track record" for a wallet, from app.aevumprotocol.io.
// Rules (all enforced here and tested):
//  - it is shown on its own and NEVER feeds the PulseRank score or any PulseRank number;
//  - only the JSON field "score" is read. "scoreV2Beta" (and everything else) is ignored, with ONE exception: summary.running (calls that are
//    locked but not graded yet), read only when the wallet has no counted calls so far, to say "N calls locked, not graded yet";
//  - Aevum's score.hitRate is already a percentage (66.7 means 66.7%), not a 0-to-1 ratio;
//  - answers are cached per wallet for 5 minutes so repeated views do not hit Aevum's API;
//  - any failure (404, bad JSON, timeout, offline) is swallowed: the page never breaks.
import { getAddress, isAddress } from "viem";

export const AEVUM_API = "https://app.aevumprotocol.io/api/record";
export const AEVUM_CHECK = "https://app.aevumprotocol.io/check/";
export const AEVUM_TTL_MS = 5 * 60_000;          // how long a good answer (or "no record") is reused
export const AEVUM_ERROR_TTL_MS = 60_000;        // a failed request is retried after a minute, not on every view
export const AEVUM_TIMEOUT_MS = 5_000;
const MAX_BYTES = 50_000;

export type AevumRecord =
  | { status: "record"; counted: number; correct: number; wrong: number; abandoned: number; minCalls: number; tooFew: boolean; hitRatePct: number | null }   // hitRatePct: 0 to 100
  | { status: "running"; running: number }       // nothing counted yet, but this many calls are locked and not graded
  | { status: "none" }
  | { status: "error" };

/** Where a person can check the wallet on Aevum. Built here, never taken from the response. */
export function aevumCheckUrl(wallet: string): string | null {
  return isAddress(wallet, { strict: false }) ? `${AEVUM_CHECK}${getAddress(wallet.toLowerCase())}` : null;
}

const count = (v: unknown): number | null => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null);

/** summary.running: how many calls are locked but not graded yet. 0 when it is missing or not a count. */
function runningCalls(json: Record<string, unknown>): number {
  const summary = json["summary"];
  if (typeof summary !== "object" || summary === null) return 0;
  return count((summary as Record<string, unknown>)["running"]) ?? 0;
}

/** "66.7%", "100%", "50%": the percentage with at most one decimal. */
export function formatHitRate(pct: number): string { return `${Number(pct.toFixed(1))}%`; }

/** Reads json.score (and, only when nothing is counted yet, summary.running). scoreV2Beta and everything else is never looked at. */
export function parseAevumScore(json: unknown): AevumRecord {
  if (typeof json !== "object" || json === null) return { status: "error" };
  const score = (json as Record<string, unknown>)["score"];
  if (typeof score !== "object" || score === null) return { status: "error" };
  const s = score as Record<string, unknown>;
  const counted = count(s["counted"]), correct = count(s["correct"]), wrong = count(s["wrong"]), abandoned = count(s["abandoned"]);
  if (counted === null || correct === null || wrong === null || abandoned === null) return { status: "error" };
  if (counted + correct + wrong + abandoned === 0) {
    const running = runningCalls(json as Record<string, unknown>);
    return running > 0 ? { status: "running", running } : { status: "none" };
  }
  const minCalls = count(s["minCalls"]) ?? 5;
  const tooFew = s["status"] === "too_few" || counted < minCalls;
  const hr = s["hitRate"];
  const hitRatePct = !tooFew && typeof hr === "number" && Number.isFinite(hr) && hr >= 0 && hr <= 100 ? Math.round(hr * 10) / 10 : null;
  return { status: "record", counted, correct, wrong, abandoned, minCalls, tooFew, hitRatePct };
}

export interface AevumDeps { fetchImpl?: typeof fetch; now?: () => number; timeoutMs?: number }

const cache = new Map<string, { at: number; ttl: number; value: AevumRecord }>();
const inflight = new Map<string, Promise<AevumRecord>>();
export function clearAevumCache(): void { cache.clear(); inflight.clear(); }

export async function fetchAevumRecord(wallet: string, deps: AevumDeps = {}): Promise<AevumRecord> {
  if (!isAddress(wallet, { strict: false })) return { status: "none" };
  const key = wallet.toLowerCase();
  const now = deps.now ?? Date.now;
  const hit = cache.get(key);
  if (hit && now() - hit.at < hit.ttl) return hit.value;
  const pending = inflight.get(key);
  if (pending) return pending;

  const run = (async (): Promise<AevumRecord> => {
    let value: AevumRecord;
    let ttl = AEVUM_TTL_MS;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), deps.timeoutMs ?? AEVUM_TIMEOUT_MS);
    try {
      const res = await (deps.fetchImpl ?? fetch)(`${AEVUM_API}?address=${encodeURIComponent(getAddress(key))}`, {
        signal: ctrl.signal, credentials: "omit", referrerPolicy: "no-referrer", headers: { accept: "application/json" },
      });
      if (res.status === 404) value = { status: "none" };
      else if (!res.ok) { value = { status: "error" }; ttl = AEVUM_ERROR_TTL_MS; }
      else {
        const text = await res.text();
        if (text.length > MAX_BYTES) { value = { status: "error" }; ttl = AEVUM_ERROR_TTL_MS; }
        else {
          try { value = parseAevumScore(JSON.parse(text)); } catch { value = { status: "error" }; }
          if (value.status === "error") ttl = AEVUM_ERROR_TTL_MS;
        }
      }
    } catch {
      value = { status: "error" };
      ttl = AEVUM_ERROR_TTL_MS;
    } finally {
      clearTimeout(timer);
    }
    cache.set(key, { at: now(), ttl, value });
    return value;
  })().finally(() => { inflight.delete(key); });
  inflight.set(key, run);
  return run;
}
