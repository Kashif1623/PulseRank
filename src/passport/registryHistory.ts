// What the registry itself recorded about an agent: active or deactivated, payout wallet changes, linked IDs.
// Read from the registry's own events (nothing is added), each with its transaction for a link.
import { decodeEventLog, hexToBytes, parseAbi, type Hex } from "viem";
import { fetchAddressLogs, type ExplorerLog } from "./explorerLogs";
import { safeLink } from "./safeUrl";

export const REGISTRY_EVENTS_ABI = parseAbi([
  "event AgentRegistered(uint256 indexed agentId, address indexed owner, bytes32 indexed name, address payout, string profileURI, bytes32 profileHash, uint256 minDailyRate)",
  "event PayoutProposed(uint256 indexed agentId, address indexed payout, uint256 effectiveAt)",
  "event PayoutCommitted(uint256 indexed agentId, address indexed payout)",
  "event ProfileUpdated(uint256 indexed agentId, string profileURI, bytes32 profileHash, uint256 minDailyRate)",
  "event AgentDeactivated(uint256 indexed agentId)",
  "event AgentReactivated(uint256 indexed agentId)",
  "event ExternalIdLinked(uint256 indexed agentId, bytes32 indexed label, string value)",
]);

export type RegistryEventType = "registered" | "payoutProposed" | "payoutCommitted" | "profileUpdated" | "deactivated" | "reactivated" | "externalIdLinked";
export interface RegistryEvent {
  type: RegistryEventType;
  agentId: bigint;
  block: bigint;
  timestamp: number;
  index: number;
  txHash: Hex;
  payout?: string;
  effectiveAt?: number;
  label?: Hex;
  value?: string;
}

const NAMES: Record<string, RegistryEventType> = {
  AgentRegistered: "registered", PayoutProposed: "payoutProposed", PayoutCommitted: "payoutCommitted",
  ProfileUpdated: "profileUpdated", AgentDeactivated: "deactivated", AgentReactivated: "reactivated", ExternalIdLinked: "externalIdLinked",
};

/** Decodes one explorer log with the registry ABI. Anything that does not decode is dropped. */
export function decodeRegistryLog(log: ExplorerLog): RegistryEvent | null {
  let decoded: { eventName: string; args: Record<string, unknown> };
  try {
    decoded = decodeEventLog({ abi: REGISTRY_EVENTS_ABI, data: log.data, topics: log.topics as [Hex, ...Hex[]] });
  } catch { return null; }
  const type = NAMES[decoded.eventName];
  if (!type || typeof decoded.args.agentId !== "bigint") return null;
  return {
    type, agentId: decoded.args.agentId, block: log.blockNumber, timestamp: log.timestamp, index: log.index, txHash: log.txHash,
    payout: typeof decoded.args.payout === "string" ? decoded.args.payout : undefined,
    effectiveAt: typeof decoded.args.effectiveAt === "bigint" ? Number(decoded.args.effectiveAt) : undefined,
    label: typeof decoded.args.label === "string" ? (decoded.args.label as Hex) : undefined,
    value: typeof decoded.args.value === "string" ? decoded.args.value : undefined,
  };
}

/** Newest first: block, then log index. */
export const newestFirst = (a: RegistryEvent, b: RegistryEvent): number =>
  a.block === b.block ? b.index - a.index : a.block > b.block ? -1 : 1;

export interface RegistryHistory { events: RegistryEvent[]; complete: boolean; unavailable?: string }

export async function fetchRegistryHistory(opts: {
  chainId: number; registry: string; agentId: bigint; fetchImpl?: typeof fetch; maxPages?: number;
}): Promise<RegistryHistory> {
  const page = await fetchAddressLogs({
    chainId: opts.chainId, address: opts.registry, fetchImpl: opts.fetchImpl, maxPages: opts.maxPages,
    // The agent's own registration is its first event: nothing older matters.
    stop: (logs) => logs.some((l) => { const e = decodeRegistryLog(l); return e?.type === "registered" && e.agentId === opts.agentId; }),
  });
  const events = page.logs.map(decodeRegistryLog).filter((e): e is RegistryEvent => e !== null && e.agentId === opts.agentId).sort(newestFirst);
  return { events, complete: page.complete, unavailable: page.unavailable };
}

