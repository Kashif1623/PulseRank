import { describe, expect, test } from "bun:test";
import { keccak256, toBytes } from "viem";
import { isPublicHost, metadataSource, safeHttpsUrl, safeIpfsUrl, safeLink, safeOrigin } from "../../src/passport/safeUrl";
import {
  DOMAIN_SCHEMA, METADATA_SCHEMA, domainToCheck, evaluateWellKnown, integrityOf, parseAgentMetadata, wellKnownUrl, type AgentIdentity,
} from "../../src/passport/metadata";
import { loadAgentProfile } from "../../src/passport/metadataFetch";

const CID0 = "QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG";
const CID1 = "bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi";

describe("safe URLs: only https and ipfs become clickable", () => {
  test("accepts normal https links and normalises them", () => {
    expect(safeHttpsUrl("https://example.com/a?b=1")).toBe("https://example.com/a?b=1");
    expect(safeHttpsUrl("  https://Example.COM  ")).toBe("https://example.com/");
    expect(safeHttpsUrl("https://sub.example.co.uk:443/x")).toBe("https://sub.example.co.uk/x");
  });
  test.each([
    "http://example.com", "javascript:alert(1)", "data:text/html,<script>1</script>", "//evil.com", "ftp://example.com/x",
    "https://user:pw@example.com", "https://user@example.com", "https://example.com:8443/x",
    "https://localhost/x", "https://foo.localhost", "https://intranet", "https://nas.local", "https://svc.internal/x",
    "https://127.0.0.1/x", "https://10.0.0.5/x", "https://192.168.1.2/x", "https://172.16.0.1/x", "https://172.31.255.255/x",
    "https://169.254.169.254/latest", "https://100.64.0.1/x", "https://0.0.0.0/x", "https://[::1]/x", "https://999.1.1.1/x",
    "https://exa mple.com", "https://example.com/a b", "https://example.com/<x>", "https://example.com/\\x", "", "   ",
  ])("rejects %p", (u) => expect(safeHttpsUrl(u)).toBeNull());
  test("rejects non-strings and very long input", () => {
    expect(safeHttpsUrl(undefined)).toBeNull();
    expect(safeHttpsUrl(42)).toBeNull();
    expect(safeHttpsUrl({})).toBeNull();
    expect(safeHttpsUrl(`https://example.com/${"a".repeat(3000)}`)).toBeNull();
  });
  test("public host check", () => {
    expect(isPublicHost("example.com")).toBe(true);
    expect(isPublicHost("172.15.0.1")).toBe(true);   // just outside the private block
    expect(isPublicHost("172.32.0.1")).toBe(true);
    expect(isPublicHost("8.8.8.8")).toBe(true);
    expect(isPublicHost("10.1.1.1")).toBe(false);
  });
  test("ipfs links open through the gateway; bad ids and paths are refused", () => {
    expect(safeIpfsUrl(`ipfs://${CID0}`)).toBe(`https://ipfs.io/ipfs/${CID0}`);
    expect(safeIpfsUrl(`ipfs://${CID1}/meta/agent.json`)).toBe(`https://ipfs.io/ipfs/${CID1}/meta/agent.json`);
    for (const bad of ["ipfs://notacid", `ipfs://${CID0}/../x`.replace("/../x", "/a\\b"), "ipfs://", `ipfs://${CID0}?x=1`, "https://ipfs.io/ipfs/x", `ipfs://${CID0}/a b`]) expect(safeIpfsUrl(bad)).toBeNull();
  });
  test("safeLink: https or ipfs, nothing else", () => {
    expect(safeLink("https://example.com")).toBe("https://example.com/");
    expect(safeLink(`ipfs://${CID0}`)).toContain("ipfs.io");
    expect(safeLink("javascript:void(0)")).toBeNull();
    expect(safeLink("eip155:1:0xabc/7")).toBeNull();
    expect(safeLink("mailto:a@b.co")).toBeNull();
  });
  test("origin is only returned for safe https", () => {
    expect(safeOrigin("https://example.com/deep/path?q=1")).toBe("https://example.com");
    expect(safeOrigin("http://example.com")).toBeNull();
    expect(safeOrigin("https://10.0.0.1/")).toBeNull();
  });
  test("profile sources: https, ipfs and inline JSON; nothing else is opened", () => {
    expect(metadataSource("https://example.com/a.json")).toEqual({ kind: "https", url: "https://example.com/a.json" });
    expect(metadataSource(`ipfs://${CID0}`)?.kind).toBe("ipfs");
    expect(metadataSource(`data:application/json,${encodeURIComponent('{"a":1}')}`)).toEqual({ kind: "data", json: '{"a":1}' });
    expect(metadataSource(`data:application/json;base64,${btoa('{"b":2}')}`)).toEqual({ kind: "data", json: '{"b":2}' });
    for (const bad of ["data:text/html,<b>", "http://example.com/a.json", "javascript:1", "file:///etc/passwd", "", "ipfs://bad"]) expect(metadataSource(bad)).toBeNull();
  });
});

