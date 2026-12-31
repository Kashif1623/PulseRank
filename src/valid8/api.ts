// Read-only calls to Valid8. Only free GET routes are used, nothing is paid, and every failure is swallowed into a plain result.
import { RECEIPT_ID } from "./config";

export const VALID8_API = "https://quicksilveralgo.com";
export const VALID8_JWKS_URL = "https://valid8tion.xyz/.well-known/jwks.json";
export const VALID8_TTL_MS = 5 * 60_000;
export const VALID8_ERROR_TTL_MS = 60_000;
export const VALID8_TIMEOUT_MS = 6_000;
const MAX_BYTES = 200_000;

export interface Valid8Deps { fetchImpl?: typeof fetch; now?: () => number; timeoutMs?: number }

export const receiptVerifyUrl = (id: string): string => `${VALID8_API}/api/x402/clearance/verify?receiptId=${encodeURIComponent(id)}`;

export type ReceiptFetch =
  | { status: "found"; receipt: unknown }
  | { status: "missing" }       // Valid8 does not know this id
  | { status: "error" };        // offline, timeout, bad answer

const cache = new Map<string, { at: number; ttl: number; value: unknown }>();
const inflight = new Map<string, Promise<unknown>>();
export function clearValid8Cache(): void { cache.clear(); inflight.clear(); }

async function cached<T extends { status?: string } | null>(key: string, deps: Valid8Deps, run: () => Promise<{ value: T; ttl: number }>): Promise<T> {
  const now = deps.now ?? Date.now;
  const hit = cache.get(key);
  if (hit && now() - hit.at < hit.ttl) return hit.value as T;
  const pending = inflight.get(key);
  if (pending) return pending as Promise<T>;
  const p = run().then(({ value, ttl }) => { cache.set(key, { at: now(), ttl, value }); return value; }).finally(() => { inflight.delete(key); });
  inflight.set(key, p);
  return p;
}

async function getJson(url: string, deps: Valid8Deps): Promise<{ status: number; json: unknown } | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), deps.timeoutMs ?? VALID8_TIMEOUT_MS);
  try {
    const res = await (deps.fetchImpl ?? fetch)(url, { method: "GET", signal: ctrl.signal, credentials: "omit", referrerPolicy: "no-referrer", headers: { accept: "application/json" } });
    const text = await res.text();
    if (text.length > MAX_BYTES) return null;
    try { return { status: res.status, json: JSON.parse(text) }; } catch { return { status: res.status, json: null }; }
  } catch { return null; }
  finally { clearTimeout(timer); }
}

/** Valid8's published signing keys. Null when they cannot be read (the receipt then cannot be checked, so it is not shown as valid). */
export function fetchJwks(deps: Valid8Deps = {}): Promise<object | null> {
  return cached<{ status: string; jwks: object } | null>("jwks", deps, async () => {
    const r = await getJson(VALID8_JWKS_URL, deps);
    const ok = r && r.status === 200 && r.json !== null && typeof r.json === "object";
    return { value: ok ? { status: "ok", jwks: r.json as object } : null, ttl: ok ? VALID8_TTL_MS : VALID8_ERROR_TTL_MS };
  }).then((v) => (v ? v.jwks : null));
}

/** Asks Valid8's free verify route for the stored receipt. The signature is NOT taken from its answer: the caller checks it locally. */
export function fetchReceipt(id: string, deps: Valid8Deps = {}): Promise<ReceiptFetch> {
  if (!RECEIPT_ID.test(id)) return Promise.resolve({ status: "missing" });
  return cached<ReceiptFetch>(`receipt:${id}`, deps, async () => {
    const r = await getJson(receiptVerifyUrl(id), deps);
    if (!r) return { value: { status: "error" }, ttl: VALID8_ERROR_TTL_MS };
    const body = r.json;
    const receipt = body && typeof body === "object" ? (body as Record<string, unknown>)["receipt"] : null;
    if (receipt && typeof receipt === "object") return { value: { status: "found", receipt }, ttl: VALID8_TTL_MS };
    if (r.status === 404 || (body && typeof body === "object")) return { value: { status: "missing" }, ttl: VALID8_TTL_MS };
    return { value: { status: "error" }, ttl: VALID8_ERROR_TTL_MS };
  });
}