/** A bytes32 label as short plain text, or null when it is not clean printable text. */
export function labelText(label: Hex): string | null {
  try {
    const bytes = hexToBytes(label);
    let end = bytes.length;
    while (end > 0 && bytes[end - 1] === 0) end--;
    const s = new TextDecoder("utf-8", { fatal: true }).decode(bytes.slice(0, end));
    return /^[A-Za-z0-9._:/ -]{1,32}$/.test(s) ? s : null;
  } catch { return null; }
}

export interface LinkedId {
  label: string;
  labelIsText: boolean;
  isErc8004: boolean;
  /** Exactly what the registry holds. Shown as plain text. */
  value: string;
  /** Present only for https or ipfs values. */
  href: string | null;
  txHash: Hex;
  timestamp: number;
}
export interface PayoutRow { kind: "proposed" | "committed"; payout: string; effectiveAt?: number; txHash: Hex; timestamp: number }
export interface StatusRow { kind: "registered" | "deactivated" | "reactivated"; txHash: Hex; timestamp: number }
export interface RegistrySummary {
  status: StatusRow[];
  payouts: PayoutRow[];
  /** A proposed payout change that has not been committed yet. */
  pendingPayout: { payout: string; effectiveAt: number; txHash: Hex } | null;
  linkedIds: LinkedId[];
}

export function summariseRegistry(events: RegistryEvent[]): RegistrySummary {
  const sorted = [...events].sort(newestFirst);
  const status: StatusRow[] = [];
  const payouts: PayoutRow[] = [];
  const seen = new Set<string>();
  const linkedIds: LinkedId[] = [];
  for (const e of sorted) {
    if (e.type === "registered" || e.type === "deactivated" || e.type === "reactivated") status.push({ kind: e.type, txHash: e.txHash, timestamp: e.timestamp });
    else if (e.type === "payoutProposed" && e.payout) payouts.push({ kind: "proposed", payout: e.payout, effectiveAt: e.effectiveAt, txHash: e.txHash, timestamp: e.timestamp });
    else if (e.type === "payoutCommitted" && e.payout) payouts.push({ kind: "committed", payout: e.payout, txHash: e.txHash, timestamp: e.timestamp });
    else if (e.type === "externalIdLinked" && e.label && typeof e.value === "string") {
      const key = e.label.toLowerCase();
      if (seen.has(key)) continue;                 // newest value of a label wins; older ones were overwritten on chain
      seen.add(key);
      const text = labelText(e.label);
      const display = text ?? `${e.label.slice(0, 10)}…`;
      linkedIds.push({
        label: display, labelIsText: text !== null, isErc8004: /8004/.test(display), value: e.value.slice(0, 300),
        href: safeLink(e.value), txHash: e.txHash, timestamp: e.timestamp,
      });
    }
  }
  // A proposal is pending when no commit for the same payout came after it.
  let pendingPayout: RegistrySummary["pendingPayout"] = null;
  const latestProposal = payouts.find((p) => p.kind === "proposed");
  if (latestProposal) {
    const commitAfter = payouts.some((p) => p.kind === "committed" && p.timestamp >= latestProposal.timestamp && p.payout.toLowerCase() === latestProposal.payout.toLowerCase());
    if (!commitAfter && latestProposal.effectiveAt !== undefined) pendingPayout = { payout: latestProposal.payout, effectiveAt: latestProposal.effectiveAt, txHash: latestProposal.txHash };
  }
  return { status, payouts, pendingPayout, linkedIds };
}
