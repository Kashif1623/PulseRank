import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, test } from "bun:test";
import { AEVUM_ERROR_TTL_MS, AEVUM_TTL_MS, aevumCheckUrl, clearAevumCache, fetchAevumRecord, formatHitRate, parseAevumScore } from "../../src/passport/aevum";
import { CLIENT_WORDS, RATER_WORDS, countsText, pillText, raterConcentration } from "../../src/passport/concentration";
import { liveCheckText, pickHealthEndpoint, runLiveCheck, sameWallet, walletHealth } from "../../src/passport/health";
import { isTestAgent } from "../../src/passport/testAgents";

const WALLET = "0x7BfEAfC7857C3b678F0beC15f9D25c26D4c08BA5";

// ── Aevum ──────────────────────────────────────────────────────────────────────────────────────────────────────
/** MOCK shaped like the real API answer (captured read-only), with values changed per test. */
const body = (score: Record<string, unknown>, beta: Record<string, unknown> = {}, summary: Record<string, unknown> = {}) => ({
  address: WALLET, summary: { total: 99, verified: 99, abandoned: 99, ...summary },
  score: { version: "aevum-score-v1", counted: 0, correct: 0, wrong: 0, abandoned: 0, minCalls: 5, hitRate: null, value: null, status: "too_few", ...score },
  scoreV2Beta: { version: "aevum-score-v2-beta", counted: 50, correct: 50, wrong: 0, abandoned: 0, minCalls: 5, hitRate: 1, status: "ok", ...beta },
  recordUrl: "https://evil.example/steal",
});

