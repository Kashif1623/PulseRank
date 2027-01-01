import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { NOT_VERIFIED_TEXT, OwnershipView, VERIFIED_TEXT } from "../../src/passport/OwnershipCard";
import { OWNERSHIP_SCHEMA, checkOwnership, evaluateOwnership, networkOf, ownershipCheckedText, ownershipFile, ownershipReasonText, type OwnershipState, type OwnershipWho } from "../../src/passport/ownership";

const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
const OWNER = "0x9dD4F35Db441DE4aD0a23e4862F273aB80737730";
const who: OwnershipWho = { chainId: 84532, agentId: 4n, owner: OWNER };
const good = { schema: OWNERSHIP_SCHEMA, agentId: "4", network: "eip155:84532", owner: OWNER };

describe("the file the owner copies", () => {
  test("it holds the agent id, the network and the owner wallet from the registry record, and nothing else", () => {
    const text = ownershipFile(who);
    expect(JSON.parse(text)).toEqual({ schema: "pulserank-ownership/v1", agentId: "4", network: "eip155:84532", owner: OWNER });
    expect(text.endsWith("\n")).toBe(true);
    expect(Object.keys(JSON.parse(text))).toEqual(["schema", "agentId", "network", "owner"]);
  });
  test("it uses the checksummed wallet even if the record gives lower case, and Arc Testnet gets its own network id", () => {
    expect(JSON.parse(ownershipFile({ ...who, owner: OWNER.toLowerCase() })).owner).toBe(OWNER);
    expect(JSON.parse(ownershipFile({ chainId: 5042002, agentId: 2n, owner: OWNER }))).toMatchObject({ agentId: "2", network: "eip155:5042002" });
    expect(networkOf(84532)).toBe("eip155:84532");
  });
  test("the file we show verifies against the same record (round trip)", () => {
    expect(evaluateOwnership(JSON.parse(ownershipFile(who)), who)).toEqual({ verified: true, reason: "ok" });
  });
});

describe("a file matches only if agent, network and owner all agree", () => {
  test("verified", () => {
    expect(evaluateOwnership(good, who).verified).toBe(true);
    expect(evaluateOwnership({ ...good, owner: OWNER.toLowerCase() }, who).verified).toBe(true);        // letter case of the wallet does not matter
    expect(evaluateOwnership({ ...good, agentId: 4 }, who).verified).toBe(true);                        // a number id is fine
    expect(evaluateOwnership({ ...good, note: "anything else is ignored", extra: { a: 1 } }, who).verified).toBe(true);
  });
  test("each wrong part is 'not verified', with its reason", () => {
    expect(evaluateOwnership({ ...good, agentId: "5" }, who)).toEqual({ verified: false, reason: "wrong_agent" });
    expect(evaluateOwnership({ ...good, agentId: "4.0" }, who)).toEqual({ verified: false, reason: "wrong_agent" });
    expect(evaluateOwnership({ ...good, agentId: undefined }, who)).toEqual({ verified: false, reason: "wrong_agent" });
    expect(evaluateOwnership({ ...good, network: "eip155:5042002" }, who)).toEqual({ verified: false, reason: "wrong_network" });   // Arc Testnet file on a Base Sepolia agent
    expect(evaluateOwnership({ ...good, network: "eip155:8453" }, who)).toEqual({ verified: false, reason: "wrong_network" });
    expect(evaluateOwnership({ ...good, network: 84532 }, who)).toEqual({ verified: false, reason: "wrong_network" });
    expect(evaluateOwnership({ ...good, owner: "0x0000000000000000000000000000000000000001" }, who)).toEqual({ verified: false, reason: "wrong_owner" });
    expect(evaluateOwnership({ ...good, owner: "not-an-address" }, who)).toEqual({ verified: false, reason: "wrong_owner" });
  });
  test("the owner is required: a file that only names the agent proves nothing", () => {
    const noOwner: Record<string, unknown> = { ...good };
    delete noOwner.owner;
    expect(evaluateOwnership(noOwner, who)).toEqual({ verified: false, reason: "no_owner" });
    expect(evaluateOwnership({ ...good, owner: "" }, who).reason).toBe("no_owner");
    expect(evaluateOwnership({ ...good, owner: null }, who).reason).toBe("no_owner");
  });
  test("not a PulseRank file, or not an object at all", () => {
    for (const v of [null, undefined, 5, "text", [], [good], true]) expect(evaluateOwnership(v, who)).toEqual({ verified: false, reason: "not_an_object" });
    expect(evaluateOwnership({ ...good, schema: "other/v1" }, who)).toEqual({ verified: false, reason: "wrong_schema" });
    expect(evaluateOwnership({ agentId: "4", network: "eip155:84532", owner: OWNER }, who)).toEqual({ verified: false, reason: "wrong_schema" });
  });
  test("the older vouch-file shape counts only when its entry for this agent also carries the owner", () => {
    const entry = { chainId: 84532, agentId: "4", owner: OWNER };
    expect(evaluateOwnership({ schema: "pulserank-domain/v1", agents: [{ chainId: 84532, agentId: "9" }, entry] }, who).verified).toBe(true);
    expect(evaluateOwnership({ schema: "pulserank-domain/v1", agents: [{ chainId: 84532, agentId: "4" }] }, who)).toEqual({ verified: false, reason: "no_owner" });
    expect(evaluateOwnership({ schema: "pulserank-domain/v1", agents: [{ ...entry, chainId: 5042002 }] }, who).verified).toBe(false);
    expect(evaluateOwnership({ schema: "pulserank-domain/v1", agents: [{ ...entry, owner: "0x0000000000000000000000000000000000000001" }] }, who)).toEqual({ verified: false, reason: "wrong_owner" });
    expect(evaluateOwnership({ schema: "pulserank-domain/v1", agents: [] }, who)).toEqual({ verified: false, reason: "wrong_agent" });
  });
});

