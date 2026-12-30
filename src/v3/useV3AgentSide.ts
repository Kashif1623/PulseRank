/**
 * Hooks for the V3 agent side. The agent's streams come from PulsePassportViews.passportPage (it lists a given agentId's
 * streams newest first, which the core itself cannot do), then the open ones are read in full with getStream.
 * Every write is simulated first and gated on its receipt. Nothing is faked or cached beyond normal query refetching.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { useAccount, usePublicClient, useReadContract, useReadContracts, useSwitchChain, useWriteContract } from "wagmi";
import { toast } from "sonner";
import type { Address, Hex } from "viem";
import { passportViewsAbi } from "../passport/abi.generated";
import type { PassportRow } from "../passport/compute";
import { registryV3Abi, streamV3Abi } from "./abi";
import { openStreamIds } from "./agent";
import type { V3Deployment } from "./deployments";
import { describeV3Error, parseV3Stream, type V3Stream } from "./write";

const RECEIPT_TIMEOUT_MS = 90_000;
const NEWEST = (1n << 256n) - 1n;
const PAGE_ROWS = 50n;
/** Pages of the agent's history read per refresh (200 newest streams). Beyond that the screen says it is partial. */
const MAX_PAGES = 4;

export function useOwnedAgentIds(d: V3Deployment, account: Address | undefined) {
  return useReadContract({
    address: d.registry, abi: registryV3Abi, functionName: "getAgentsByOwner", args: account ? [account] : undefined, chainId: d.chainId,
    query: { enabled: !!account },
  });
}

/** Who the connected wallet is for one agent: owner, operator (isAuthorizedFor but not owner) or neither. */
export function useAgentAuth(d: V3Deployment, agentId: bigint | null, account: Address | undefined) {
  const enabled = agentId !== null;
  const agent = useReadContract({ address: d.registry, abi: registryV3Abi, functionName: "getAgent", args: enabled ? [agentId] : undefined, chainId: d.chainId, query: { enabled } });
  const authorized = useReadContract({
    address: d.registry, abi: registryV3Abi, functionName: "isAuthorizedFor", args: enabled && account ? [agentId, account] : undefined, chainId: d.chainId,
    query: { enabled: enabled && !!account },
  });
  const payout = useReadContract({ address: d.registry, abi: registryV3Abi, functionName: "payoutOf", args: enabled ? [agentId] : undefined, chainId: d.chainId, query: { enabled } });
  const a = agent.data;
  const exists = !!a && a.owner !== "0x0000000000000000000000000000000000000000";
  const isOwner = exists && !!account && a.owner.toLowerCase() === account.toLowerCase();
  return {
    agent: exists ? a : undefined, loading: agent.isLoading, missing: enabled && !agent.isLoading && !exists,
    isParty: authorized.data === true, isOwner, payout: payout.data,
  };
}

export interface AgentRowsResult { rows: PassportRow[]; complete: boolean; total: bigint }

/** The agent's streams (newest first) from PulsePassportViews, up to MAX_PAGES pages, refreshed every 20 s. */
export function useAgentRows(d: V3Deployment, agentId: bigint | null) {
  const client = usePublicClient({ chainId: d.chainId });
  const views = d.passportViews;
  const [state, setState] = useState<{ key: string; data?: AgentRowsResult; error: boolean }>({ key: "", error: false });
  const [tick, setTick] = useState(0);
  const key = `${d.chainId}:${agentId?.toString() ?? ""}`;

  useEffect(() => {
    if (!client || !views || agentId === null) return;
    let cancelled = false;
    void (async () => {
      try {
        const rows: PassportRow[] = [];
        let end = NEWEST, total = 0n, complete = false;
        for (let i = 0; i < MAX_PAGES; i++) {
          const page = (await client.readContract({ address: views, abi: passportViewsAbi, functionName: "passportPage", args: [agentId, end, PAGE_ROWS] })) as unknown as { rows: PassportRow[]; nextEnd: bigint; totalStreams: bigint };
          rows.push(...page.rows); total = page.totalStreams;
          if (page.nextEnd === 0n) { complete = true; break; }
          end = page.nextEnd;
        }
        if (!cancelled) setState({ key, data: { rows, complete, total }, error: false });
      } catch {
        if (!cancelled) setState((prev) => ({ key, data: prev.key === key ? prev.data : undefined, error: true }));
      }
    })();
    return () => { cancelled = true; };
  }, [client, views, agentId, key, tick]);

  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 20_000);
    return () => clearInterval(t);
  }, []);

  const current = state.key === key ? state : undefined;
  return {
    data: current?.data, isError: !!current?.error && !current?.data,
    isLoading: agentId !== null && !!views && !current,
    refetch: () => setTick((n) => n + 1),
  };
}

