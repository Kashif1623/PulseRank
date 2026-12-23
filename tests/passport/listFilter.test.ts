import { describe, expect, test } from "bun:test";
import { anyVerified, availableCategories, facetsFromProfile, filterRows, type RowFacets } from "../../src/passport/listFilter";
import type { AgentProfile } from "../../src/passport/metadataFetch";

const rows = [{ agentId: 1n }, { agentId: 2n }, { agentId: 3n }, { agentId: 4n }];
const facets = new Map<string, RowFacets>([
  ["1", { categories: ["Trading", "Research"], tags: [], verified: true }],
  ["2", { categories: ["Trading"], tags: [], verified: false }],
  ["3", { categories: [], tags: ["x"], verified: true }],
]);   // agent 4 has no profile

describe("leaderboard filters", () => {
  test("no filter shows everyone, including agents without a profile", () => {
    expect(filterRows(rows, facets, { category: null, verifiedOnly: false })).toHaveLength(4);
  });
  test("a category shows only agents that declared it", () => {
    expect(filterRows(rows, facets, { category: "Trading", verifiedOnly: false }).map((r) => r.agentId)).toEqual([1n, 2n]);
    expect(filterRows(rows, facets, { category: "Coding", verifiedOnly: false })).toEqual([]);
  });
  test("verified only keeps agents whose website vouches; agents without a profile never qualify", () => {
    expect(filterRows(rows, facets, { category: null, verifiedOnly: true }).map((r) => r.agentId)).toEqual([1n, 3n]);
    expect(filterRows(rows, facets, { category: "Trading", verifiedOnly: true }).map((r) => r.agentId)).toEqual([1n]);
  });
  test("categories on offer exist only where tags exist, in a fixed order", () => {
    expect(availableCategories(facets)).toEqual(["Trading", "Research"]);
    expect(availableCategories(new Map())).toEqual([]);
    expect(availableCategories(new Map([["1", { categories: [], tags: ["a"], verified: false }]]))).toEqual([]);
  });
  test("the verified toggle appears only if someone is verified", () => {
    expect(anyVerified(facets)).toBe(true);
    expect(anyVerified(new Map([["2", facets.get("2")!]]))).toBe(false);
  });
  test("facets come only from a usable profile", () => {
    expect(facetsFromProfile(undefined)).toBeNull();
    expect(facetsFromProfile({ status: "none" })).toBeNull();
    expect(facetsFromProfile({ status: "error", reason: "x" })).toBeNull();
    const ok = { status: "ok", warnings: [], integrity: "no-hash", domain: { state: "verified", url: "u" }, data: { name: null, description: null, version: null, categories: ["Coding"], tags: ["t"], endpoints: {} } } as unknown as AgentProfile;
    expect(facetsFromProfile(ok)).toEqual({ categories: ["Coding"], tags: ["t"], verified: true });
    expect(facetsFromProfile({ ...ok, domain: { state: "unreachable", url: "u", reason: "x" } } as AgentProfile)?.verified).toBe(false);
  });
});