describe("reading the file through our server function", () => {
  const answer = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;
  const found = (json: unknown) => ({ ok: true, found: true, checkedAt: "2027-01-01T12:00:00.000Z", url: "https://agent.example.com/.well-known/pulserank.json", json });
  const missing = (reason: string) => ({ ok: true, found: false, checkedAt: "2027-01-01T12:00:00.000Z", url: "https://agent.example.com/.well-known/pulserank.json", reason });
  const nowIso = () => "2027-01-01T12:00:05.000Z";

  test("a matching file is verified, with the time checked", async () => {
    expect(await checkOwnership("https://agent.example.com", who, { fetchImpl: answer(found(good)), nowIso })).toEqual({ state: "verified", checkedAt: "2027-01-01T12:00:00.000Z", url: "https://agent.example.com/.well-known/pulserank.json" });
  });
  test("the page asks only our own function, with one GET, and never the agent's site directly", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    await checkOwnership("https://agent.example.com", who, { fetchImpl: (async (u: RequestInfo | URL, init?: RequestInit) => { calls.push({ url: String(u), init }); return new Response(JSON.stringify(found(good))); }) as typeof fetch });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("/api/site-check?url=https%3A%2F%2Fagent.example.com&file=pulserank");
    expect(calls[0].init).toMatchObject({ method: "GET", credentials: "same-origin", cache: "no-store" });
  });
  test("a file that does not match, is missing or is broken is 'not verified' with the reason, never an error", async () => {
    const wrong = await checkOwnership("https://agent.example.com", who, { fetchImpl: answer(found({ ...good, owner: "0x0000000000000000000000000000000000000001" })), nowIso });
    expect(wrong).toMatchObject({ state: "not_verified", reason: "mismatch", detail: "wrong_owner" });
    expect(await checkOwnership("https://agent.example.com", who, { fetchImpl: answer(missing("not_found")) })).toMatchObject({ state: "not_verified", reason: "file_missing" });
    expect(await checkOwnership("https://agent.example.com", who, { fetchImpl: answer(missing("not_json")) })).toMatchObject({ reason: "file_invalid" });
    expect(await checkOwnership("https://agent.example.com", who, { fetchImpl: answer(missing("too_large")) })).toMatchObject({ reason: "file_invalid" });
    expect(await checkOwnership("https://agent.example.com", who, { fetchImpl: answer(found("just text")) })).toMatchObject({ reason: "file_invalid" });
    for (const r of ["blocked", "dns", "timeout", "error", "too_many_redirects"]) expect(await checkOwnership("https://agent.example.com", who, { fetchImpl: answer(missing(r)) })).toMatchObject({ state: "not_verified", reason: "unreachable" });
  });
  test("no website, a missing function, a failed request or a garbled answer all read 'not verified'", async () => {
    expect(await checkOwnership(null, who, { fetchImpl: answer(found(good)) })).toEqual({ state: "not_verified", reason: "no_website" });
    for (const f of [answer({}, 404), answer({}, 503), answer({ ok: false }), answer("x"), (async () => { throw new Error("offline"); }) as typeof fetch]) {
      expect(await checkOwnership("https://agent.example.com", who, { fetchImpl: f, nowIso })).toMatchObject({ state: "not_verified", reason: "unavailable" });
    }
  });
  test("a site can never make the page say 'verified' by answering in the function's format: only the parsed file counts", async () => {
    expect(await checkOwnership("https://agent.example.com", who, { fetchImpl: answer({ ok: true, found: true, verified: true, json: { verified: true } }) })).toMatchObject({ state: "not_verified" });
  });
});

