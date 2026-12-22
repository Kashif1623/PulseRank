// Explorer proof links and the public passport URL. Every number on the passport links to one of these.
import { buildAddressExplorerUrl, buildTxExplorerUrl } from "../onchain-facts";

/** The production site the QR code points at. Never window.location: the Studio preview URL is private. */
export const PASSPORT_BASE_URL = "https://www.pulserank.tech";

export function passportUrl(chainId: number, agentId: bigint | number | string, base: string = PASSPORT_BASE_URL): string {
  return `${base.replace(/\/+$/, "")}/agent/${chainId}/${agentId.toString()}`;
}

/** Parses "/agent/<chainId>/<agentId>" strictly (digits only, optional trailing slash). */
export function parsePassportPath(pathname: string): { chainId: number; agentId: bigint } | null {
  const m = /^\/agent\/(\d{1,12})\/(\d{1,30})\/?$/.exec(pathname);
  if (!m) return null;
  const chainId = Number(m[1]);
  if (!Number.isSafeInteger(chainId) || chainId <= 0) return null;
  return { chainId, agentId: BigInt(m[2]) };
}

export function txLink(chainId: number, hash: string): string {
  return buildTxExplorerUrl(chainId, hash);
}

export function addressLink(chainId: number, address: string): string {
  return buildAddressExplorerUrl(chainId, address);
}