const GOOD = {
  schema: METADATA_SCHEMA, name: "Sentinel", description: "Watches things.", version: "1.2.0",
  categories: ["Monitoring", "research", "Monitoring", "Cooking"], tags: ["Defi", "solana", "bad tag!", "defi"],
  endpoints: { a2a: "https://agent.example.com/a2a", mcp: "http://insecure.example.com/mcp", health: "https://agent.example.com/health", website: "https://agent.example.com", repo: "javascript:alert(1)" },
  extra: { ignored: true },
};

describe("pulserank-agent/v1 parsing", () => {
  test("keeps valid fields, drops bad ones, and says why", () => {
    const r = parseAgentMetadata(JSON.stringify(GOOD));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data.name).toBe("Sentinel");
    expect(r.data.version).toBe("1.2.0");
    expect(r.data.categories).toEqual(["Monitoring", "Research"]);       // case-insensitive, de-duplicated, unknown dropped
    expect(r.data.tags).toEqual(["defi", "solana"]);                     // lower-cased, de-duplicated, bad dropped
    expect(r.data.endpoints.a2a).toBe("https://agent.example.com/a2a");
    expect(r.data.endpoints.mcp).toBeUndefined();                        // http is not allowed
    expect(r.data.endpoints.repo).toBeUndefined();                       // javascript: is not allowed
    expect(r.warnings.join(" ")).toMatch(/unknown category/);
    expect(r.warnings.join(" ")).toMatch(/endpoint mcp ignored/);
    expect((r.data as unknown as Record<string, unknown>).extra).toBeUndefined();
  });
  test("a minimal file is fine", () => {
    const r = parseAgentMetadata(JSON.stringify({ schema: METADATA_SCHEMA }));
    expect(r).toEqual({ ok: true, data: { name: null, description: null, version: null, categories: [], tags: [], endpoints: {} }, warnings: [] });
  });
  test("text is cleaned and capped", () => {
    const r = parseAgentMetadata(JSON.stringify({ schema: METADATA_SCHEMA, description: `a\u0000b\n\nc${"x".repeat(900)}`, name: "n".repeat(200) }));
    expect(r.ok && r.data.description!.length).toBe(500);
    expect(r.ok && r.data.description!.startsWith("a b c")).toBe(true);
    expect(r.ok && r.data.name!.length).toBe(64);
  });
  test("at most 8 tags", () => {
    const tags = Array.from({ length: 20 }, (_, i) => `t${i}`);
    const r = parseAgentMetadata(JSON.stringify({ schema: METADATA_SCHEMA, tags }));
    expect(r.ok && r.data.tags.length).toBe(8);
  });
  test("refuses other schemas, bad JSON, non-objects, wrong types and oversized files", () => {
    expect(parseAgentMetadata(JSON.stringify({ schema: "erc8004/x" }))).toEqual({ ok: false, error: "Not a pulserank-agent/v1 file." });
    expect(parseAgentMetadata("{not json").ok).toBe(false);
    expect(parseAgentMetadata("[1,2]").ok).toBe(false);
    expect(parseAgentMetadata("null").ok).toBe(false);
    expect(parseAgentMetadata(42).ok).toBe(false);
    expect(parseAgentMetadata(JSON.stringify({ schema: METADATA_SCHEMA, pad: "x".repeat(60_000) })).ok).toBe(false);
    const odd = parseAgentMetadata(JSON.stringify({ schema: METADATA_SCHEMA, categories: "Trading", tags: 5, endpoints: [1] }));
    expect(odd.ok && odd.warnings.length).toBe(3);
  });
});

