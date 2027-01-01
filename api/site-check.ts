// GET /api/site-check?url=https://agent.example.com  (a Vercel Function)
// GET /api/site-check?url=https://agent.example.com&file=pulserank   (reads /.well-known/pulserank.json of that site, see Part 5)
//
// Our own website check for the agent passport, with SSRF guards. It fetches a site on behalf of a visitor, so it must never be
// usable to reach our own network or a cloud metadata service:
//   - http and https only, standard ports only, no credentials in the address;
//   - every host name is resolved here and EVERY resolved address must be public (private, loopback, link-local, multicast,
//     reserved, carrier-grade NAT and metadata ranges are refused, IPv4 and IPv6, including addresses wrapped in ::ffff:);
//   - the connection is made to the address that was checked, so a second DNS answer cannot swap in a private one;
//   - the checks repeat after every redirect, and there are at most 3 redirects;
//   - a short overall timeout, a response size cap, no cookies, no forwarded headers;
//   - per-visitor rate limit; the answer never contains the fetched page.
// ONE self-contained file on purpose (package.json says "type": "module": a relative import without an extension fails on Vercel).
import { lookup as dnsLookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";

export const MAX_REDIRECTS = 3;
export const TOTAL_TIMEOUT_MS = 6_000;
export const MAX_BODY_BYTES = 64 * 1024;          // the reachability check reads at most this much and drops it
export const MAX_FILE_BYTES = 8 * 1024;           // the ownership file is small; anything bigger is refused
export const RATE_LIMIT_PER_MINUTE = 20;
export const MAX_URL_LENGTH = 2_000;
export const USER_AGENT = "PulseRank-site-check/1.0 (+https://www.pulserank.tech)";
export const WELL_KNOWN_PATH = "/.well-known/pulserank.json";

// ── which addresses are public ─────────────────────────────────────────────────────────────────────────────────────

function ipv4ToInt(ip: string): number | null {
  const p = ip.split(".");
  if (p.length !== 4) return null;
  let n = 0;
  for (const part of p) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const v = Number(part);
    if (v > 255) return null;
    n = n * 256 + v;
  }
  return n;
}
const V4_BLOCKED: [string, number][] = [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24],
  ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
];
export function isBlockedIPv4(ip: string): boolean {
  const n = ipv4ToInt(ip);
  if (n === null) return true;                                   // not an address we understand: refuse
  return V4_BLOCKED.some(([base, bits]) => {
    const b = ipv4ToInt(base) as number;
    const size = 2 ** (32 - bits);
    return Math.floor(n / size) === Math.floor(b / size);
  });
}

