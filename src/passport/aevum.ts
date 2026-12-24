// Optional, read-only "Aevum track record" for a wallet, from app.aevumprotocol.io.
// Rules (all enforced here and tested):
//  - it is shown on its own and NEVER feeds the PulseRank score or any PulseRank number;
//  - only the JSON field "score" is read. "scoreV2Beta" (and everything else) is ignored;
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
  | { status: "record"; counted: number; correct: number; wrong: number; abandoned: number; minCalls: number; tooFew: boolean; hitRate: number | null }
  | { status: "none" }
  | { status: "error" };

/** Where a person can check the wallet on Aevum. Built here, never taken from the response. */
export function aevumCheckUrl(wallet: string): string | null {
  return isAddress(wallet, { strict: false }) ? `${AEVUM_CHECK}${getAddress(wallet.toLowerCase())}` : null;
}

const count = (v: unknown): number | null => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null);

/** Reads ONLY json.score. Anything else in the document, scoreV2Beta included, is never looked at. */
export function parseAevumScore(json: unknown): AevumRecord {
  if (typeof json !== "object" || json === null) return { status: "error" };
  const score = (json as Record<string, unknown>)["score"];
  if (typeof score !== "object" || score === null) return { status: "error" };
  const s = score as Record<string, unknown>;
  const counted = count(s["counted"]), correct = count(s["correct"]), wrong = count(s["wrong"]), abandoned = count(s["abandoned"]);
  if (counted === null || correct === null || wrong === null || abandoned === null) return { status: "error" };
  if (counted + correct + wrong + abandoned === 0) return { status: "none" };
  const minCalls = count(s["minCalls"]) ?? 5;
  const tooFew = s["status"] === "too_few" || counted < minCalls;
  const hr = s["hitRate"];
  const hitRate = !tooFew && typeof hr === "number" && Number.isFinite(hr) && hr >= 0 && hr <= 1 ? hr : null;
  return { status: "record", counted, correct, wrong, abandoned, minCalls, tooFew, hitRate };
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
