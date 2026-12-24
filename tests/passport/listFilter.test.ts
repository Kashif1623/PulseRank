import { describe, expect, test } from "bun:test";
import { anyCheckable, anyVerified, availableCategories, facetsFromProfile, filterRows, type RowFacets } from "../../src/passport/listFilter";
import type { AgentProfile } from "../../src/passport/metadataFetch";

const rows = [{ agentId: 1n }, { agentId: 2n }, { agentId: 3n }, { agentId: 4n }];
const site = "https://a.example";
const facets = new Map<string, RowFacets>([
  ["1", { categories: ["Trading", "Research"], tags: [], origin: site, verified: true }],
  ["2", { categories: ["Trading"], tags: [], origin: site, verified: false }],
  ["3", { categories: [], tags: ["x"], origin: site, verified: true }],
]);   // agent 4 has no profile

describe("leaderboard filters", () => {
  test("no filter shows everyone, including agents without a profile", () => {
    expect(filterRows(rows, facets, { category: null, verifiedOnly: false })).toHaveLength(4);
  });
  test("a category shows only agents that declared it", () => {
    expect(filterRows(rows, facets, { category: "Trading", verifiedOnly: false }).map((r) => r.agentId)).toEqual([1n, 2n]);
    expect(filterRows(rows, facets, { category: "Coding", verifiedOnly: false })).toEqual([]);
  });
  test("verified only keeps agents whose website vouches; agents without a profile, or not asked yet, never qualify", () => {
    expect(filterRows(rows, facets, { category: null, verifiedOnly: true }).map((r) => r.agentId)).toEqual([1n, 3n]);
    expect(filterRows(rows, facets, { category: "Trading", verifiedOnly: true }).map((r) => r.agentId)).toEqual([1n]);
    const notAsked = new Map<string, RowFacets>([["1", { categories: ["Trading"], tags: [], origin: site, verified: null }]]);
    expect(filterRows([{ agentId: 1n }], notAsked, { category: null, verifiedOnly: true })).toEqual([]);
  });
  test("categories on offer exist only where tags exist, in a fixed order", () => {
    expect(availableCategories(facets)).toEqual(["Trading", "Research"]);
    expect(availableCategories(new Map())).toEqual([]);
    expect(availableCategories(new Map([["1", { categories: [], tags: ["a"], origin: null, verified: null }]]))).toEqual([]);
  });
  test("the website switch is offered whenever some profile names a website, before any site is asked", () => {
    expect(anyCheckable(new Map([["1", { categories: [], tags: [], origin: site, verified: null }]]))).toBe(true);
    expect(anyCheckable(new Map([["1", { categories: ["Coding"], tags: [], origin: null, verified: null }]]))).toBe(false);
    expect(anyVerified(facets)).toBe(true);
    expect(anyVerified(new Map([["2", facets.get("2")!]]))).toBe(false);
  });
  test("facets come only from a usable profile, and 'not asked' stays unknown rather than false", () => {
    expect(facetsFromProfile(undefined)).toBeNull();
    expect(facetsFromProfile({ status: "none" })).toBeNull();
    expect(facetsFromProfile({ status: "error", reason: "x" })).toBeNull();
    const base = { status: "ok", warnings: [], integrity: "no-hash", data: { name: null, description: null, version: null, categories: ["Coding"], tags: ["t"], endpoints: {} } };
    const notAsked = { ...base, domain: { state: "not-checked", origin: site } } as unknown as AgentProfile;
    expect(facetsFromProfile(notAsked)).toEqual({ categories: ["Coding"], tags: ["t"], origin: site, verified: null });
    const verified = { ...base, domain: { state: "verified", url: `${site}/.well-known/pulserank.json` } } as unknown as AgentProfile;
    expect(facetsFromProfile(verified)).toEqual({ categories: ["Coding"], tags: ["t"], origin: site, verified: true });
    const none = { ...base, domain: { state: "no-domain" } } as unknown as AgentProfile;
    expect(facetsFromProfile(none)).toEqual({ categories: ["Coding"], tags: ["t"], origin: null, verified: null });
    expect(facetsFromProfile({ ...base, domain: { state: "unreachable", url: `${site}/.well-known/pulserank.json`, reason: "x" } } as unknown as AgentProfile)?.verified).toBe(false);
  });
});
