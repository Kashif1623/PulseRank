// Links that come from an agent (profile, endpoints, linked IDs) are text an outsider wrote. They become clickable
// only when they pass these checks: HTTPS or IPFS, no credentials, no private hosts, no scripts.

const MAX_URL_LENGTH = 2048;
const CID_V0 = /^Qm[1-9A-HJ-NP-Za-km-z]{44}$/;
const CID_V1 = /^b[a-z2-7]{58,}$/;
const IPFS_PATH = /^(\/[A-Za-z0-9._~%!$&'()*+,;=:@-]*)*$/;
/** Public gateway an ipfs:// link is opened through. */
export const IPFS_GATEWAY = "https://ipfs.io/ipfs/";

function hasBadChars(s: string): boolean {
  // eslint-disable-next-line no-control-regex
  return /[\u0000-\u0020\u007f-\u009f\\<>"'`]/.test(s);
}

/** True for hosts a visitor's browser should never be pointed at: localhost, bare names, private and loopback IPs. */
export function isPublicHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/\.$/, "");
  if (!h || h.includes(":") || h.startsWith("[")) return false;            // IPv6 literals
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal") || h.endsWith(".lan")) return false;
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if ([1, 2, 3, 4].some((i) => Number(ipv4[i]) > 255)) return false;
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    return true;
  }
  if (!h.includes(".")) return false;                                        // no dot: an internal name
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(h);
}

/** An https:// URL that is safe to open or fetch, normalised; otherwise null. */
export function safeHttpsUrl(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const s = input.trim();
  if (s.length === 0 || s.length > MAX_URL_LENGTH || hasBadChars(s)) return null;
  let u: URL;
  try { u = new URL(s); } catch { return null; }
  if (u.protocol !== "https:") return null;
  if (u.username || u.password) return null;
  if (!isPublicHost(u.hostname)) return null;
  if (u.port && u.port !== "443") return null;
  return u.toString();
}

/** ipfs://<cid>[/path] turned into a gateway URL; otherwise null. */
export function safeIpfsUrl(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const s = input.trim();
  if (s.length === 0 || s.length > MAX_URL_LENGTH || hasBadChars(s)) return null;
  const m = /^ipfs:\/\/([^/?#]+)(\/[^?#]*)?$/.exec(s);
  if (!m) return null;
  if (!CID_V0.test(m[1]) && !CID_V1.test(m[1])) return null;
  const path = m[2] ?? "";
  if (!IPFS_PATH.test(path)) return null;
  return `${IPFS_GATEWAY}${m[1]}${path}`;
}

/** The only forms that may become a clickable link: https and ipfs. Anything else is shown as plain text. */
export function safeLink(input: unknown): string | null {
  return safeHttpsUrl(input) ?? safeIpfsUrl(input);
}

export type MetadataSource =
  | { kind: "https"; url: string }
  | { kind: "ipfs"; url: string }
  | { kind: "data"; json: string };

/** Where a profileURI can be read from: https, ipfs, or an inline data:application/json URI. */
export function metadataSource(profileURI: unknown): MetadataSource | null {
  if (typeof profileURI !== "string") return null;
  const s = profileURI.trim();
  const https = safeHttpsUrl(s);
  if (https) return { kind: "https", url: https };
  const ipfs = safeIpfsUrl(s);
  if (ipfs) return { kind: "ipfs", url: ipfs };
  const m = /^data:application\/json(;charset=utf-8)?(;base64)?,(.*)$/is.exec(s);
  if (m && s.length <= 70_000) {
    try {
      const json = m[2] ? atob(m[3]) : decodeURIComponent(m[3]);
      return { kind: "data", json };
    } catch { return null; }
  }
  return null;
}

/** The https origin of a URL, only when it is safe to fetch from. */
export function safeOrigin(input: unknown): string | null {
  const url = safeHttpsUrl(input);
  return url ? new URL(url).origin : null;
}