/** The 8 groups of an IPv6 address as numbers, or null. Handles "::" and a trailing dotted IPv4. */
export function parseIPv6(raw: string): number[] | null {
  let s = raw.toLowerCase();
  const zone = s.indexOf("%");
  if (zone >= 0) s = s.slice(0, zone);
  if (!/^[0-9a-f:.]+$/.test(s)) return null;
  let tail: number[] = [];
  const dot = s.lastIndexOf(".");
  if (dot >= 0) {
    const colon = s.lastIndexOf(":");
    const v4 = ipv4ToInt(s.slice(colon + 1));
    if (v4 === null) return null;
    tail = [Math.floor(v4 / 65536), v4 % 65536];
    s = s.slice(0, colon + 1) + "0:0";
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const toGroups = (h: string) => (h === "" ? [] : h.split(":"));
  const head = toGroups(halves[0]);
  const rest = halves.length === 2 ? toGroups(halves[1]) : [];
  const all = halves.length === 2 ? [...head, ...Array(8 - head.length - rest.length).fill("0"), ...rest] : head;
  if (all.length !== 8 || all.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  const nums = all.map((g) => parseInt(g, 16));
  if (tail.length) { nums[6] = tail[0]; nums[7] = tail[1]; }
  return nums;
}
const v4From = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;

export function isBlockedIPv6(ip: string): boolean {
  const g = parseIPv6(ip);
  if (!g) return true;
  if (g.every((x) => x === 0)) return true;                                                  // ::
  if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return true;                        // ::1
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return isBlockedIPv4(v4From(g[6], g[7]));   // ::ffff:a.b.c.d
  if (g.slice(0, 6).every((x) => x === 0)) return true;                                      // ::a.b.c.d (deprecated IPv4-compatible)
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return isBlockedIPv4(v4From(g[6], g[7]));   // 64:ff9b::/96 NAT64
  if (g[0] === 0x2002) return isBlockedIPv4(v4From(g[1], g[2]));                             // 6to4 wraps an IPv4 address
  if ((g[0] & 0xfe00) === 0xfc00) return true;                                               // fc00::/7 unique local (includes AWS fd00:ec2::254)
  if ((g[0] & 0xffc0) === 0xfe80) return true;                                               // fe80::/10 link-local
  if ((g[0] & 0xffc0) === 0xfec0) return true;                                               // fec0::/10 site-local (old)
  if ((g[0] & 0xff00) === 0xff00) return true;                                               // ff00::/8 multicast
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true;                                       // documentation
  if (g[0] === 0x2001 && g[1] === 0) return true;                                            // Teredo
  if (g[0] === 0x0100 && g.slice(1, 4).every((x) => x === 0)) return true;                   // 100::/64 discard
  return false;
}
export function isBlockedIp(ip: string): boolean {
  const kind = isIP(ip);
  if (kind === 4) return isBlockedIPv4(ip);
  if (kind === 6) return isBlockedIPv6(ip);
  return true;
}

// ── which addresses we will even look at ───────────────────────────────────────────────────────────────────────────

export type Refusal = "bad_url" | "blocked";
export function parseTarget(raw: string): { ok: true; url: URL } | { ok: false; reason: Refusal } {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_URL_LENGTH) return { ok: false, reason: "bad_url" };
  let url: URL;
  try { url = new URL(raw); } catch { return { ok: false, reason: "bad_url" }; }
  if (url.protocol !== "http:" && url.protocol !== "https:") return { ok: false, reason: "bad_url" };
  if (url.username || url.password) return { ok: false, reason: "blocked" };
  if (url.port !== "" && url.port !== (url.protocol === "https:" ? "443" : "80")) return { ok: false, reason: "blocked" };
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase().replace(/\.$/, "");
  if (!host) return { ok: false, reason: "bad_url" };
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".localdomain") || host.endsWith(".home.arpa")) return { ok: false, reason: "blocked" };
  if (isIP(host) && isBlockedIp(host)) return { ok: false, reason: "blocked" };
  if (!isIP(host) && !host.includes(".")) return { ok: false, reason: "blocked" };        // a bare name such as "intranet" is a private name
  return { ok: true, url };
}

export interface Resolved { address: string; family: 4 | 6 }
export type Resolve = (host: string) => Promise<Resolved[]>;
export const defaultResolve: Resolve = async (host) => {
  const list = await dnsLookup(host, { all: true, verbatim: true });
  return list.map((a) => ({ address: a.address, family: a.family === 6 ? 6 : 4 }));
};

export interface HopResponse { status: number; location?: string; contentType?: string; body: Uint8Array; truncated: boolean }
export interface HopRequest { url: URL; address: string; family: 4 | 6; timeoutMs: number; maxBytes: number }
export type Requester = (req: HopRequest) => Promise<HopResponse>;

/**
 * One GET to an address that has already been checked. The socket connects to that exact address (not to the host name, so DNS cannot
 * answer differently a second time); the Host header and the TLS server name stay the site's own, so virtual hosts and certificates work.
 */
export const defaultRequester: Requester = (req) => new Promise((resolve, reject) => {
  const isHttps = req.url.protocol === "https:";
  const lib = isHttps ? https : http;
  const siteHost = req.url.hostname.replace(/^\[|\]$/g, "");
  const r = lib.request({
    method: "GET", protocol: req.url.protocol, hostname: req.address, family: req.family, port: req.url.port ? Number(req.url.port) : isHttps ? 443 : 80,
    path: `${req.url.pathname}${req.url.search}`, timeout: req.timeoutMs, agent: false,
    headers: { host: req.url.host, "user-agent": USER_AGENT, accept: "*/*", "accept-encoding": "identity", connection: "close" },
    ...(isHttps ? { servername: isIP(siteHost) ? undefined : siteHost } : {}),
  }, (res) => {
    const chunks: Uint8Array[] = [];
    let size = 0, truncated = false;
    res.on("data", (c: Buffer) => {
      if (truncated) return;
      size += c.length;
      if (size > req.maxBytes) { truncated = true; res.destroy(); chunks.push(c.subarray(0, Math.max(0, c.length - (size - req.maxBytes)))); return; }
      chunks.push(c);
    });
    const done = () => resolve({ status: res.statusCode ?? 0, location: res.headers.location, contentType: res.headers["content-type"], body: Buffer.concat(chunks), truncated });
    res.on("end", done);
    res.on("close", done);
    res.on("error", () => done());
  });
  // A hard timer of our own, so a server that accepts the connection and then says nothing is always cut off.
  const cut = () => { r.destroy(); reject(new Error("timeout")); };
  const timer = setTimeout(cut, req.timeoutMs);
  r.on("timeout", cut);
  r.on("error", (e) => { clearTimeout(timer); reject(e); });
  r.on("close", () => clearTimeout(timer));
  r.end();
});

