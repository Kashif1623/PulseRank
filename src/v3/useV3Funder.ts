/**
 * React hooks for the V3 funder actions. Every step is gated on a real wallet answer or a transaction receipt:
 * switch network, check allowance, approve (only if needed), simulate, send, wait. Nothing is simulated by timers.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { useAccount, usePublicClient, useReadContract, useReadContracts, useSwitchChain, useWriteContract } from "wagmi";
import { erc20Abi, formatUnits, type Address } from "viem";
import { toast } from "sonner";
import { registryV3Abi, streamV3Abi } from "./abi";
import type { V3Deployment } from "./deployments";
import {
  buildStreamParams, describeV3Error, fundedStreamId, parseAgentInput, parseV3Stream, recentStreamIds, type V3Stream,
} from "./write";

const RECEIPT_TIMEOUT_MS = 90_000;
/** How many of the newest streams the "your streams" list scans (the same bound the V2.3 list uses). */
export const V3_SCAN_LIMIT = 50;

export type FundPhase = "idle" | "switching" | "approving" | "proposing" | "success" | "error";

/** Current time in unix seconds, refreshed so countdowns and button states stay true. */
export function useNowSec(everyMs = 5_000): number {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const t = setInterval(() => setNow(Math.floor(Date.now() / 1000)), everyMs);
    return () => clearInterval(t);
  }, [everyMs]);
  return now;
}

// ── Agent lookup (by V3 agent ID or by owner address) ─────────────────────────

export type AgentLookupState = "idle" | "loading" | "found" | "missing" | "inactive";

export function useV3Agent(d: V3Deployment, text: string) {
  const parsed = useMemo(() => parseAgentInput(text), [text]);
  const byOwner = useReadContract({
    address: d.registry, abi: registryV3Abi, functionName: "getAgentsByOwner",
    args: parsed.kind === "owner" ? [parsed.address] : undefined, chainId: d.chainId,
    query: { enabled: parsed.kind === "owner" },
  });
  const [picked, setPicked] = useState<bigint | null>(null);
  const ids: readonly bigint[] = parsed.kind === "id" ? [parsed.id] : parsed.kind === "owner" ? (byOwner.data ?? []) : [];
  const agentId = ids.length === 0 ? null : picked !== null && ids.includes(picked) ? picked : ids[0];
  const agentRead = useReadContract({
    address: d.registry, abi: registryV3Abi, functionName: "getAgent",
    args: agentId !== null ? [agentId] : undefined, chainId: d.chainId,
    query: { enabled: agentId !== null },
  });
  const agent = agentRead.data;
  let state: AgentLookupState = "idle";
  if (parsed.kind !== "none") {
    if (parsed.kind === "owner" && byOwner.isLoading) state = "loading";
    else if (agentId === null) state = byOwner.isFetched || parsed.kind === "id" ? "missing" : "loading";
    else if (agentRead.isLoading) state = "loading";
    else if (agentRead.isError || !agent || agent.owner === "0x0000000000000000000000000000000000000000") state = "missing";
    else state = agent.active ? "found" : "inactive";
  }
  return { parsed, ids, agentId, pick: setPicked, agent, state };
}

// ── Propose a stream ──────────────────────────────────────────────────────────

export interface V3FundInput { agentId: bigint | null; amount: string; durationSecs: number; mode: number }