/** Full stream records (heartbeat times, window, pause state) for the agent's open streams. */
export function useOpenStreams(d: V3Deployment, rows: readonly PassportRow[] | undefined) {
  const ids = useMemo(() => (rows ? openStreamIds(rows) : []), [rows]);
  const reads = useReadContracts({
    contracts: ids.map((id) => ({ address: d.stream, abi: streamV3Abi, functionName: "getStream", args: [id], chainId: d.chainId }) as const),
    query: { enabled: ids.length > 0, refetchInterval: 15_000 },
  });
  const streams: V3Stream[] = useMemo(() => {
    const out: V3Stream[] = [];
    (reads.data ?? []).forEach((r, i) => {
      if (r.status !== "success") return;
      const s = parseV3Stream(ids[i], r.result);
      if (s) out.push(s);
    });
    return out;
  }, [reads.data, ids]);
  return { streams, loading: ids.length > 0 && reads.isLoading, refetch: () => { void reads.refetch(); } };
}

export function usePendingPayout(d: V3Deployment, who: Address | undefined) {
  return useReadContract({
    address: d.stream, abi: streamV3Abi, functionName: "pendingPayouts", args: who ? [who] : undefined, chainId: d.chainId,
    query: { enabled: !!who, refetchInterval: 15_000 },
  });
}

// ── Writes ────────────────────────────────────────────────────────────────────

export type AgentTx =
  | { fn: "acceptStream" | "triggerReclaim" | "cancelTimedOutStream" | "settleStream"; streamId: bigint }
  | { fn: "sendHeartbeat"; streamId: bigint; statusHash: Hex }
  | { fn: "claimPayout" };

const DONE: Record<AgentTx["fn"], string> = {
  acceptStream: "accepted", sendHeartbeat: "heartbeat recorded", triggerReclaim: "ended early", cancelTimedOutStream: "reclaimed as timed out", settleStream: "settled", claimPayout: "",
};

export function useV3AgentAction(d: V3Deployment, onDone?: () => void) {
  const { address, chainId: walletChainId } = useAccount();
  const publicClient = usePublicClient({ chainId: d.chainId });
  const { writeContractAsync } = useWriteContract();
  const { switchChainAsync } = useSwitchChain();
  const [pending, setPending] = useState<AgentTx | null>(null);

  const run = useCallback(async (tx: AgentTx): Promise<boolean> => {
    if (pending) return false;
    if (!address || !publicClient) { toast.error("Connect your wallet first."); return false; }
    setPending(tx);
    try {
      if (walletChainId !== d.chainId) await switchChainAsync({ chainId: d.chainId });
      // Simulate first: a revert becomes a plain sentence before any gas is spent.
      let hash: Hex;
      if (tx.fn === "claimPayout") {
        await publicClient.simulateContract({ account: address, address: d.stream, abi: streamV3Abi, functionName: "claimPayout" });
        hash = await writeContractAsync({ address: d.stream, abi: streamV3Abi, functionName: "claimPayout", chainId: d.chainId });
      } else if (tx.fn === "sendHeartbeat") {
        await publicClient.simulateContract({ account: address, address: d.stream, abi: streamV3Abi, functionName: "sendHeartbeat", args: [tx.streamId, tx.statusHash] });
        hash = await writeContractAsync({ address: d.stream, abi: streamV3Abi, functionName: "sendHeartbeat", args: [tx.streamId, tx.statusHash], chainId: d.chainId });
      } else {
        await publicClient.simulateContract({ account: address, address: d.stream, abi: streamV3Abi, functionName: tx.fn, args: [tx.streamId] });
        hash = await writeContractAsync({ address: d.stream, abi: streamV3Abi, functionName: tx.fn, args: [tx.streamId], chainId: d.chainId });
      }
      const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: RECEIPT_TIMEOUT_MS });
      if (receipt.status !== "success") throw new Error(`${tx.fn} reverted onchain.`);
      toast.success(tx.fn === "claimPayout" ? "Payout claimed." : `V3 stream #${tx.streamId}: ${DONE[tx.fn]}.`);
      onDone?.();
      return true;
    } catch (e) {
      const info = describeV3Error(e);
      if (info.kind === "rejected") toast.info(info.message); else toast.error(info.message);
      return false;
    } finally { setPending(null); }
  }, [pending, address, publicClient, walletChainId, d, switchChainAsync, writeContractAsync, onDone]);

  return { run, pending };
}
