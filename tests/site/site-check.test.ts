import { beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import {
  MAX_FILE_BYTES, MAX_REDIRECTS, RATE_LIMIT_PER_MINUTE, checkSite, defaultRequester, guardedFetch, handleSiteCheck, isBlockedIp, parseTarget, readWellKnown, resetSiteRateLimit,
  type HopRequest, type HopResponse, type Resolve, type Requester,
} from "../../api/site-check";

beforeEach(() => resetSiteRateLimit());
const enc = (s: string) => new TextEncoder().encode(s);
const ok = (over: Partial<HopResponse> = {}): HopResponse => ({ status: 200, body: enc("<html>hello</html>"), truncated: false, ...over });
const pub: Resolve = async () => [{ address: "93.184.216.34", family: 4 }];

describe("which addresses are public", () => {
  const blocked4 = ["127.0.0.1", "127.255.255.254", "10.0.0.1", "10.255.255.255", "172.16.0.1", "172.31.255.255", "192.168.0.1", "192.168.255.255", "169.254.169.254", "169.254.0.1",
    "100.64.0.1", "100.127.255.255", "100.100.100.200", "0.0.0.0", "0.1.2.3", "224.0.0.1", "239.255.255.255", "240.0.0.1", "255.255.255.255", "192.0.0.192", "192.0.2.5", "198.18.0.1", "198.51.100.7", "203.0.113.9"];
  const public4 = ["8.8.8.8", "1.1.1.1", "93.184.216.34", "172.15.255.255", "172.32.0.1", "100.63.255.255", "100.128.0.1", "169.253.0.1", "192.167.1.1", "11.0.0.1", "223.255.255.255"];
  test("IPv4: private, loopback, link-local (metadata), carrier-grade NAT, reserved and multicast are refused", () => {
    for (const ip of blocked4) expect([ip, isBlockedIp(ip)]).toEqual([ip, true]);
    for (const ip of public4) expect([ip, isBlockedIp(ip)]).toEqual([ip, false]);
  });
  test("IPv6: loopback, unspecified, unique-local (including the AWS metadata address), link-local, multicast, documentation and wrapped IPv4", () => {
    const blocked6 = ["::1", "::", "fe80::1", "fe80::abcd:1", "febf::1", "fc00::1", "fd12:3456::1", "fd00:ec2::254", "ff02::1", "2001:db8::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:10.0.0.1",
      "::ffff:169.254.169.254", "::ffff:a9fe:a9fe", "::127.0.0.1", "64:ff9b::7f00:1", "64:ff9b::a9fe:a9fe", "2002:7f00:1::", "2002:a9fe:a9fe::1", "2001:0:4136:e378:8000:63bf:3fff:fdd2", "fec0::1", "0:0:0:0:0:0:0:1"];
    for (const ip of blocked6) expect([ip, isBlockedIp(ip)]).toEqual([ip, true]);
    for (const ip of ["2606:4700:4700::1111", "2001:4860:4860::8888", "::ffff:8.8.8.8", "::ffff:808:808", "64:ff9b::808:808", "2002:808:808::1"]) expect([ip, isBlockedIp(ip)]).toEqual([ip, false]);
  });
  test("anything that is not an address is refused", () => {
    for (const x of ["", "example.com", "999.1.1.1", "1.2.3", "1.2.3.4.5", "gggg::1", "::1::2"]) expect([x, isBlockedIp(x)]).toEqual([x, true]);
  });
});

describe("which URLs are looked at", () => {
  test("only http and https", () => {
    for (const u of ["ftp://example.com/", "file:///etc/passwd", "javascript:alert(1)", "data:text/html,hi", "gopher://example.com/", "ws://example.com/", "", "not a url", "//example.com"]) expect([u, parseTarget(u).ok]).toEqual([u, false]);
    expect(parseTarget("https://example.com/a?b=1").ok).toBe(true);
    expect(parseTarget("http://example.com").ok).toBe(true);
  });
  test("no credentials, and only the standard ports", () => {
    expect(parseTarget("https://user:pw@example.com/")).toEqual({ ok: false, reason: "blocked" });
    expect(parseTarget("https://user@example.com/")).toEqual({ ok: false, reason: "blocked" });
    for (const p of [22, 25, 3306, 5432, 6379, 8080, 8443, 9200, 2375]) expect([p, parseTarget(`http://example.com:${p}/`).ok]).toEqual([p, false]);
    expect(parseTarget("https://example.com:443/").ok).toBe(true);
    expect(parseTarget("http://example.com:80/").ok).toBe(true);
  });
  test("local and internal names, and bare names, are refused", () => {
    for (const h of ["localhost", "LOCALHOST", "app.localhost", "printer.local", "metadata.google.internal", "db.internal", "host.localdomain", "router.home.arpa", "intranet", "localhost.", "example.com.internal"]) expect([h, parseTarget(`http://${h}/`).ok]).toEqual([h, false]);
  });
  test("address literals in every spelling are refused (the URL parser turns them into dotted form)", () => {
    for (const h of ["127.0.0.1", "2130706433", "0x7f000001", "017700000001", "127.1", "0", "10.1.2.3", "169.254.169.254", "0xa9fea9fe", "[::1]", "[::ffff:127.0.0.1]", "[fd00:ec2::254]", "[fe80::1]", "100.100.100.200"]) {
      expect([h, parseTarget(`http://${h}/`).ok]).toEqual([h, false]);
    }
    expect(parseTarget("https://8.8.8.8/").ok).toBe(true);
    expect(parseTarget("https://[2606:4700:4700::1111]/").ok).toBe(true);
  });
  test("very long addresses are refused", () => {
    expect(parseTarget(`https://example.com/${"a".repeat(2100)}`).ok).toBe(false);
  });
});

describe("one guarded fetch", () => {
  test("a public site is fetched, and the connection goes to the address that was checked", async () => {
    const reqs: HopRequest[] = [];
    const request: Requester = async (r) => { reqs.push(r); return ok(); };
    const r = await guardedFetch("https://example.com/", { resolve: pub, request });
    expect(r).toMatchObject({ ok: true, status: 200, redirects: 0, finalHost: "example.com" });
    expect(reqs).toHaveLength(1);
    expect(reqs[0].address).toBe("93.184.216.34");                 // not the host name: DNS cannot answer differently a second time
  });
  test("ONE private answer among several refuses the host", async () => {
    let called = 0;
    const r = await guardedFetch("https://sneaky.example.com/", { resolve: async () => [{ address: "93.184.216.34", family: 4 }, { address: "10.0.0.5", family: 4 }], request: async () => { called++; return ok(); } });
    expect(r).toEqual({ ok: false, reason: "blocked", redirects: 0 });
    expect(called).toBe(0);
  });
  test("a host that resolves to loopback, metadata, or IPv6 private is refused before any request", async () => {
    for (const address of ["127.0.0.1", "169.254.169.254", "10.0.0.1", "::1", "fd00:ec2::254", "::ffff:127.0.0.1"]) {
      let called = 0;
      const r = await guardedFetch("https://rebind.example.com/", { resolve: async () => [{ address, family: address.includes(":") ? 6 : 4 }], request: async () => { called++; return ok(); } });
      expect([address, r.ok === false && r.reason, called]).toEqual([address, "blocked", 0]);
    }
  });
  test("a DNS failure or no answer is 'dns'", async () => {
    expect(await guardedFetch("https://nx.example.com/", { resolve: async () => { throw new Error("ENOTFOUND"); }, request: async () => ok() })).toEqual({ ok: false, reason: "dns", redirects: 0 });
    expect(await guardedFetch("https://nx.example.com/", { resolve: async () => [], request: async () => ok() })).toEqual({ ok: false, reason: "dns", redirects: 0 });
  });
  test("a redirect is followed and checked again: each hop is resolved and checked", async () => {
    const hosts: string[] = [];
    const resolve: Resolve = async (h) => { hosts.push(h); return [{ address: "93.184.216.34", family: 4 }]; };
    let n = 0;
    const request: Requester = async () => (n++ === 0 ? ok({ status: 301, location: "https://www.example.org/next" }) : ok({ status: 200 }));
    const r = await guardedFetch("https://example.com/", { resolve, request });
    expect(r).toMatchObject({ ok: true, redirects: 1, finalHost: "www.example.org" });
    expect(hosts).toEqual(["example.com", "www.example.org"]);
  });
  test("a redirect to a private address, a metadata literal, a local name or a non-http scheme is refused", async () => {
    for (const location of ["http://169.254.169.254/latest/meta-data/", "http://127.0.0.1/", "http://[::1]/", "http://localhost/admin", "http://intranet/", "file:///etc/passwd", "ftp://example.com/", "http://example.com:6379/", "https://user:pw@example.com/"]) {
      const sent: string[] = [];
      const r = await guardedFetch("https://example.com/", { resolve: pub, request: async (q) => { sent.push(q.url.toString()); return sent.length === 1 ? ok({ status: 302, location }) : ok(); } });
      expect([location, r.ok]).toEqual([location, false]);
      expect(sent).toHaveLength(1);                                                    // the second request was never made
    }
  });
  test("a redirect to a host whose DNS answer is private is refused (DNS is checked after the redirect too)", async () => {
    const resolve: Resolve = async (h) => (h === "evil.example.net" ? [{ address: "192.168.1.10", family: 4 }] : [{ address: "93.184.216.34", family: 4 }]);
    const r = await guardedFetch("https://example.com/", { resolve, request: async () => ok({ status: 307, location: "https://evil.example.net/" }) });
    expect(r).toEqual({ ok: false, reason: "blocked", redirects: 1 });
  });
  test("at most 3 redirects: the 4th is refused", async () => {
    expect(MAX_REDIRECTS).toBe(3);
    let n = 0;
    const chain: Requester = async () => (n++ < 3 ? ok({ status: 302, location: `/step${n}` }) : ok({ status: 200 }));
    expect(await guardedFetch("https://example.com/", { resolve: pub, request: chain })).toMatchObject({ ok: true, redirects: 3 });
    const endless: Requester = async () => ok({ status: 302, location: "/again" });
    expect(await guardedFetch("https://example.com/", { resolve: pub, request: endless })).toEqual({ ok: false, reason: "too_many_redirects", redirects: 3 });
  });
  test("a relative Location and a redirect without a Location are handled", async () => {
    const seen: string[] = [];
    let n = 0;
    await guardedFetch("https://example.com/a/b", { resolve: pub, request: async (q) => { seen.push(q.url.toString()); return n++ === 0 ? ok({ status: 302, location: "../c" }) : ok(); } });
    expect(seen).toEqual(["https://example.com/a/b", "https://example.com/c"]);
    expect(await guardedFetch("https://example.com/", { resolve: pub, request: async () => ok({ status: 302 }) })).toMatchObject({ ok: true, status: 302 });
  });
  test("a numeric host is checked without DNS, and a public one is allowed", async () => {
    let resolved = 0;
    const resolve: Resolve = async () => { resolved++; return []; };
    expect((await guardedFetch("http://8.8.8.8/", { resolve, request: async () => ok() })).ok).toBe(true);
    expect(resolved).toBe(0);
    expect((await guardedFetch("http://10.0.0.1/", { resolve, request: async () => ok() })).ok).toBe(false);
  });
  test("a slow DNS answer or a slow site is cut off by the overall timeout", async () => {
    const never = () => new Promise<never>(() => undefined);
    const t0 = Date.now();
    expect(await guardedFetch("https://example.com/", { resolve: never, request: async () => ok(), totalTimeoutMs: 40 })).toMatchObject({ ok: false, reason: "timeout" });
    expect(await guardedFetch("https://example.com/", { resolve: pub, request: never, totalTimeoutMs: 40 })).toMatchObject({ ok: false, reason: "timeout" });
    expect(Date.now() - t0).toBeLessThan(2000);
  });
  test("a request that fails is 'error', and the answer never carries the page", async () => {
    expect(await guardedFetch("https://example.com/", { resolve: pub, request: async () => { throw new Error("ECONNRESET secret-path"); } })).toEqual({ ok: false, reason: "error", redirects: 0 });
  });
  test("the size cap is handed to the request", async () => {
    let cap = 0;
    await guardedFetch("https://example.com/", { resolve: pub, request: async (q) => { cap = q.maxBytes; return ok(); }, maxBytes: 1234 });
    expect(cap).toBe(1234);
  });
});

describe("the reachability answer", () => {
  const at = () => Date.parse("2027-01-01T12:00:30.000Z");
  test("a page, a redirect target or a 404 mean the site answered; a 5xx does not", async () => {
    for (const [status, reachable] of [[200, true], [204, true], [301, true], [401, true], [404, true], [499, true], [500, false], [503, false]] as const) {
      const r = await checkSite("https://example.com/", { resolve: pub, request: async () => ok({ status }), now: at });
      expect([status, r.reachable]).toEqual([status, reachable]);
    }
  });
  test("the answer holds the time checked and how long it took, and never the page", async () => {
    let t = at();
    const r = await checkSite("https://example.com/", { resolve: pub, request: async () => { t += 87; return ok({ body: enc("SECRET PAGE BODY") }); }, now: () => t });
    expect(r).toEqual({ ok: true, reachable: true, status: 200, ms: 87, checkedAt: "2027-01-01T12:00:30.087Z", redirects: 0 });
    expect(JSON.stringify(r)).not.toContain("SECRET");
  });
  test("a refused or failed site is 'not reachable' with a reason", async () => {
    expect(await checkSite("http://169.254.169.254/", { resolve: pub, request: async () => ok(), now: at })).toMatchObject({ ok: true, reachable: false, reason: "bad_url" === "x" ? "" : "blocked" });
    expect(await checkSite("https://nx.example.com/", { resolve: async () => { throw new Error("x"); }, request: async () => ok(), now: at })).toMatchObject({ reachable: false, reason: "dns" });
  });
});

describe("the ownership file (Part 5 reads it through this function)", () => {
  const file = (body: string, status = 200, truncated = false) => ({ resolve: pub, request: async () => ok({ status, body: enc(body), truncated }) });
  test("always the one well-known path of the site, whatever path was given", async () => {
    const seen: string[] = [];
    const r = await readWellKnown("https://example.com/some/deep/page?x=1", { resolve: pub, request: async (q) => { seen.push(q.url.toString()); return ok({ body: enc('{"a":1}') }); } });
    expect(seen).toEqual(["https://example.com/.well-known/pulserank.json"]);
    expect(r).toMatchObject({ ok: true, found: true, json: { a: 1 }, url: "https://example.com/.well-known/pulserank.json" });
  });
  test("404, HTML, too big and broken JSON are 'not found' with a reason, never an error", async () => {
    expect(await readWellKnown("https://example.com/", file("nope", 404))).toMatchObject({ found: false, reason: "not_found" });
    expect(await readWellKnown("https://example.com/", file("<html>hi</html>"))).toMatchObject({ found: false, reason: "not_json" });
    expect(await readWellKnown("https://example.com/", file("x".repeat(10), 200, true))).toMatchObject({ found: false, reason: "too_large" });
    expect(await readWellKnown("https://example.com/", file(`{"a":"${"x".repeat(MAX_FILE_BYTES)}"}`))).toMatchObject({ found: false, reason: "too_large" });
  });
  test("a private address is refused for this mode too", async () => {
    expect(await readWellKnown("http://127.0.0.1/", file("{}"))).toMatchObject({ found: false, reason: "blocked" });
    expect(await readWellKnown("https://rebind.example.com/", { resolve: async () => [{ address: "10.0.0.2", family: 4 }], request: async () => ok() })).toMatchObject({ found: false, reason: "blocked" });
  });
  test("the file is read with a small size cap", async () => {
    let cap = 0;
    await readWellKnown("https://example.com/", { resolve: pub, request: async (q) => { cap = q.maxBytes; return ok({ body: enc("{}") }); } });
    expect(cap).toBe(MAX_FILE_BYTES + 1);
  });
});

describe("the function itself", () => {
  const get = (q: string, headers: Record<string, string> = {}, method = "GET") => new Request(`https://www.pulserank.tech/api/site-check${q}`, { method, headers });
  const deps = { resolve: pub, request: (async () => ok({ body: enc("PAGE") })) as Requester, now: () => Date.parse("2027-01-01T12:00:00Z") };
  test("only GET", async () => {
    for (const m of ["POST", "PUT", "DELETE"]) { const r = await handleSiteCheck(get("?url=https://example.com", {}, m), deps); expect([m, r.status]).toEqual([m, 405]); expect(r.headers.get("allow")).toBe("GET"); }
  });
  test("a missing, malformed or forbidden address is a 400 and nothing is fetched", async () => {
    let called = 0;
    const d = { ...deps, request: (async () => { called++; return ok(); }) as Requester };
    for (const q of ["", "?url=", "?url=nope", "?url=http://127.0.0.1/", "?url=http://localhost:8080/", "?url=file:///etc/passwd", "?url=http://169.254.169.254/latest/meta-data/"]) {
      const r = await handleSiteCheck(get(q), d);
      expect([q, r.status]).toEqual([q, 400]);
    }
    expect(called).toBe(0);
  });
  test("a good address gets a small JSON answer with the time checked, and never the page", async () => {
    const r = await handleSiteCheck(get("?url=https://example.com/"), deps);
    const text = await r.text();
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(JSON.parse(text)).toMatchObject({ ok: true, reachable: true, status: 200, checkedAt: "2027-01-01T12:00:00.000Z" });
    expect(text).not.toContain("PAGE");
  });
  test("file=pulserank returns the ownership file's JSON", async () => {
    const r = await handleSiteCheck(get("?url=https://example.com/&file=pulserank"), { ...deps, request: async () => ok({ body: enc('{"agentId":"4"}') }) });
    expect(await r.json()).toMatchObject({ ok: true, found: true, json: { agentId: "4" } });
  });
  test("each visitor may ask a limited number of times a minute", async () => {
    let t = 1_000_000;
    const d = { ...deps, now: () => t, hits: new Map<string, number[]>() };
    for (let i = 0; i < RATE_LIMIT_PER_MINUTE; i++) expect((await handleSiteCheck(get("?url=https://example.com/", { "x-forwarded-for": "9.9.9.9" }), d)).status).toBe(200);
    const limited = await handleSiteCheck(get("?url=https://example.com/", { "x-forwarded-for": "9.9.9.9" }), d);
    expect(limited.status).toBe(429);
    expect((await handleSiteCheck(get("?url=https://example.com/", { "x-forwarded-for": "8.8.4.4" }), d)).status).toBe(200);
    t += 61_000;
    expect((await handleSiteCheck(get("?url=https://example.com/", { "x-forwarded-for": "9.9.9.9" }), d)).status).toBe(200);
  });
});

describe("the real requester (a local test server, the guard is bypassed on purpose)", () => {
  const servers: http.Server[] = [];
  async function serve(handler: http.RequestListener): Promise<number> {
    const s = http.createServer(handler);
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
    servers.push(s);
    return (s.address() as AddressInfo).port;
  }
  const req = (port: number, host: string, over: Partial<HopRequest> = {}): HopRequest => ({ url: new URL(`http://${host}:${port}/x?y=1`), address: "127.0.0.1", family: 4, timeoutMs: 2000, maxBytes: 1024, ...over });
  test("it connects to the address it was given, keeps the host name in the request, and sends no cookies or credentials", async () => {
    let seen: http.IncomingHttpHeaders = {}, path = "";
    const port = await serve((rq, rs) => { seen = rq.headers; path = rq.url ?? ""; rs.end("hello"); });
    const r = await defaultRequester(req(port, "pinned.invalid"));              // "pinned.invalid" does not exist in DNS: only the pinned address can work
    expect(r.status).toBe(200);
    expect(new TextDecoder().decode(r.body)).toBe("hello");
    expect(seen.host).toBe(`pinned.invalid:${port}`);
    expect(path).toBe("/x?y=1");
    expect(seen["user-agent"]).toContain("PulseRank-site-check");
    expect(seen.cookie).toBeUndefined();
    expect(seen.authorization).toBeUndefined();
  });
  test("a big answer is cut at the cap and flagged", async () => {
    const port = await serve((_q, rs) => { rs.write("a".repeat(200_000)); rs.end(); });
    const r = await defaultRequester(req(port, "big.invalid", { maxBytes: 1000 }));
    expect(r.truncated).toBe(true);
    expect(r.body.length).toBeLessThanOrEqual(1000);
  });
  test("a redirect is reported, not followed", async () => {
    const port = await serve((_q, rs) => { rs.statusCode = 302; rs.setHeader("location", "http://169.254.169.254/"); rs.end(); });
    const r = await defaultRequester(req(port, "redir.invalid"));
    expect(r).toMatchObject({ status: 302, location: "http://169.254.169.254/" });
  });
  test("a server that never answers is cut off", async () => {
    const port = await serve(() => undefined);
    const t0 = Date.now();
    await expect(defaultRequester(req(port, "slow.invalid", { timeoutMs: 100 }))).rejects.toBeDefined();
    expect(Date.now() - t0).toBeLessThan(3000);
  });
  test("cleanup", async () => { for (const s of servers) await new Promise<void>((r) => s.close(() => r())); });
});

describe("how it is set up", () => {
  const src = readFileSync(new URL("../../api/site-check.ts", import.meta.url), "utf8");
  test("one self-contained file: only node: imports, no relative imports", () => {
    const imports = [...src.matchAll(/^import .* from "([^"]+)";$/gm)].map((m) => m[1]);
    expect(imports.sort()).toEqual(["node:dns/promises", "node:http", "node:https", "node:net"]);
  });
  test("it is a registered function, and reads no key", () => {
    expect(JSON.parse(readFileSync(new URL("../../vercel.json", import.meta.url), "utf8")).functions["api/site-check.ts"]).toBeDefined();
    expect(src).not.toMatch(/process\.env|API_KEY|firecrawl/i);
  });
  test("the browser asks this function first and no third-party crawler is used anywhere", () => {
    for (const f of ["src/passport/health.ts", "src/passport/PassportExtras.tsx", "src/valid8/api.ts"]) expect(readFileSync(new URL(`../../${f}`, import.meta.url), "utf8")).not.toMatch(/firecrawl/i);
    expect(readFileSync(new URL("../../src/passport/health.ts", import.meta.url), "utf8")).toContain("/api/site-check");
  });
  test("development: /api/<name> runs the function file when it can, and answers a clean JSON 404 otherwise (never the source as a module)", () => {
    const vite = readFileSync(new URL("../../vite.config.ts", import.meta.url), "utf8");
    expect(vite).toContain("function devApi()");
    expect(vite).toContain("apply: 'serve'");
    expect(vite).toContain("ssrLoadModule(`/api/${m[1]}.ts`)");
    expect(vite).toContain("/^\\/api\\/([a-z0-9-]+)(?:\\?.*)?$/i");         // the name is letters, digits and dashes only: no path tricks
    expect(vite).toContain('{"ok":false,"error":"not_available"}');
    expect(vite).toContain("allowedHosts: true");                                // the preview still works
  });
});