// ── one guarded fetch, with redirects ──────────────────────────────────────────────────────────────────────────────

export type FailReason = "bad_url" | "blocked" | "dns" | "timeout" | "too_many_redirects" | "too_large" | "error";
export type Guarded =
  | { ok: true; status: number; redirects: number; finalHost: string; contentType?: string; body: Uint8Array; truncated: boolean }
  | { ok: false; reason: FailReason; redirects: number };

export interface GuardDeps { resolve?: Resolve; request?: Requester; now?: () => number; totalTimeoutMs?: number; maxBytes?: number }

export async function guardedFetch(rawUrl: string, deps: GuardDeps = {}): Promise<Guarded> {
  const resolve = deps.resolve ?? defaultResolve;
  const request = deps.request ?? defaultRequester;
  const now = deps.now ?? Date.now;
  const total = deps.totalTimeoutMs ?? TOTAL_TIMEOUT_MS;
  const maxBytes = deps.maxBytes ?? MAX_BODY_BYTES;
  const deadline = now() + total;
  let current = rawUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const target = parseTarget(current);
    if (!target.ok) return { ok: false, reason: target.reason, redirects: hop };
    const host = target.url.hostname.replace(/^\[|\]$/g, "");
    let addrs: Resolved[];
    if (isIP(host)) addrs = [{ address: host, family: isIP(host) === 6 ? 6 : 4 }];
    else {
      try { addrs = await withDeadline(resolve(host), deadline - now()); } catch (e) { return { ok: false, reason: e instanceof TimeoutError ? "timeout" : "dns", redirects: hop }; }
    }
    if (addrs.length === 0) return { ok: false, reason: "dns", redirects: hop };
    if (addrs.some((a) => isBlockedIp(a.address))) return { ok: false, reason: "blocked", redirects: hop };   // one private answer refuses the host
    const left = deadline - now();
    if (left <= 0) return { ok: false, reason: "timeout", redirects: hop };
    let res: HopResponse;
    try { res = await withDeadline(request({ url: target.url, address: addrs[0].address, family: addrs[0].family, timeoutMs: left, maxBytes }), left); }
    catch (e) { return { ok: false, reason: e instanceof TimeoutError || /timeout/i.test(String((e as Error)?.message)) ? "timeout" : "error", redirects: hop }; }
    if (res.status >= 300 && res.status < 400 && res.location) {
      if (hop === MAX_REDIRECTS) return { ok: false, reason: "too_many_redirects", redirects: hop };
      try { current = new URL(res.location, target.url).toString(); } catch { return { ok: false, reason: "bad_url", redirects: hop }; }
      continue;
    }
    return { ok: true, status: res.status, redirects: hop, finalHost: target.url.hostname, contentType: res.contentType, body: res.body, truncated: res.truncated };
  }
  return { ok: false, reason: "too_many_redirects", redirects: MAX_REDIRECTS };
}

class TimeoutError extends Error {}
function withDeadline<T>(p: Promise<T>, ms: number): Promise<T> {
  if (ms <= 0) return Promise.reject(new TimeoutError("timeout"));
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new TimeoutError("timeout")), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

// ── what the function answers ──────────────────────────────────────────────────────────────────────────────────────

export interface SiteCheckResult {
  ok: true;
  reachable: boolean;
  /** HTTP status of the final answer, when there was one. */
  status?: number;
  ms: number;
  checkedAt: string;
  redirects: number;
  reason?: FailReason;
}

