// Category filter and "verified only" toggle for the V3 agent list. Both work only on what agents declared in their
// profile file; an agent without a profile simply has no category and is never shown under one.
import { CATEGORIES, type Category } from "./metadata";
import type { AgentProfile } from "./metadataFetch";

export interface RowFacets { categories: Category[]; tags: string[]; /** The agent's own website lists this agent. */ verified: boolean }

export function facetsFromProfile(p: AgentProfile | undefined): RowFacets | null {
  if (!p || p.status !== "ok") return null;
  return { categories: p.data.categories, tags: p.data.tags, verified: p.domain.state === "verified" };
}

/** Categories that at least one listed agent declared, in the fixed order. Empty means: show no filter at all. */
export function availableCategories(facets: ReadonlyMap<string, RowFacets>): Category[] {
  const used = new Set<Category>();
  for (const f of facets.values()) for (const c of f.categories) used.add(c);
  return CATEGORIES.filter((c) => used.has(c));
}

export function anyVerified(facets: ReadonlyMap<string, RowFacets>): boolean {
  for (const f of facets.values()) if (f.verified) return true;
  return false;
}

export interface ListFilter { category: Category | null; verifiedOnly: boolean }

export function filterRows<T extends { agentId: bigint }>(rows: readonly T[], facets: ReadonlyMap<string, RowFacets>, f: ListFilter): T[] {
  return rows.filter((r) => {
    if (!f.category && !f.verifiedOnly) return true;
    const x = facets.get(r.agentId.toString());
    if (!x) return false;                                    // no profile: cannot match a category or be verified
    if (f.category && !x.categories.includes(f.category)) return false;
    if (f.verifiedOnly && !x.verified) return false;
    return true;
  });
}