describe("Aevum: only the score field is read", () => {
  test("a wallet with no calls at all has no record", () => {
    expect(parseAevumScore(body({}))).toEqual({ status: "none" });
  });
  test("counts are right, wrong and abandoned, taken from score", () => {
    const r = parseAevumScore(body({ counted: 7, correct: 5, wrong: 2, abandoned: 1, status: "ok", hitRate: 71.4 }));
    expect(r).toEqual({ status: "record", counted: 7, correct: 5, wrong: 2, abandoned: 1, minCalls: 5, tooFew: false, hitRatePct: 71.4 });
  });
  test("scoreV2Beta and the other fields are strictly ignored", () => {
    // score says "too few"; the beta block (and the summary) claim a perfect record. We must report the score block.
    const r = parseAevumScore(body({ counted: 3, correct: 2, wrong: 1, abandoned: 0 }));
    expect(r).toMatchObject({ status: "record", counted: 3, correct: 2, wrong: 1, tooFew: true, hitRatePct: null });
    // beta alone is never used: without a score field the answer is an error, not the beta numbers.
    const onlyBeta = { scoreV2Beta: { counted: 50, correct: 50, wrong: 0, abandoned: 0, minCalls: 5 } };
    expect(parseAevumScore(onlyBeta)).toEqual({ status: "error" });
  });
  test("'too few calls' comes from the status or from counted < minCalls, and hides the hit rate", () => {
    expect(parseAevumScore(body({ counted: 4, correct: 4, status: "ok", hitRate: 100 }))).toMatchObject({ tooFew: true, hitRatePct: null });
    expect(parseAevumScore(body({ counted: 9, correct: 9, status: "too_few", hitRate: 100 }))).toMatchObject({ tooFew: true, hitRatePct: null });
    expect(parseAevumScore(body({ counted: 5, correct: 3, wrong: 2, status: "ok", hitRate: 60 }))).toMatchObject({ tooFew: false, hitRatePct: 60 });
  });
  test("hitRate is already a percentage: 66.7 means 66.7%, not a ratio (5 or more counted calls)", () => {
    const r = parseAevumScore(body({ counted: 6, correct: 4, wrong: 2, status: "ok", hitRate: 66.7 }));
    expect(r).toEqual({ status: "record", counted: 6, correct: 4, wrong: 2, abandoned: 0, minCalls: 5, tooFew: false, hitRatePct: 66.7 });
    expect(formatHitRate(66.7)).toBe("66.7%");
    expect(formatHitRate(100)).toBe("100%");
    expect(formatHitRate(50)).toBe("50%");
    expect(formatHitRate(0)).toBe("0%");
    expect(formatHitRate(33.333)).toBe("33.3%");
    expect(parseAevumScore(body({ counted: 5, correct: 3, wrong: 2, status: "ok", hitRate: 66.74 }))).toMatchObject({ hitRatePct: 66.7 });
    expect(parseAevumScore(body({ counted: 5, correct: 0, wrong: 5, status: "ok", hitRate: 0 }))).toMatchObject({ hitRatePct: 0 });
    expect(parseAevumScore(body({ counted: 5, correct: 5, wrong: 0, status: "ok", hitRate: 100 }))).toMatchObject({ hitRatePct: 100 });
    for (const bad of [100.5, -1, Number.NaN, Number.POSITIVE_INFINITY, "66.7", null, undefined])
      expect(parseAevumScore(body({ counted: 5, correct: 3, wrong: 2, status: "ok", hitRate: bad }))).toMatchObject({ status: "record", hitRatePct: null });   // out of range or not a number
  });
  test("Aevum's house agent (0x5d41…6aD3): 2 right, 1 wrong, 3 counted of 5 needed, so too few to judge", () => {
    // MOCK of the live answer for that wallet (read-only capture), kept as a fixture: hitRate 66.7 is shown only once 5 calls are counted.
    const house = body({ counted: 3, correct: 2, wrong: 1, abandoned: 0, minCalls: 5, hitRate: 66.7, avgMoveBps: 147, value: null, status: "too_few", label: "Too few calls to judge (3 of 5)" }, {}, { total: 3, verified: 3, running: 0, abandoned: 0 });
    expect(parseAevumScore(house)).toEqual({ status: "record", counted: 3, correct: 2, wrong: 1, abandoned: 0, minCalls: 5, tooFew: true, hitRatePct: null });
  });
  test("nothing counted yet but calls are locked (summary.running): not 'no record', but a running count", () => {
    expect(parseAevumScore(body({}, {}, { running: 1 }))).toEqual({ status: "running", running: 1 });
    expect(parseAevumScore(body({}, {}, { running: 4 }))).toEqual({ status: "running", running: 4 });
    expect(parseAevumScore(body({}, {}, { running: 0 }))).toEqual({ status: "none" });
    for (const bad of [-1, 1.5, "2", null, undefined, Number.NaN]) expect(parseAevumScore(body({}, {}, { running: bad }))).toEqual({ status: "none" });
    expect(parseAevumScore({ score: body({}).score })).toEqual({ status: "none" });                               // no summary at all
    expect(parseAevumScore({ score: body({}).score, summary: "x" })).toEqual({ status: "none" });
  });
  test("running calls change nothing once something is counted, and the beta block's own numbers never count", () => {
    expect(parseAevumScore(body({ counted: 3, correct: 2, wrong: 1 }, {}, { running: 2 }))).toMatchObject({ status: "record", counted: 3 });
    expect(parseAevumScore(body({ abandoned: 1 }, {}, { running: 2 }))).toMatchObject({ status: "record", abandoned: 1 });
    const withBetaRunning = { ...body({}), scoreV2Beta: { running: 9, counted: 50 } };
    expect(parseAevumScore(withBetaRunning)).toEqual({ status: "none" });
  });
  test("a record with only abandoned calls still counts as a record", () => {
    expect(parseAevumScore(body({ abandoned: 2 }))).toMatchObject({ status: "record", abandoned: 2, tooFew: true });
  });
  test("malformed answers are errors, never guesses", () => {
    for (const bad of [null, "x", 5, [], {}, { score: null }, { score: "x" }, body({ counted: -1 }), body({ correct: 1.5 }), body({ wrong: "3" }), body({ counted: Number.NaN })])
      expect(parseAevumScore(bad)).toEqual({ status: "error" });
  });
  test("the 'check on Aevum' link is built from the wallet, never taken from the response", () => {
    expect(aevumCheckUrl(WALLET.toLowerCase())).toBe(`https://app.aevumprotocol.io/check/${WALLET}`);
    expect(aevumCheckUrl("not a wallet")).toBeNull();
  });
});

