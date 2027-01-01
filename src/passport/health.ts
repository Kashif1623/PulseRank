// "Health check": does the payout wallet match the registered owner, and (only when the person asks) does the
// agent's own public https endpoint answer. Read-only and separate from settled USDC history.
import { safeHttpsUrl } from "./safeUrl";

export function sameWallet(a: string | undefined | null, b: string | undefined | null): boolean {
  return !!a && !!b && a.toLowerCase() === b.toLowerCase();
}

export interface WalletHealth { same: boolean; owner: string; payout: string }
export function walletHealth(owner: string, payout: string): WalletHealth {
  return { same: sameWallet(owner, payout), owner, payout };
}

export type EndpointKind = "health" | "a2a" | "mcp" | "website";
const ORDER: EndpointKind[] = ["health", "a2a", "mcp", "website"];

/** The one endpoint a live check may contact: public https only (no http, localhost, private IPs, credentials, ports). */
export function liveCheckUrl(u: unknown): string | null {
  return safeHttpsUrl(u);
}

export function pickHealthEndpoint(endpoints: Partial<Record<EndpointKind, unknown>> | undefined): { kind: EndpointKind; url: string } | null {
  if (!endpoints) return null;
  for (const kind of ORDER) {
    const url = liveCheckUrl(endpoints[kind]);
    if (url) return { kind, url };
  }
  return null;
}

/** `via` says who made the request: our server function ("server") or the visitor's own browser ("browser", the fallback). `checkedAt` is an ISO time. */
export type LiveCheck = { state: "reachable"; ms: number; checkedAt?: string; via?: "server" | "browser" } | { state: "unreachable"; checkedAt?: string; via?: "server" | "browser" };
export interface LiveDeps { fetchImpl?: typeof fetch; nowMs?: () => number; timeoutMs?: number }
export const LIVE_TIMEOUT_MS = 5_000;

/**
 * One GET, started only by a click. "no-cors" lets the browser report that the server answered even when the site
 * sends no CORS headers; the status code and body stay hidden by the browser, so "reachable" means "it answered".
 */
export async function runLiveCheck(rawUrl: string, deps: LiveDeps = {}): Promise<LiveCheck> {
  const url = liveCheckUrl(rawUrl);
  if (!url) return { state: "unreachable" };
  const now = deps.nowMs ?? (() => performance.now());
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), deps.timeoutMs ?? LIVE_TIMEOUT_MS);
  const t0 = now();
  try {
    await (deps.fetchImpl ?? fetch)(url, { method: "GET", mode: "no-cors", cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer", redirect: "follow", signal: ctrl.signal });
    return { state: "reachable", ms: Math.max(0, Math.round(now() - t0)) };
  } catch {
    return { state: "unreachable" };
  } finally {
    clearTimeout(timer);
  }
}

export function liveCheckText(r: LiveCheck): string {
  if (r.via === "server") return r.state === "reachable" ? `Website reachable (${r.ms} ms)` : "Website not reachable";
  return r.state === "reachable" ? `Reachable (${r.ms} ms)` : "Unreachable / CORS blocked — verify directly";
}

/** "Checked 2027-01-01 12:00 UTC", or null when the time is unknown. */
export function checkedAtText(r: LiveCheck): string | null {
  const t = r.checkedAt ? Date.parse(r.checkedAt) : NaN;
  return Number.isFinite(t) ? `Checked ${new Date(t).toISOString().slice(0, 16).replace("T", " ")} UTC` : null;
}

export const SITE_CHECK_ENDPOINT = "/api/site-check";

/**
 * The website check, made by our own server function (it refuses private addresses and limits redirects, time and size, see
 * api/site-check.ts). When that route is not there (local development, a preview without functions) or does not answer in its
 * own format, the old browser check runs instead, so the button always works.
 */
export async function runSiteCheck(rawUrl: string, deps: LiveDeps & { endpoint?: string; nowIso?: () => string } = {}): Promise<LiveCheck> {
  const url = liveCheckUrl(rawUrl);
  const nowIso = deps.nowIso ?? (() => new Date().toISOString());
  if (!url) return { state: "unreachable", checkedAt: nowIso(), via: "server" };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), (deps.timeoutMs ?? LIVE_TIMEOUT_MS) + 3_000);
  try {
    const res = await (deps.fetchImpl ?? fetch)(`${deps.endpoint ?? SITE_CHECK_ENDPOINT}?url=${encodeURIComponent(url)}`, { method: "GET", cache: "no-store", credentials: "same-origin", signal: ctrl.signal });
    const body = res.ok ? ((await res.json()) as { ok?: unknown; reachable?: unknown; ms?: unknown; checkedAt?: unknown }) : null;
    if (body && body.ok === true && typeof body.reachable === "boolean") {
      const checkedAt = typeof body.checkedAt === "string" ? body.checkedAt : nowIso();
      return body.reachable ? { state: "reachable", ms: typeof body.ms === "number" ? Math.max(0, Math.round(body.ms)) : 0, checkedAt, via: "server" } : { state: "unreachable", checkedAt, via: "server" };
    }
  } catch { /* fall through to the browser check */ } finally { clearTimeout(timer); }
  const r = await runLiveCheck(rawUrl, deps);
  return { ...r, checkedAt: nowIso(), via: "browser" };
}