describe("integrity and domain checks", () => {
  const text = JSON.stringify(GOOD);
  test("the stored hash matches the exact bytes", () => {
    const h = keccak256(toBytes(text));
    expect(integrityOf(text, h)).toBe("match");
    expect(integrityOf(text + " ", h)).toBe("mismatch");
    expect(integrityOf(text, "0x" + "0".repeat(64))).toBe("no-hash");
    expect(integrityOf(toBytes(text), h.toUpperCase().replace("0X", "0x"))).toBe("match");
  });
  test("the domain to ask is the agent's own https site", () => {
    const r = parseAgentMetadata(text);
    if (!r.ok) throw new Error("fixture");
    expect(domainToCheck(r.data)).toBe("https://agent.example.com");
    expect(wellKnownUrl("https://agent.example.com/")).toBe("https://agent.example.com/.well-known/pulserank.json");
    expect(domainToCheck({ ...r.data, endpoints: {} })).toBeNull();
  });
  const who: AgentIdentity = { chainId: 84532, agentId: 2n, owner: "0xAbC0000000000000000000000000000000000001", registry: "0x25d07449B5C460b5c9290Aa1266f5f7B141F7f43" };
  const file = (agents: unknown[], schema = DOMAIN_SCHEMA) => ({ schema, agents });
  test("verified only when the site names THIS agent on THIS chain", () => {
    expect(evaluateWellKnown(file([{ chainId: 84532, agentId: "2" }]), who)).toBe("verified");
    expect(evaluateWellKnown(file([{ chainId: 84532, agentId: 2, owner: who.owner.toLowerCase() }]), who)).toBe("verified");
    expect(evaluateWellKnown(file([{ chainId: 1, agentId: "7" }, { chainId: 84532, agentId: "2", registry: who.registry }]), who)).toBe("verified");
  });
  test("other agents, other chains, other owners or registries do not vouch", () => {
    expect(evaluateWellKnown(file([{ chainId: 84532, agentId: "3" }]), who)).toBe("mismatch");
    expect(evaluateWellKnown(file([{ chainId: 5042002, agentId: "2" }]), who)).toBe("mismatch");
    expect(evaluateWellKnown(file([{ chainId: 84532, agentId: "2", owner: "0x" + "9".repeat(40) }]), who)).toBe("mismatch");
    expect(evaluateWellKnown(file([{ chainId: 84532, agentId: "2", registry: "0x" + "8".repeat(40) }]), who)).toBe("mismatch");
    expect(evaluateWellKnown(file([]), who)).toBe("mismatch");
  });
  test("a file that is not a domain file is invalid", () => {
    for (const j of [null, 5, "x", [], { agents: [] }, file([{ chainId: 84532, agentId: "2" }], "other/v1"), { schema: DOMAIN_SCHEMA }]) expect(evaluateWellKnown(j, who)).toBe("invalid");
  });
});