describe("Aevum: fetching and the 5-minute cache", () => {
  beforeEach(() => clearAevumCache());
  const ok = (b: unknown, status = 200) => (async () => new Response(JSON.stringify(b), { status })) as unknown as typeof fetch;
  function counting(b: unknown, status = 200) {
    const calls: string[] = [];
    const f = (async (u: string) => { calls.push(u); return new Response(JSON.stringify(b), { status }); }) as unknown as typeof fetch;
    return { calls, f };
  }

  test("a 'calls locked, not graded yet' answer is cached for 5 minutes like any other good answer", async () => {
    const { calls, f } = counting(body({}, {}, { running: 2 }));
    const deps = { fetchImpl: f, now: () => 1_000 };
    expect(await fetchAevumRecord(WALLET, deps)).toEqual({ status: "running", running: 2 });
    expect(await fetchAevumRecord(WALLET.toLowerCase(), deps)).toEqual({ status: "running", running: 2 });
    expect(calls).toHaveLength(1);
    expect(await fetchAevumRecord(WALLET, { fetchImpl: f, now: () => 1_000 + AEVUM_TTL_MS + 1 })).toEqual({ status: "running", running: 2 });
    expect(calls).toHaveLength(2);
  });

  test("asks the documented endpoint with the checksummed wallet and nothing else", async () => {
    const { calls, f } = counting(body({ counted: 6, correct: 4, wrong: 2, status: "ok", hitRate: 66.7 }));
    const r = await fetchAevumRecord(WALLET.toLowerCase(), { fetchImpl: f });
    expect(r.status).toBe("record");
    expect(calls).toEqual([`https://app.aevumprotocol.io/api/record?address=${WALLET}`]);
  });
  test("a repeated view within 5 minutes does not call the API again; after 5 minutes it does", async () => {
    const { calls, f } = counting(body({ counted: 6, correct: 4, wrong: 2, status: "ok" }));
    let t = 1_000_000;
    const deps = { fetchImpl: f, now: () => t };
    await fetchAevumRecord(WALLET, deps);
    t += AEVUM_TTL_MS - 1;
    await fetchAevumRecord(WALLET.toLowerCase(), deps);                         // same wallet, other letter case
    expect(calls).toHaveLength(1);
    t += 2;
    await fetchAevumRecord(WALLET, deps);
    expect(calls).toHaveLength(2);
  });
  test("different wallets are cached separately, and a 'no record' answer is cached too", async () => {
    const { calls, f } = counting(body({}));
    const other = "0x1111111111111111111111111111111111111111";
    expect((await fetchAevumRecord(WALLET, { fetchImpl: f })).status).toBe("none");
    expect((await fetchAevumRecord(WALLET, { fetchImpl: f })).status).toBe("none");
    await fetchAevumRecord(other, { fetchImpl: f });
    expect(calls).toHaveLength(2);
  });
  test("two views at the same moment share one request", async () => {
    let n = 0;
    const slow = (async () => { n++; await new Promise((r) => setTimeout(r, 20)); return new Response(JSON.stringify(body({ counted: 5, correct: 5, status: "ok", hitRate: 1 }))); }) as unknown as typeof fetch;
    const [a, b] = await Promise.all([fetchAevumRecord(WALLET, { fetchImpl: slow }), fetchAevumRecord(WALLET, { fetchImpl: slow })]);
    expect(n).toBe(1);
    expect(a).toEqual(b);
  });
  test("404 means no record; other failures are errors that are retried after a minute", async () => {
    expect((await fetchAevumRecord(WALLET, { fetchImpl: ok({}, 404) })).status).toBe("none");
    clearAevumCache();
    const { calls, f } = counting({ error: "boom" }, 500);
    let t = 5_000_000;
    expect((await fetchAevumRecord(WALLET, { fetchImpl: f, now: () => t })).status).toBe("error");
    t += AEVUM_ERROR_TTL_MS - 1;
    await fetchAevumRecord(WALLET, { fetchImpl: f, now: () => t });
    expect(calls).toHaveLength(1);
    t += 2;
    await fetchAevumRecord(WALLET, { fetchImpl: f, now: () => t });
    expect(calls).toHaveLength(2);
  });
  test("a network failure, a bad body and an oversized body never throw", async () => {
    expect((await fetchAevumRecord(WALLET, { fetchImpl: (async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch })).status).toBe("error");
    clearAevumCache();
    expect((await fetchAevumRecord(WALLET, { fetchImpl: (async () => new Response("<html>")) as unknown as typeof fetch })).status).toBe("error");
    clearAevumCache();
    expect((await fetchAevumRecord(WALLET, { fetchImpl: (async () => new Response("x".repeat(60_000))) as unknown as typeof fetch })).status).toBe("error");
  });
  test("a request that never answers is cut off by the timeout", async () => {
    const hang = ((_u: string, init: RequestInit) => new Promise((_res, rej) => { init.signal?.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError"))); })) as unknown as typeof fetch;
    const t0 = Date.now();
    expect((await fetchAevumRecord(WALLET, { fetchImpl: hang, timeoutMs: 30 })).status).toBe("error");
    expect(Date.now() - t0).toBeLessThan(1000);
  });
  test("something that is not a wallet is never sent anywhere", async () => {
    const { calls, f } = counting(body({}));
    expect((await fetchAevumRecord("../../etc/passwd", { fetchImpl: f })).status).toBe("none");
    expect(calls).toHaveLength(0);
  });
});

// ── concentration ───────────────────────────────────────────────────────────────────────────────────────────────
describe("concentration signal", () => {
  const spread = (...counts: number[]) => counts.flatMap((n, i) => Array.from({ length: n }, () => `0x${String(i + 1).padStart(40, "0")}`));
  test("unique vs total and the top share", () => {
    const c = raterConcentration(spread(4, 3, 2, 1));                          // 4 raters, 10 ratings
    expect(c).toMatchObject({ total: 10, unique: 4, topCount: 4, topSharePct: 40, level: "diverse" });
    expect(countsText(c, RATER_WORDS)).toBe("4 unique raters / 10 ratings");
    expect(countsText(c, CLIENT_WORDS)).toBe("4 unique clients / 10 counted streams");
  });
  test("fewer than 3 items is 'too few', whatever the split", () => {
    expect(raterConcentration([]).level).toBe("too_few");
    expect(raterConcentration(spread(1)).level).toBe("too_few");
    expect(raterConcentration(spread(2)).level).toBe("too_few");                // 2 of 2 is 100% but still too few
    expect(pillText(raterConcentration(spread(2)), RATER_WORDS)).toBe("Too few ratings");
  });
  test("3 or more with a top rater at 60% or more is 'High concentration'; just under is 'Diverse'", () => {
    expect(raterConcentration(spread(3)).level).toBe("high");                  // 3 of 3
    expect(raterConcentration(spread(3, 2)).level).toBe("high");               // 3 of 5 = exactly 60%
    expect(raterConcentration(spread(5, 4)).level).toBe("diverse");            // 5 of 9 = 55.6%
    expect(raterConcentration(spread(3, 1, 1)).topSharePct).toBe(60);
    expect(pillText(raterConcentration(spread(3, 2)), RATER_WORDS)).toBe("High concentration");
    expect(pillText(raterConcentration(spread(2, 2, 2)), RATER_WORDS)).toBe("Diverse raters");
    expect(pillText(raterConcentration(spread(2, 2, 2)), CLIENT_WORDS)).toBe("Diverse clients");
  });
  test("letter case and blanks do not create fake raters", () => {
    const a = "0xAbCdEf0000000000000000000000000000000001";
    const c = raterConcentration([a, a.toLowerCase(), a.toUpperCase().replace("0X", "0x"), "", "  "]);
    expect(c).toMatchObject({ total: 3, unique: 1, topSharePct: 100, level: "high" });
  });
});

// ── health check ───────────────────────────────────────────────────────────────────────────────────────────────
describe("health check: wallets", () => {
  test("a payout wallet is compared with the owner regardless of letter case", () => {
    expect(sameWallet("0xAB", "0xab")).toBe(true);
    expect(sameWallet("0xAB", "0xac")).toBe(false);
    expect(sameWallet("", "0xac")).toBe(false);
    expect(walletHealth(WALLET, WALLET.toLowerCase()).same).toBe(true);
    expect(walletHealth(WALLET, "0x1111111111111111111111111111111111111111").same).toBe(false);
  });
});

describe("health check: which endpoint may be contacted", () => {
  test("only public https; http, localhost, private IPs, credentials, ports and non-URLs are refused", () => {
    for (const bad of ["http://agent.example.com/health", "https://localhost/health", "https://127.0.0.1/h", "https://10.0.0.5/h", "https://192.168.1.2/h",
      "https://169.254.169.254/latest", "https://user:pw@agent.example.com/h", "https://agent.example.com:8443/h", "javascript:alert(1)", "not a url", "", "//agent.example.com", "ftp://agent.example.com", "https://[::1]/h", "https://intranet/h"])
      expect(pickHealthEndpoint({ health: bad })).toBeNull();
  });
  test("the health URL wins, then a2a, mcp and website; invalid ones are skipped", () => {
    expect(pickHealthEndpoint({ website: "https://a.example.com", mcp: "https://m.example.com", a2a: "https://a2a.example.com", health: "https://h.example.com/health" }))
      .toEqual({ kind: "health", url: "https://h.example.com/health" });
    expect(pickHealthEndpoint({ health: "http://h.example.com", a2a: "https://a2a.example.com/x" })).toEqual({ kind: "a2a", url: "https://a2a.example.com/x" });
    expect(pickHealthEndpoint({ website: "https://w.example.com" })?.kind).toBe("website");
    expect(pickHealthEndpoint(undefined)).toBeNull();
    expect(pickHealthEndpoint({})).toBeNull();
  });
});

describe("health check: the live check", () => {
  test("reachable reports the measured time and uses one no-cors GET without credentials", async () => {
    let t = 100;
    const seen: { url: string; init: RequestInit }[] = [];
    const f = (async (url: string, init: RequestInit) => { seen.push({ url, init }); t += 87; return new Response(null); }) as unknown as typeof fetch;
    const r = await runLiveCheck("https://h.example.com/health", { fetchImpl: f, nowMs: () => t });
    expect(r).toEqual({ state: "reachable", ms: 87 });
    expect(liveCheckText(r)).toBe("Reachable (87 ms)");
    expect(seen).toHaveLength(1);
    expect(seen[0].init).toMatchObject({ method: "GET", mode: "no-cors", credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer" });
  });
  test("a network error, CORS or TLS failure is 'unreachable' with the wording asked for", async () => {
    const r = await runLiveCheck("https://h.example.com/health", { fetchImpl: (async () => { throw new TypeError("Failed to fetch"); }) as unknown as typeof fetch });
    expect(r).toEqual({ state: "unreachable" });
    expect(liveCheckText(r)).toBe("Unreachable / CORS blocked — verify directly");
  });
  test("no answer within the timeout is 'unreachable'", async () => {
    const hang = ((_u: string, init: RequestInit) => new Promise((_res, rej) => { init.signal?.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError"))); })) as unknown as typeof fetch;
    const t0 = Date.now();
    expect(await runLiveCheck("https://h.example.com/health", { fetchImpl: hang, timeoutMs: 30 })).toEqual({ state: "unreachable" });
    expect(Date.now() - t0).toBeLessThan(1000);
  });
  test("an unsafe URL is refused before any network call", async () => {
    let calls = 0;
    const f = (async () => { calls++; return new Response(null); }) as unknown as typeof fetch;
    for (const u of ["http://h.example.com", "https://127.0.0.1", "https://localhost/x", "nope"]) expect(await runLiveCheck(u, { fetchImpl: f })).toEqual({ state: "unreachable" });
    expect(calls).toBe(0);
  });
});

// ── test agents ────────────────────────────────────────────────────────────────────────────────────────────────
describe("internal smoke-test agents are recognised", () => {
  test("by name or by profile link", () => {
    for (const n of ["smoke802341", "smoke576904", "smoke489996", "SMOKE12", "Smoke7"]) expect(isTestAgent({ name: n })).toBe(true);
    expect(isTestAgent({ name: "real-agent", profileURI: "ipfs://smoke" })).toBe(true);
    expect(isTestAgent({ name: "real-agent", profileURI: "IPFS://SMOKE123" })).toBe(true);
    for (const n of ["Maliks_agent", "ARC Mainnet Sentinel", "smoke", "smoker1", "mysmoke12", ""]) expect(isTestAgent({ name: n })).toBe(false);
    expect(isTestAgent({ name: "ok", profileURI: "ipfs://bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi" })).toBe(false);
    expect(isTestAgent({})).toBe(false);
  });
});

// ── the filter hides only genuine test agents ─────────────────────────────────────────────────────────────────
describe("only a smoke name or an ipfs://smoke link hides an agent", () => {
  test("real agents stay visible, whatever they are called or link to", () => {
    for (const name of ["PulseRank Demo", "Sentinel", "Maliks_agent", "ARC Mainnet Sentinel", "Smoke Signals", "smoke-detector", "smoke12x", "x-smoke123", "smokeless", "agent #2"])
      expect(isTestAgent({ name })).toBe(false);
    for (const profileURI of ["", "https://example.com/agent.json", "ipfs://bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi", "ipfs://QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG", "data:application/json,%7B%22schema%22%3A%22pulserank-agent%2Fv1%22%7D"])
      expect(isTestAgent({ name: "Sentinel", profileURI })).toBe(false);
  });
  test("exactly the three named test agents and the ipfs://smoke link are hidden, whatever else about them", () => {
    for (const name of ["smoke802341", "smoke576904", "smoke489996"]) expect(isTestAgent({ name, profileURI: "https://example.com/real.json" })).toBe(true);
    expect(isTestAgent({ name: "Sentinel", profileURI: "ipfs://smoke" })).toBe(true);
    // the profile data link and the chain play no part: a smoke NAME is what hides them
    expect(isTestAgent({ name: "smoke489996", profileURI: "data:application/json,%7B%7D" })).toBe(true);
  });
});

describe("npm installs resolve on Vercel's own builder", () => {
  test("the root .npmrc turns on legacy-peer-deps, which plain `npm install` needs for this dependency tree", async () => {
    const rc = (await Bun.file(".npmrc").text()).trim().split("\n").map((l) => l.trim());
    expect(rc).toContain("legacy-peer-deps=true");
    expect(JSON.parse(await Bun.file("vercel.json").text()).installCommand).toContain("--legacy-peer-deps");   // still set for the app build
  });
});

describe("the public demo agents are shown, never hidden", () => {
  test("pulserank-demo-research (with its data: profile link) is not treated as a test agent", () => {
    const profileURI = `data:application/json,${encodeURIComponent(JSON.stringify({ schema: "pulserank-agent/v1", name: "PulseRank Demo Research" }))}`;
    expect(isTestAgent({ name: "pulserank-demo-research", profileURI })).toBe(false);
  });
  test("the example links in the README and docs point at the two demo passports", () => {
    const readme = readFileSync("README.md", "utf8"), doc = readFileSync("docs/PASSPORT.md", "utf8");
    for (const url of ["https://www.pulserank.tech/agent/84532/3", "https://www.pulserank.tech/agent/5042002/2"]) { expect(readme).toContain(url); expect(doc).toContain(url); }
    expect(readme + doc).not.toMatch(/agent\/84532\/2\b|agent\/5042002\/1\b/);          // those two are smoke agents
  });
});
