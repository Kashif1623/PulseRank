// Read-only calls to Valid8. Only free GET routes are used, nothing is paid, nothing is issued, and every failure is swallowed
// into a plain result (the block then shows "No Valid8 receipt").
import { isAddress } from "viem";
import { MAX_RECEIPTS_PER_AGENT, RECEIPT_ID, type ReceiptCandidate, type ReceiptLookupContext } from "./config";

export const VALID8_API = "https://quicksilveralgo.com";
export const VALID8_JWKS_URL = "https://valid8tion.xyz/.well-known/jwks.json";
export const VALID8_TTL_MS = 5 * 60_000;
export const VALID8_ERROR_TTL_MS = 60_000;
export const VALID8_TIMEOUT_MS = 6_000;
/** Valid8's free lookup is rate limited per IP, so pages are few: the first page holds the newest receipts, a cursor is only followed while the list is short. */
export const MAX_WALLET_PAGES = 3;
const MAX_BYTES = 1_500_000;

export interface Valid8Deps { fetchImpl?: typeof fetch; now?: () => number; timeoutMs?: number }

export const receiptVerifyUrl = (id: string): string => `${VALID8_API}/api/x402/clearance/verify?receiptId=${encodeURIComponent(id)}`;

/** The free wallet lookup: receipts where this wallet is the payer, newest first. */
export function byWalletUrl(address: string, opts: { limit?: number; cursor?: string | null } = {}): string {
  const qs = new URLSearchParams({ address: address.toLowerCase(), role: "payer", limit: String(opts.limit ?? MAX_RECEIPTS_PER_AGENT) });
  if (opts.cursor) qs.set("cursor", opts.cursor);
  return `${VALID8_API}/api/x402/clearance/by-wallet?${qs}`;
}

export type WalletPage = { status: "ok"; items: unknown[]; nextCursor: string | null } | { status: "error" };

const cache = new Map<string, { at: number; ttl: number; value: unknown }>();
const inflight = new Map<string, Promise<unknown>>();
export function clearValid8Cache(): void { cache.clear(); inflight.clear(); }

async function cached<T>(key: string, deps: Valid8Deps, run: () => Promise<{ value: T; ttl: number }>): Promise<T> {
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

/** Valid8's published signing keys. Null when they cannot be read (receipts then cannot be checked, so none is shown as valid). */
export function fetchJwks(deps: Valid8Deps = {}): Promise<object | null> {
  return cached<{ jwks: object } | null>("jwks", deps, async () => {
    const r = await getJson(VALID8_JWKS_URL, deps);
    const ok = r && r.status === 200 && r.json !== null && typeof r.json === "object";
    return { value: ok ? { jwks: r.json as object } : null, ttl: ok ? VALID8_TTL_MS : VALID8_ERROR_TTL_MS };
  }).then((v) => (v ? v.jwks : null));
}

/** One page of the wallet lookup. A failed request, a rate limit or an answer in the wrong shape is simply "error". */
export function fetchWalletPage(address: string, opts: { limit?: number; cursor?: string | null } = {}, deps: Valid8Deps = {}): Promise<WalletPage> {
  if (!isAddress(address, { strict: false })) return Promise.resolve({ status: "error" });
  const url = byWalletUrl(address, opts);
  return cached<WalletPage>(`wallet:${url}`, deps, async () => {
    const r = await getJson(url, deps);
    const body = r && r.status === 200 && r.json && typeof r.json === "object" ? (r.json as Record<string, unknown>) : null;
    if (!body || !Array.isArray(body.items)) return { value: { status: "error" }, ttl: VALID8_ERROR_TTL_MS };
    const next = typeof body.nextCursor === "string" && body.nextCursor.length > 0 && body.nextCursor.length < 500 ? body.nextCursor : null;
    return { value: { status: "ok", items: body.items, nextCursor: next }, ttl: VALID8_TTL_MS };
  });
}

const rec = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/**
 * The default receipt lookup: every distinct wallet of the agent (owner and payout, each asked once), newest receipts first.
 * Items that are not an id plus a receipt object are skipped. Nothing here decides whether a receipt is good: the caller checks
 * the signature and the payer.
 */
export async function lookupByWallet(ctx: ReceiptLookupContext, deps: Valid8Deps = {}): Promise<ReceiptCandidate[]> {
  const wallets = [...new Set(ctx.wallets.filter((w) => isAddress(w, { strict: false })).map((w) => w.toLowerCase()))];
  const out: ReceiptCandidate[] = [];
  await Promise.all(wallets.map(async (w) => {
    let cursor: string | null = null;
    let have = 0;
    for (let page = 0; page < MAX_WALLET_PAGES; page++) {
      const p = await fetchWalletPage(w, { cursor, limit: MAX_RECEIPTS_PER_AGENT }, deps);
      if (p.status !== "ok") return;
      for (const item of p.items) {
        const it = rec(item);
        const id = typeof it?.receiptId === "string" ? it.receiptId : null;
        if (id && RECEIPT_ID.test(id) && it?.receipt && typeof it.receipt === "object") { out.push({ id, receipt: it.receipt }); have++; }
      }
      // The newest receipts come first, so the first page already holds what is shown. A cursor is followed only while short.
      if (have >= MAX_RECEIPTS_PER_AGENT || !p.nextCursor) return;
      cursor = p.nextCursor;
    }
  }));
  return out;
}