describe("what the page shows", () => {
  const render = (state: OwnershipState | undefined, o: { loading?: boolean; origin?: string | null } = {}) =>
    renderToStaticMarkup(<OwnershipView state={state} loading={o.loading ?? false} origin={o.origin === undefined ? "https://agent.example.com" : o.origin} who={who} chainName="Base Sepolia" />);
  test("verified says 'Website verified by owner' and the time checked, without the how-to", () => {
    const h = render({ state: "verified", checkedAt: "2027-01-01T12:00:00.000Z", url: "u" });
    expect(VERIFIED_TEXT).toBe("Website verified by owner");
    expect(h).toContain(VERIFIED_TEXT);
    expect(h).toContain("Checked 2027-01-01 12:00 UTC");
    expect(h).not.toContain("data-ownership-howto");
    expect(h).not.toContain(NOT_VERIFIED_TEXT);
  });
  test("not verified says 'Not verified', why, and shows the exact file to copy with the agent's own values", () => {
    const h = render({ state: "not_verified", reason: "file_missing", checkedAt: "2027-01-01T12:00:00.000Z" });
    expect(NOT_VERIFIED_TEXT).toBe("Not verified");
    expect(h).toContain("Not verified");
    expect(h).toContain(ownershipReasonText("file_missing"));
    expect(h).toContain("For the owner of this agent");
    expect(h).toContain("https://agent.example.com/.well-known/pulserank.json");
    expect(h).toContain("agent #4 on Base Sepolia (eip155:84532)");
    const file = h.match(/data-ownership-file[^>]*>([\s\S]*?)<\/pre>/)?.[1] ?? "";
    expect(JSON.parse(file.replace(/&quot;/g, '"'))).toEqual({ schema: "pulserank-ownership/v1", agentId: "4", network: "eip155:84532", owner: OWNER });
    expect(h).toContain("Copy the file");
  });
  test("every reason has words, and none reads like an error", () => {
    for (const r of ["no_website", "file_missing", "file_invalid", "mismatch", "unreachable", "unavailable"] as const) {
      const t = ownershipReasonText(r);
      expect(t.length).toBeGreaterThan(10);
      expect(t).not.toMatch(/exception|stack|undefined|null/i);
      expect(render({ state: "not_verified", reason: r })).toContain(t.replace(/'/g, "&#x27;"));
    }
  });
  test("no website: says so and still shows the file, with a placeholder address", () => {
    const h = render({ state: "not_verified", reason: "no_website" }, { origin: null });
    expect(h).toContain("https://your-site/.well-known/pulserank.json");
  });
  test("while checking it says so and shows no verdict", () => {
    const h = render(undefined, { loading: true });
    expect(h).toContain("Checking the website");
    expect(h).not.toContain(NOT_VERIFIED_TEXT);
    expect(h).not.toContain(VERIFIED_TEXT);
  });
  test("it says it is informational and never changes the score", () => {
    expect(render(undefined, { loading: true })).toContain("never changes the PulseRank score");
    expect(ownershipCheckedText(undefined)).toBeNull();
    expect(ownershipCheckedText("nope")).toBeNull();
  });
});

describe("wiring", () => {
  test("the passport shows it after the profile, from the profile's website, with the registry owner; the score code never sees it", () => {
    const page = read("src/passport/PassportPage.tsx");
    expect(page.indexOf("<OwnershipCard")).toBeGreaterThan(page.indexOf("<ProfileCard"));
    expect(page).toContain("owner={data.snapshot.owner}");
    expect(page).toContain("domainToCheck(profile.data.data)");
    for (const f of ["src/passport/compute.ts", "src/passport/scoreEvidence.ts", "src/scoreDisplay.ts", "src/passport/list.ts"]) expect(read(f)).not.toMatch(/ownership/i);
  });
  test("the browser never fetches the agent's website for this check", () => {
    const s = read("src/passport/ownership.ts");
    expect(s.match(/fetchImpl \?\? fetch\)\(/g)).toHaveLength(1);
    expect(s).toContain("SITE_CHECK_ENDPOINT");
  });
});
