// "Website verified by owner": the agent's own site hosts /.well-known/pulserank.json naming this agent, its network and its owner wallet,
// and the registry record agrees. The file is read by our own server function (api/site-check.ts, which guards against private addresses),
// never straight from the browser. It is informational: it never changes the PulseRank score.
import { getAddress } from "viem";
import { DOMAIN_SCHEMA, WELL_KNOWN_PATH } from "./metadata";

export const OWNERSHIP_SCHEMA = "pulserank-ownership/v1";
export const SITE_CHECK_ENDPOINT = "/api/site-check";

/** What the registry says, and what the site's file must repeat. */
export interface OwnershipWho { chainId: number; agentId: bigint; owner: string }

export const networkOf = (chainId: number): string => `eip155:${chainId}`;

/** The exact file the owner copies to their site: agent id, network and owner wallet from the registry record. */
export function ownershipFile(who: OwnershipWho): string {
  return `${JSON.stringify({ schema: OWNERSHIP_SCHEMA, agentId: who.agentId.toString(), network: networkOf(who.chainId), owner: getAddress(who.owner) }, null, 2)}\n`;
}

export type OwnershipReason = "ok" | "not_an_object" | "wrong_schema" | "wrong_agent" | "wrong_network" | "no_owner" | "wrong_owner";
export interface OwnershipEval { verified: boolean; reason: OwnershipReason }

const sameAddr = (a: unknown, b: string) => typeof a === "string" && /^0x[0-9a-fA-F]{40}$/.test(a) && a.toLowerCase() === b.toLowerCase();
const idText = (v: unknown) => (typeof v === "string" && /^\d{1,20}$/.test(v) ? v : typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? String(v) : null);

function evalEntry(agentId: unknown, network: string | null, owner: unknown, who: OwnershipWho): OwnershipEval {
  if (idText(agentId) !== who.agentId.toString()) return { verified: false, reason: "wrong_agent" };
  if (network !== networkOf(who.chainId)) return { verified: false, reason: "wrong_network" };
  if (owner === undefined || owner === null || owner === "") return { verified: false, reason: "no_owner" };
  return sameAddr(owner, who.owner) ? { verified: true, reason: "ok" } : { verified: false, reason: "wrong_owner" };
}

/**
 * The file must name THIS agent on THIS network with THIS owner wallet. The owner is required: a file that only lists an agent id
 * proves nothing about who controls the site. Two shapes are accepted: the flat file above, and an entry of the older
 * "pulserank-domain/v1" agents list that also carries an owner.
 */
export function evaluateOwnership(json: unknown, who: OwnershipWho): OwnershipEval {
  if (json === null || typeof json !== "object" || Array.isArray(json)) return { verified: false, reason: "not_an_object" };
  const o = json as Record<string, unknown>;
  if (o.schema === OWNERSHIP_SCHEMA) return evalEntry(o.agentId, typeof o.network === "string" ? o.network : null, o.owner, who);
  if (o.schema === DOMAIN_SCHEMA && Array.isArray(o.agents)) {
    let best: OwnershipEval = { verified: false, reason: "wrong_agent" };
    for (const e of o.agents.slice(0, 200)) {
      if (e === null || typeof e !== "object") continue;
      const x = e as Record<string, unknown>;
      const chain = Number(x.chainId);
      const r = evalEntry(x.agentId, Number.isInteger(chain) ? networkOf(chain) : null, x.owner, who);
      if (r.verified) return r;
      if (r.reason !== "wrong_agent") best = r;               // an entry for this agent that is wrong in some way explains more than "not listed"
    }
    return best;
  }
  return { verified: false, reason: "wrong_schema" };
}

export type OwnershipState =
  | { state: "verified"; checkedAt: string; url: string }
  | { state: "not_verified"; reason: "no_website" | "file_missing" | "file_invalid" | "mismatch" | "unreachable" | "unavailable"; detail?: OwnershipReason; checkedAt?: string; url?: string };

export interface OwnershipDeps { fetchImpl?: typeof fetch; timeoutMs?: number; nowIso?: () => string; endpoint?: string }

/** Asks our server function for the site's ownership file and compares it with the registry record. Never throws. */
export async function checkOwnership(origin: string | null, who: OwnershipWho, deps: OwnershipDeps = {}): Promise<OwnershipState> {
  const nowIso = deps.nowIso ?? (() => new Date().toISOString());
  if (!origin) return { state: "not_verified", reason: "no_website" };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), deps.timeoutMs ?? 9_000);
  try {
    const res = await (deps.fetchImpl ?? fetch)(`${deps.endpoint ?? SITE_CHECK_ENDPOINT}?url=${encodeURIComponent(origin)}&file=pulserank`, { method: "GET", cache: "no-store", credentials: "same-origin", signal: ctrl.signal });
    if (!res.ok) return { state: "not_verified", reason: "unavailable", checkedAt: nowIso() };
    const body = (await res.json()) as { ok?: unknown; found?: unknown; json?: unknown; reason?: unknown; checkedAt?: unknown; url?: unknown };
    if (body.ok !== true || typeof body.found !== "boolean") return { state: "not_verified", reason: "unavailable", checkedAt: nowIso() };
    const checkedAt = typeof body.checkedAt === "string" ? body.checkedAt : nowIso();
    const url = typeof body.url === "string" ? body.url : `${origin}${WELL_KNOWN_PATH}`;
    if (!body.found) {
      const r = body.reason;
      if (r === "not_found") return { state: "not_verified", reason: "file_missing", checkedAt, url };
      if (r === "not_json" || r === "too_large") return { state: "not_verified", reason: "file_invalid", checkedAt, url };
      return { state: "not_verified", reason: "unreachable", checkedAt, url };
    }
    const ev = evaluateOwnership(body.json, who);
    return ev.verified ? { state: "verified", checkedAt, url } : { state: "not_verified", reason: ev.reason === "not_an_object" || ev.reason === "wrong_schema" ? "file_invalid" : "mismatch", detail: ev.reason, checkedAt, url };
  } catch {
    return { state: "not_verified", reason: "unavailable", checkedAt: nowIso() };
  } finally {
    clearTimeout(timer);
  }
}

const REASON_TEXT: Record<Exclude<OwnershipState, { state: "verified" }>["reason"], string> = {
  no_website: "The agent's profile names no website, so there is nothing to check.",
  file_missing: "The site does not host the file yet.",
  file_invalid: "The file is there but is not the expected format.",
  mismatch: "The file does not match this agent's registry record.",
  unreachable: "The site could not be read right now.",
  unavailable: "The check service could not be reached right now.",
};
export const ownershipReasonText = (r: keyof typeof REASON_TEXT): string => REASON_TEXT[r];

/** "Checked 2027-01-01 12:00 UTC", or null. */
export function ownershipCheckedText(iso: string | undefined): string | null {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? `Checked ${new Date(t).toISOString().slice(0, 16).replace("T", " ")} UTC` : null;
}
