// Reads one agent's passport straight from the chain. Everything is read at ONE block so the snapshot, every
// page of rows and the liveness summary describe the same moment. The client is a tiny interface so the
// logic can be tested without a network.
import { parseAbi } from "viem";
import { passportViewsAbi } from "./abi.generated";
import { mergeOverviewPages, type MergedOverview, type OverviewPage } from "../v3/status";
import type { PassportRow, ScoreInput } from "./compute";

export interface ReadClient {
  getBlockNumber(): Promise<bigint>;
  readContract(args: {
    address: `0x${string}`;
    abi: unknown;
    functionName: string;
    args?: readonly unknown[];
    blockNumber?: bigint;
  }): Promise<unknown>;
}

export const MAX_PAGES = 40; // 2,000 streams per passport view; beyond that the page says it is partial
const PAGE_ROWS = 50n;
const NEWEST = (1n << 256n) - 1n;

const coreAbi = parseAbi(["function streamViews() view returns (address)"]);
const statusAbi = parseAbi([
  "function agentOverviewPage(uint256 agentId, uint256 endExclusive, uint256 maxScan) view returns ((uint8 liveness, uint256 lastHeartbeatAt, uint256 nextDeadline, uint256 runningStreams, uint256 pausedStreams, uint256 awaitingSettlement, uint256 taskStreams, uint256 totalStreams, uint256 scanned, uint256 nextEnd))",
]);

export interface PassportSnapshot extends ScoreInput {
  chainId: bigint;
  asOfBlock: bigint;
  agentId: bigint;
  owner: string;
  payout: string;
  name: string;      // bytes32 hex, immutable
  profileURI: string; // SELF-DECLARED
  registeredAt: bigint;
  active: boolean;
  scoreModule: string;
  totalStreams: bigint;
}

export interface PassportData {
  blockNumber: bigint;
  snapshot: PassportSnapshot;
  rows: PassportRow[];
  /** True when every one of the agent's streams was read. False means only the newest ones are shown. */
  complete: boolean;
  pagesRead: number;
  liveness: MergedOverview | null;
}

export class AgentNotFoundError extends Error {
  constructor() { super("No agent with this id on this chain."); this.name = "AgentNotFoundError"; }
}

export async function loadPassport(
  client: ReadClient,
  chain: { core: `0x${string}`; passportViews: `0x${string}` },
  agentId: bigint,
): Promise<PassportData> {
  const blockNumber = await client.getBlockNumber();
  const pv = (functionName: string, args: readonly unknown[]) =>
    client.readContract({ address: chain.passportViews, abi: passportViewsAbi, functionName, args, blockNumber });

  let snapshot: PassportSnapshot;
  try {
    snapshot = (await pv("agentSnapshot", [agentId])) as PassportSnapshot;
  } catch {
    // The view reverts for an id the registry does not know.
    throw new AgentNotFoundError();
  }

  const rows: PassportRow[] = [];
  let end = NEWEST;
  let pagesRead = 0;
  let complete = false;
  while (pagesRead < MAX_PAGES) {
    const page = (await pv("passportPage", [agentId, end, PAGE_ROWS])) as { rows: PassportRow[]; nextEnd: bigint };
    pagesRead += 1;
    rows.push(...page.rows);
    if (page.nextEnd === 0n) { complete = true; break; }
    end = page.nextEnd;
  }

  // Liveness comes from the stream views companion; a failure here must not hide the verified work.
  let liveness: MergedOverview | null = null;
  try {
    const views = (await client.readContract({ address: chain.core, abi: coreAbi, functionName: "streamViews", blockNumber })) as `0x${string}`;
    const pages: OverviewPage[] = [];
    let e = NEWEST;
    for (let i = 0; i < MAX_PAGES; i++) {
      const p = (await client.readContract({
        address: views, abi: statusAbi, functionName: "agentOverviewPage", args: [agentId, e, 100n], blockNumber,
      })) as OverviewPage;
      pages.push(p);
      if (p.nextEnd === 0n) break;
      e = p.nextEnd;
    }
    liveness = mergeOverviewPages(pages);
  } catch { liveness = null; }

  return { blockNumber, snapshot, rows, complete, pagesRead, liveness };
}
