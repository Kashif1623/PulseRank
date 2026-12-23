// pulserank-agent/v1: the optional JSON an agent can point its profile link at. Everything in it is written by the
// agent, so it is shown as "self-declared" unless the agent's own website vouches for it (see evaluateWellKnown).
// Full schema: docs/METADATA-SCHEMA.md
import { keccak256, toBytes, type Hex } from "viem";
import { safeHttpsUrl, safeOrigin } from "./safeUrl";

export const METADATA_SCHEMA = "pulserank-agent/v1";
export const DOMAIN_SCHEMA = "pulserank-domain/v1";
export const WELL_KNOWN_PATH = "/.well-known/pulserank.json";
export const MAX_METADATA_BYTES = 50_000;

export const CATEGORIES = ["General", "Trading", "Research", "Coding", "Monitoring", "Automation", "Other"] as const;
export type Category = (typeof CATEGORIES)[number];
export const ENDPOINT_KEYS = ["a2a", "mcp", "health", "website", "docs", "repo"] as const;
export type EndpointKey = (typeof ENDPOINT_KEYS)[number];

export interface AgentMetadataV1 {
  name: string | null;
  description: string | null;
  version: string | null;
  categories: Category[];
  tags: string[];
  /** Only endpoints that passed the HTTPS safety check. */
  endpoints: Partial<Record<EndpointKey, string>>;
}
export type ParsedMetadata =
  | { ok: true; data: AgentMetadataV1; warnings: string[] }
  | { ok: false; error: string };

function cleanText(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  // Drop control characters (keep newline and tab out of one-line fields), trim, cap the length.
  // eslint-disable-next-line no-control-regex
  const s = v.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim();
  return s.length === 0 ? null : s.slice(0, max);
}

/** Parses and sanitises the JSON text. Unknown fields are ignored; bad values are dropped with a warning. */
export function parseAgentMetadata(text: unknown): ParsedMetadata {
  if (typeof text !== "string") return { ok: false, error: "The profile link did not return text." };
  if (text.length > MAX_METADATA_BYTES) return { ok: false, error: "The profile file is too large." };
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return { ok: false, error: "The profile file is not valid JSON." }; }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "The profile file is not a JSON object." };
  const o = raw as Record<string, unknown>;
  if (o.schema !== METADATA_SCHEMA) return { ok: false, error: `Not a ${METADATA_SCHEMA} file.` };

  const warnings: string[] = [];
  const name = cleanText(o.name, 64);
  const description = cleanText(o.description, 500);
  const version = cleanText(o.version, 32);

  const categories: Category[] = [];
  if (o.categories !== undefined) {
    if (!Array.isArray(o.categories)) warnings.push("categories must be a list");
    else {
      for (const c of o.categories.slice(0, 10)) {
        const hit = typeof c === "string" ? CATEGORIES.find((k) => k.toLowerCase() === c.trim().toLowerCase()) : undefined;
        if (!hit) warnings.push(`unknown category ignored: ${String(c).slice(0, 24)}`);
        else if (!categories.includes(hit)) categories.push(hit);
      }
    }
  }

  const tags: string[] = [];
  if (o.tags !== undefined) {
    if (!Array.isArray(o.tags)) warnings.push("tags must be a list");
    else {
      for (const t of o.tags) {
        const tag = typeof t === "string" ? t.trim().toLowerCase() : "";
        if (!/^[a-z0-9][a-z0-9-]{0,23}$/.test(tag)) { warnings.push(`tag ignored: ${String(t).slice(0, 24)}`); continue; }
        if (!tags.includes(tag)) tags.push(tag);
        if (tags.length >= 8) break;
      }
    }
  }

  const endpoints: AgentMetadataV1["endpoints"] = {};
  if (o.endpoints !== undefined) {
    if (o.endpoints === null || typeof o.endpoints !== "object" || Array.isArray(o.endpoints)) warnings.push("endpoints must be an object");
    else {
      for (const key of ENDPOINT_KEYS) {
        const v = (o.endpoints as Record<string, unknown>)[key];
        if (v === undefined) continue;
        const safe = safeHttpsUrl(v);
        if (safe) endpoints[key] = safe;
        else warnings.push(`endpoint ${key} ignored (it must be a public https link)`);
      }
    }
  }
  return { ok: true, data: { name, description, version, categories, tags, endpoints }, warnings };
}

/** keccak256 of the exact bytes the profile link returned, compared with the hash stored on chain. */
export function integrityOf(bytes: Uint8Array | string, onchainHash: string): "match" | "mismatch" | "no-hash" {
  const zero = /^0x0{64}$/i.test(onchainHash);
  if (!onchainHash || zero) return "no-hash";
  const body = typeof bytes === "string" ? toBytes(bytes) : bytes;
  return keccak256(body as Hex | Uint8Array).toLowerCase() === onchainHash.toLowerCase() ? "match" : "mismatch";
}

/** The agent's own site, from which /.well-known/pulserank.json is asked. */
export function domainToCheck(meta: AgentMetadataV1): string | null {
  return safeOrigin(meta.endpoints.website) ?? safeOrigin(meta.endpoints.a2a) ?? safeOrigin(meta.endpoints.mcp) ?? null;
}

export function wellKnownUrl(origin: string): string {
  return `${origin.replace(/\/+$/, "")}${WELL_KNOWN_PATH}`;
}

export interface AgentIdentity { chainId: number; agentId: bigint; owner: string; registry: string }
export type DomainState = "verified" | "mismatch" | "invalid";

/**
 * The site's file must name THIS agent on THIS chain (and, when it gives an owner or registry, they must match the
 * chain). A file that names other agents, or none, does not vouch for this one.
 */
export function evaluateWellKnown(json: unknown, who: AgentIdentity): DomainState {
  if (json === null || typeof json !== "object" || Array.isArray(json)) return "invalid";
  const o = json as Record<string, unknown>;
  if (o.schema !== DOMAIN_SCHEMA || !Array.isArray(o.agents)) return "invalid";
  const eq = (a: unknown, b: string) => typeof a === "string" && a.toLowerCase() === b.toLowerCase();
  for (const entry of o.agents.slice(0, 200)) {
    if (entry === null || typeof entry !== "object") continue;
    const e = entry as Record<string, unknown>;
    const chainOk = Number(e.chainId) === who.chainId;
    const idOk = typeof e.agentId === "string" || typeof e.agentId === "number" ? String(e.agentId) === who.agentId.toString() : false;
    if (!chainOk || !idOk) continue;
    if (e.owner !== undefined && !eq(e.owner, who.owner)) continue;
    if (e.registry !== undefined && !eq(e.registry, who.registry)) continue;
    return "verified";
  }
  return "mismatch";
}
