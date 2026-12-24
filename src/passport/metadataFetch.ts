// Reads an agent's profile file and, if it points at a website, that website's /.well-known/pulserank.json.
// Nothing here can make a stat verified: it only says whether the agent's own claims are backed by its own domain.
import {
  METADATA_SCHEMA, domainToCheck, evaluateWellKnown, integrityOf, parseAgentMetadata, wellKnownUrl,
  type AgentIdentity, type AgentMetadataV1, type DomainState,
} from "./metadata";
import { MAX_METADATA_BYTES } from "./metadata";
import { metadataSource, safeHttpsUrl } from "./safeUrl";

export type DomainCheck =
  | { state: DomainState; url: string }
  | { state: "unreachable"; url: string; reason: string }
  | { state: "no-domain" }
  /** The site answered that it hosts no /.well-known/pulserank.json. Normal for most sites; it simply backs nothing. */
  | { state: "no-file"; url: string }
  /** Not asked yet (the agents list does not ask until a visitor turns the vouch filter on). */
  | { state: "not-checked"; origin: string };

export type AgentProfile =
  | { status: "none" }
  | { status: "error"; reason: string }
  | { status: "ok"; data: AgentMetadataV1; warnings: string[]; integrity: "match" | "mismatch" | "no-hash"; domain: DomainCheck };

export interface FetchDeps { fetchImpl?: typeof fetch; timeoutMs?: number; /** Read the profile only; leave the website check for later. */ skipDomain?: boolean }

async function fetchCapped(url: string, maxBytes: number, deps: FetchDeps): Promise<Uint8Array> {
  const f = deps.fetchImpl ?? fetch;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), deps.timeoutMs ?? 6000);
  try {
    const res = await f(url, { signal: ctl.signal, credentials: "omit", referrerPolicy: "no-referrer", headers: { accept: "application/json" } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.length > maxBytes) throw new Error("file too large");
    return buf;
  } finally { clearTimeout(timer); }
}

/** Asks the agent's own site whether it vouches for this agent (see METADATA-SCHEMA.md). */
export async function checkWellKnown(origin: string, who: AgentIdentity, deps: FetchDeps = {}): Promise<DomainCheck> {
  const url = wellKnownUrl(origin);
  if (!safeHttpsUrl(url)) return { state: "no-domain" };
  try {
    const body = await fetchCapped(url, 20_000, deps);
    let json: unknown = null;
    try { json = JSON.parse(new TextDecoder().decode(body)); } catch { json = null; }
    return { state: evaluateWellKnown(json, who), url };
  } catch (e) {
    const reason = e instanceof Error ? e.message : "network error";
    // The site answered "no such file": nothing is vouched for, and that is not an error. Every other failure is most often the site not
    // allowing a browser to read the file (CORS), which is not proof of anything.
    return /^HTTP (404|410)$/.test(reason) ? { state: "no-file", url } : { state: "unreachable", url, reason };
  }
}

export async function loadAgentProfile(
  p: { profileURI: string; profileHash: string; who: AgentIdentity }, deps: FetchDeps = {},
): Promise<AgentProfile> {
  if (!p.profileURI || p.profileURI.trim() === "") return { status: "none" };
  const src = metadataSource(p.profileURI);
  if (!src) return { status: "error", reason: "The profile link is not a safe https, ipfs or data link, so it was not opened." };
  let bytes: Uint8Array;
  try {
    bytes = src.kind === "data" ? new TextEncoder().encode(src.json) : await fetchCapped(src.url, MAX_METADATA_BYTES, deps);
  } catch (e) {
    return { status: "error", reason: `Could not read the profile file (${e instanceof Error ? e.message : "network error"}).` };
  }
  const text = new TextDecoder().decode(bytes);
  const parsed = parseAgentMetadata(text);
  if (!parsed.ok) return { status: "error", reason: parsed.error };
  const integrity = integrityOf(bytes, p.profileHash);

  const origin = domainToCheck(parsed.data);
  let domain: DomainCheck = { state: "no-domain" };
  if (origin) domain = deps.skipDomain ? { state: "not-checked", origin } : await checkWellKnown(origin, p.who, deps);
  return { status: "ok", data: parsed.data, warnings: parsed.warnings, integrity, domain };
}

export { METADATA_SCHEMA };