export function useV3Fund(d: V3Deployment, input: V3FundInput, onProposed?: (streamId: bigint | null, hash: `0x${string}`) => void) {
  const { address, chainId: walletChainId } = useAccount();
  const publicClient = usePublicClient({ chainId: d.chainId });
  const { writeContractAsync } = useWriteContract();
  const { switchChainAsync } = useSwitchChain();
  const [phase, setPhase] = useState<FundPhase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [lastTx, setLastTx] = useState<{ hash: `0x${string}`; streamId: bigint | null } | null>(null);

  const built = useMemo(() => buildStreamParams({ ...input, usdcDecimals: d.usdcDecimals }), [input, d.usdcDecimals]);
  const total = built.ok ? built.value.totalAmount : null;

  const balance = useReadContract({
    address: d.usdc, abi: erc20Abi, functionName: "balanceOf", args: address ? [address] : undefined, chainId: d.chainId,
    query: { enabled: !!address, refetchInterval: 30_000 },
  });
  const insufficient = total !== null && balance.data !== undefined && balance.data < total;
  const busy = phase === "switching" || phase === "approving" || phase === "proposing";

  const fund = useCallback(async (): Promise<boolean> => {
    if (busy) return false;
    if (!address || !publicClient) { toast.error("Connect your wallet first."); return false; }
    if (!built.ok) { toast.error(built.error); return false; }
    if (insufficient) { toast.error("Your USDC balance is below the stream budget."); return false; }
    const params = built.value;
    setError(null); setLastTx(null);
    try {
      if (walletChainId !== d.chainId) { setPhase("switching"); await switchChainAsync({ chainId: d.chainId }); }
      setPhase("approving");
      const allowance = await publicClient.readContract({ address: d.usdc, abi: erc20Abi, functionName: "allowance", args: [address, d.stream] });
      if (allowance < params.totalAmount) {
        const approveHash = await writeContractAsync({ address: d.usdc, abi: erc20Abi, functionName: "approve", args: [d.stream, params.totalAmount], chainId: d.chainId });
        const r = await publicClient.waitForTransactionReceipt({ hash: approveHash, timeout: RECEIPT_TIMEOUT_MS });
        if (r.status !== "success") throw new Error("The USDC approval reverted onchain.");
      }
      setPhase("proposing");
      // Simulating first turns a revert (agent deactivated, duration outside policy, intake paused) into a plain sentence before any gas is spent.
      await publicClient.simulateContract({ account: address, address: d.stream, abi: streamV3Abi, functionName: "proposeStream", args: [params] });
      const hash = await writeContractAsync({ address: d.stream, abi: streamV3Abi, functionName: "proposeStream", args: [params], chainId: d.chainId });
      const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: RECEIPT_TIMEOUT_MS });
      if (receipt.status !== "success") throw new Error("proposeStream reverted onchain.");
      const streamId = fundedStreamId(receipt.logs, d.stream);
      setLastTx({ hash, streamId });
      setPhase("success");
      toast.success(streamId !== null ? `V3 stream #${streamId} proposed.` : "V3 stream proposed.");
      void balance.refetch();
      onProposed?.(streamId, hash);
      return true;
    } catch (e) {
      const info = describeV3Error(e);
      if (info.kind === "rejected") { setPhase("idle"); toast.info(info.message); return false; }
      setError(info.message); setPhase("error"); toast.error(info.message);
      return false;
    }
  }, [busy, address, publicClient, built, insufficient, walletChainId, d, switchChainAsync, writeContractAsync, balance, onProposed]);

  const label = phase === "switching" ? "Switching network…" : phase === "approving" ? "Approving USDC…" : phase === "proposing" ? "Confirming stream…" : "Propose V3 stream";
  return {
    phase, busy, label, error, lastTx, fund, built, total, insufficient,
    wrongChain: !!address && walletChainId !== d.chainId,
    usdcDisplay: balance.data === undefined ? "…" : formatUnits(balance.data, d.usdcDecimals),
    clearError: () => { setError(null); setPhase("idle"); },
  };
}

// ── Pause, unpause, settle ────────────────────────────────────────────────────

export type StreamActionName = "pauseStream" | "unpauseStream" | "settleStream" | "cancelProposal";
const ACTION_DONE: Record<StreamActionName, string> = { pauseStream: "paused", unpauseStream: "resumed", settleStream: "settled", cancelProposal: "proposal cancelled, refund is ready to claim" };

export function useV3StreamAction(d: V3Deployment, onDone?: () => void) {
  const { address, chainId: walletChainId } = useAccount();
  const publicClient = usePublicClient({ chainId: d.chainId });
  const { writeContractAsync } = useWriteContract();
  const { switchChainAsync } = useSwitchChain();
  const [pending, setPending] = useState<{ action: StreamActionName; streamId: bigint } | null>(null);

  const run = useCallback(async (action: StreamActionName, streamId: bigint): Promise<boolean> => {
    if (pending) return false;
    if (!address || !publicClient) { toast.error("Connect your wallet first."); return false; }
    setPending({ action, streamId });
    try {
      if (walletChainId !== d.chainId) await switchChainAsync({ chainId: d.chainId });
      await publicClient.simulateContract({ account: address, address: d.stream, abi: streamV3Abi, functionName: action, args: [streamId] });
      const hash = await writeContractAsync({ address: d.stream, abi: streamV3Abi, functionName: action, args: [streamId], chainId: d.chainId });
      const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: RECEIPT_TIMEOUT_MS });
      if (receipt.status !== "success") throw new Error(`${action} reverted onchain.`);
      toast.success(`V3 stream #${streamId} ${ACTION_DONE[action]}.`);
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

// ── The funder's own streams ──────────────────────────────────────────────────

export function useV3FunderStreams(d: V3Deployment, funder: Address | undefined) {
  const next = useReadContract({
    address: d.stream, abi: streamV3Abi, functionName: "nextStreamId", chainId: d.chainId,
    query: { enabled: !!funder, refetchInterval: 20_000 },
  });
  const ids = useMemo(() => (next.data === undefined ? [] : recentStreamIds(next.data, V3_SCAN_LIMIT)), [next.data]);
  const reads = useReadContracts({
    contracts: ids.map((id) => ({ address: d.stream, abi: streamV3Abi, functionName: "getStream", args: [id], chainId: d.chainId }) as const),
    query: { enabled: !!funder && ids.length > 0, refetchInterval: 20_000 },
  });
  const streams: V3Stream[] = useMemo(() => {
    const out: V3Stream[] = [];
    (reads.data ?? []).forEach((r, i) => {
      if (r.status !== "success") return;
      const s = parseV3Stream(ids[i], r.result);
      if (s && funder && s.funder.toLowerCase() === funder.toLowerCase()) out.push(s);
    });
    return out;
  }, [reads.data, ids, funder]);
  return {
    streams, scanned: ids.length, total: next.data === undefined ? null : next.data - 1n,
    isLoading: next.isLoading || (ids.length > 0 && reads.isLoading),
    refetch: () => { void next.refetch(); void reads.refetch(); },
  };
}