describe("loading a profile (mock network)", () => {
  const who: AgentIdentity = { chainId: 84532, agentId: 2n, owner: "0xAbC0000000000000000000000000000000000001", registry: "0x25d07449B5C460b5c9290Aa1266f5f7B141F7f43" };
  const body = JSON.stringify(GOOD);
  const hash = keccak256(toBytes(body));
  const mk = (routes: Record<string, () => Response>) => (async (url: string) => {
    const r = routes[url];
    if (!r) throw new TypeError("fetch failed");
    return r();
  }) as unknown as typeof fetch;
  const ok = (text: string) => () => new Response(text);

  test("nothing set", async () => {
    expect(await loadAgentProfile({ profileURI: "", profileHash: hash, who })).toEqual({ status: "none" });
  });
  test("an unsafe link is not opened", async () => {
    const r = await loadAgentProfile({ profileURI: "http://example.com/a.json", profileHash: hash, who }, { fetchImpl: mk({}) });
    expect(r.status).toBe("error");
  });
  test("verified: hash matches and the site names this agent", async () => {
    const f = mk({
      "https://example.com/a.json": ok(body),
      "https://agent.example.com/.well-known/pulserank.json": ok(JSON.stringify({ schema: DOMAIN_SCHEMA, agents: [{ chainId: 84532, agentId: "2" }] })),
    });
    const r = await loadAgentProfile({ profileURI: "https://example.com/a.json", profileHash: hash, who }, { fetchImpl: f });
    expect(r.status === "ok" && r.integrity).toBe("match");
    expect(r.status === "ok" && r.domain.state).toBe("verified");
    expect(r.status === "ok" && r.data.name).toBe("Sentinel");
  });
  test("the site not allowing a browser read is 'unreachable', never 'failed' or 'verified'", async () => {
    const f = mk({ "https://example.com/a.json": ok(body) });
    const r = await loadAgentProfile({ profileURI: "https://example.com/a.json", profileHash: hash, who }, { fetchImpl: f });
    expect(r.status === "ok" && r.domain.state).toBe("unreachable");
  });
  test("a site that answers 'no such file' (404) is a neutral 'no file', unlike one that cannot be read at all", async () => {
    const f = mk({ "https://example.com/a.json": ok(body), "https://agent.example.com/.well-known/pulserank.json": () => new Response("nope", { status: 404 }) });
    const r = await loadAgentProfile({ profileURI: "https://example.com/a.json", profileHash: hash, who }, { fetchImpl: f });
    expect(r.status === "ok" && r.domain.state).toBe("no-file");
    const f500 = mk({ "https://example.com/a.json": ok(body), "https://agent.example.com/.well-known/pulserank.json": () => new Response("err", { status: 500 }) });
    const r2 = await loadAgentProfile({ profileURI: "https://example.com/a.json", profileHash: hash, who }, { fetchImpl: f500 });
    expect(r2.status === "ok" && r2.domain.state).toBe("unreachable");
  });
  test("another agent's file does not verify this one", async () => {
    const f = mk({
      "https://example.com/a.json": ok(body),
      "https://agent.example.com/.well-known/pulserank.json": ok(JSON.stringify({ schema: DOMAIN_SCHEMA, agents: [{ chainId: 84532, agentId: "9" }] })),
    });
    const r = await loadAgentProfile({ profileURI: "https://example.com/a.json", profileHash: "0x" + "0".repeat(64), who }, { fetchImpl: f });
    expect(r.status === "ok" && r.domain.state).toBe("mismatch");
    expect(r.status === "ok" && r.integrity).toBe("no-hash");
  });
  test("changed file: the hash does not match", async () => {
    const f = mk({ "https://example.com/a.json": ok(body + " ") });
    const r = await loadAgentProfile({ profileURI: "https://example.com/a.json", profileHash: hash, who }, { fetchImpl: f });
    expect(r.status === "ok" && r.integrity).toBe("mismatch");
  });
  test("inline data links need no network", async () => {
    const r = await loadAgentProfile({ profileURI: `data:application/json,${encodeURIComponent(JSON.stringify({ schema: METADATA_SCHEMA, name: "Inline" }))}`, profileHash: "0x" + "0".repeat(64), who }, { fetchImpl: mk({}) });
    expect(r.status === "ok" && r.data.name).toBe("Inline");
    expect(r.status === "ok" && r.domain.state).toBe("no-domain");
  });
  test("errors: HTTP 404, not the schema, too large", async () => {
    expect((await loadAgentProfile({ profileURI: "https://example.com/a.json", profileHash: hash, who }, { fetchImpl: mk({ "https://example.com/a.json": () => new Response("no", { status: 404 }) }) })).status).toBe("error");
    expect((await loadAgentProfile({ profileURI: "https://example.com/a.json", profileHash: hash, who }, { fetchImpl: mk({ "https://example.com/a.json": ok('{"schema":"other"}') }) })).status).toBe("error");
    expect((await loadAgentProfile({ profileURI: "https://example.com/a.json", profileHash: hash, who }, { fetchImpl: mk({ "https://example.com/a.json": ok("x".repeat(60_000)) }) })).status).toBe("error");
  });
});
