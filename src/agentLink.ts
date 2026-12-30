// What the "Open a card" box does with whatever was pasted or scanned: an Agent Card link, a live passport link
// (/agent/<chainId>/<agentId>, relative or on pulserank.tech) or something that is neither.
import { decodeCard, type SignedAgentCard } from "./agentCard";
import { decodeCard3, type SignedAgentCard3 } from "./v3/card3";
import { parsePassportPath } from "./passport/proofLinks";

export type OpenResult =
  | { kind: "passport"; chainId: number; agentId: bigint; path: string }
  | { kind: "card"; signed: SignedAgentCard }
  | { kind: "card3"; signed: SignedAgentCard3 }
  | { kind: "error"; message: string };

/** Hosts a passport link may point at. A look-alike host is refused instead of being followed. */
const PASSPORT_HOSTS = new Set(["pulserank.tech", "www.pulserank.tech"]);

export function parseOpenInput(raw: string, opts: { knownChain?: (chainId: number) => boolean; currentHost?: string } = {}): OpenResult {
  const text = raw.trim();
  if (!text) return { kind: "error", message: "Paste a card link or a passport link first." };

  // The V2 leaderboard's own agent links (".../#/agent/7") are neither a card nor a passport.
  if (/#\/agent\//.test(text)) {
    return { kind: "error", message: "That is a V2 leaderboard link, not an Agent Card or a passport link." };
  }

  // 1. A passport link: "/agent/84532/2", "agent/84532/2" or "https://www.pulserank.tech/agent/84532/2?x=1#top".
  let pathname: string | null = null;
  if (/^https?:\/\//i.test(text)) {
    let url: URL | null = null;
    try { url = new URL(text); } catch { /* handled below */ }
    if (url && /^\/agent(\/|$)/.test(url.pathname)) {
      const host = url.hostname.toLowerCase();
      if (!PASSPORT_HOSTS.has(host) && host !== opts.currentHost?.toLowerCase()) {
        return { kind: "error", message: "That link is not on pulserank.tech, so it was not opened." };
      }
      pathname = url.pathname;
    }
  } else {
    const bare = text.replace(/[?#].*$/, "");
    if (/^\/?agent(\/|$)/.test(bare)) pathname = bare.startsWith("/") ? bare : `/${bare}`;
  }
  if (pathname !== null) {
    const p = parsePassportPath(pathname);
    if (!p) return { kind: "error", message: "A passport link looks like /agent/<chain id>/<agent id>." };
    if (opts.knownChain && !opts.knownChain(p.chainId)) {
      return { kind: "error", message: `No passport is available on chain ${p.chainId} yet.` };
    }
    return { kind: "passport", chainId: p.chainId, agentId: p.agentId, path: `/agent/${p.chainId}/${p.agentId}` };
  }

  // 2. An Agent Card link or payload.
  const signed = decodeCard(text);
  if (signed) return { kind: "card", signed };
  // A V3 card (payload version 2). The V2 decoder above rejects it, so V2 cards are never read as V3.
  const signed3 = decodeCard3(text);
  if (signed3) return { kind: "card3", signed: signed3 };

  return { kind: "error", message: "That is not a PulseRank Agent Card or passport link." };
}
