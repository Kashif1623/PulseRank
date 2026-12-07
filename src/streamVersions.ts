/**
 * One place that knows every PulseStreamV2 deployment (the current one and the retired ones), plus a
 * single parser for getStream results. When a new stream contract version ships, add it to
 * contracts.json (and LEGACY_STREAMS in feedScan.ts); readers that go through here pick it up.
 */
import contractsJson from "./contracts.json";
import { LEGACY_STREAMS, STREAM_DEPLOY_BLOCK } from "./feedScan";

export interface StreamVersion {
  address: `0x${string}`;
  fromBlock: bigint;
  /** The deployment new streams are created on. Retired ones are read-only history. */
  current: boolean;
}

export const CURRENT_STREAM = contractsJson.contracts.PulseStreamV2.address as `0x${string}`;

export const STREAM_VERSIONS: StreamVersion[] = [
  { address: CURRENT_STREAM, fromBlock: STREAM_DEPLOY_BLOCK, current: true },
  ...LEGACY_STREAMS.map(l => ({ address: l.address, fromBlock: l.fromBlock, current: false })),
];

export function isKnownStream(address: string): boolean {
  return STREAM_VERSIONS.some(v => v.address.toLowerCase() === address.toLowerCase());
}

export interface ParsedStream {
  id: number;
  agent: string;
  funder: string;
  startTime: number;
  lastHeartbeat: number;
  mode: number;
  status: number;
}

/** getStream comes back as an object or as a positional array depending on which reader cached it first. */
export function parseStream(id: number, raw: unknown): ParsedStream | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string | number, unknown>;
  const f = (name: string, idx: number) => (Array.isArray(raw) ? r[idx] : r[name]);
  const agent = f("agent", 1);
  const funder = f("funder", 0);
  if (typeof agent !== "string" || typeof funder !== "string") return null;
  return {
    id, agent: agent.toLowerCase(), funder: funder.toLowerCase(),
    startTime: Number(f("startTime", 5) ?? 0), lastHeartbeat: Number(f("lastHeartbeat", 6) ?? 0),
    mode: Number(f("mode", 13) ?? 0), status: Number(f("status", 14) ?? 0),
  };
}