/** "Reachable" means the site answered with a page or a redirect target and not a server failure (below 500). */
export async function checkSite(rawUrl: string, deps: GuardDeps = {}): Promise<SiteCheckResult> {
  const now = deps.now ?? Date.now;
  const t0 = now();
  const r = await guardedFetch(rawUrl, { ...deps, maxBytes: MAX_BODY_BYTES });
  const ms = Math.max(0, now() - t0);
  const checkedAt = new Date(now()).toISOString();
  if (!r.ok) return { ok: true, reachable: false, ms, checkedAt, redirects: r.redirects, reason: r.reason };
  return { ok: true, reachable: r.status > 0 && r.status < 500, status: r.status, ms, checkedAt, redirects: r.redirects };
}

export type FileResult =
  | { ok: true; found: true; checkedAt: string; url: string; json: unknown }
  | { ok: true; found: false; checkedAt: string; url: string; reason: FailReason | "not_found" | "not_json" | "too_large" };

/** Reads /.well-known/pulserank.json of the site (always that one path) and returns it only if it is small, JSON and 200. */
export async function readWellKnown(rawUrl: string, deps: GuardDeps = {}): Promise<FileResult> {
  const now = deps.now ?? Date.now;
  const base = parseTarget(rawUrl);
  const checkedAt = new Date(now()).toISOString();
  if (!base.ok) return { ok: true, found: false, checkedAt, url: "", reason: base.reason };
  const fileUrl = `${base.url.origin}${WELL_KNOWN_PATH}`;
  const r = await guardedFetch(fileUrl, { ...deps, maxBytes: MAX_FILE_BYTES + 1 });
  if (!r.ok) return { ok: true, found: false, checkedAt, url: fileUrl, reason: r.reason };
  if (r.status !== 200) return { ok: true, found: false, checkedAt, url: fileUrl, reason: "not_found" };
  if (r.truncated || r.body.length > MAX_FILE_BYTES) return { ok: true, found: false, checkedAt, url: fileUrl, reason: "too_large" };
  try { return { ok: true, found: true, checkedAt, url: fileUrl, json: JSON.parse(new TextDecoder().decode(r.body)) }; }
  catch { return { ok: true, found: false, checkedAt, url: fileUrl, reason: "not_json" }; }
}

// ── the request handler ────────────────────────────────────────────────────────────────────────────────────────────

const json = (status: number, body: unknown, extra: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extra } });

export interface SiteDeps extends GuardDeps { hits?: Map<string, number[]> }
const sharedHits = new Map<string, number[]>();
/** For tests: forget who has asked recently. */
export function resetSiteRateLimit(): void { sharedHits.clear(); }

export async function handleSiteCheck(req: Request, deps: SiteDeps = {}): Promise<Response> {
  if (req.method !== "GET") return json(405, { ok: false, error: "method_not_allowed" }, { allow: "GET" });
  const hits = deps.hits ?? sharedHits;
  const now = (deps.now ?? Date.now)();
  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "anon";
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < 60_000);
  if (recent.length >= RATE_LIMIT_PER_MINUTE) return json(429, { ok: false, error: "rate_limited" }, { "retry-after": "30" });
  recent.push(now);
  hits.set(ip, recent);

  let url: URL;
  try { url = new URL(req.url); } catch { return json(400, { ok: false, error: "bad_request" }); }
  const target = url.searchParams.get("url") ?? "";
  if (!parseTarget(target).ok) return json(400, { ok: false, error: "bad_url" });
  if (url.searchParams.get("file") === "pulserank") return json(200, await readWellKnown(target, deps));
  return json(200, await checkSite(target, deps));
}

// ── the Vercel entry point ─────────────────────────────────────────────────────────────────────────────────────────

interface NodeRequestLike { method?: string; url?: string; headers: Record<string, string | string[] | undefined> }
interface NodeResponseLike { statusCode: number; setHeader(name: string, value: string): unknown; end(chunk?: string): unknown }

export default async function handler(req: NodeRequestLike, res: NodeResponseLike): Promise<void> {
  const send = (status: number, text: string, headers: Record<string, string>) => {
    res.statusCode = status;
    for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
    res.end(text);
  };
  try {
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers ?? {})) {
      if (typeof v === "string") headers.set(k, v);
      else if (Array.isArray(v)) headers.set(k, v.join(", "));
    }
    const response = await handleSiteCheck(new Request(`https://pulserank.invalid${req.url ?? "/api/site-check"}`, { method: (req.method ?? "GET").toUpperCase(), headers }));
    const out: Record<string, string> = {};
    response.headers.forEach((v, k) => { out[k] = v; });
    send(response.status, await response.text(), out);
  } catch {
    send(500, JSON.stringify({ ok: false, error: "internal" }), { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  }
}
