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

export type LiveCheck = { state: "reachable"; ms: number } | { state: "unreachable" };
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
  return r.state === "reachable" ? `Reachable (${r.ms} ms)` : "Unreachable / CORS blocked — verify directly";
}
