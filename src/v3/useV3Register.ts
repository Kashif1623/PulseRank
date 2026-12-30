/**
 * Registering a V3 agent: directly (registerAgent, then addOperator if an operator was given) or by submitting an
 * owner-signed card (registerAgentWithSig). Every write is simulated first and gated on its receipt; the new agent id
 * is read from the registry's own AgentRegistered log, never guessed.
 */
import { useCallback, useState } from "react";
import { useAccount, usePublicClient, useReadContract, useSwitchChain, useWriteContract } from "wagmi";
import { toast } from "sonner";
import type { Hex } from "viem";
import { registryV3Abi } from "./abi";
import type { AgentCardWire3 } from "./card3";
import { toMessage3 } from "./card3";
import type { V3Deployment } from "./deployments";
import { nameToBytes32, registeredAgentId, v3NameError, type RegisterArgs } from "./registration";
import { describeV3Error } from "./write";

const RECEIPT_TIMEOUT_MS = 90_000;

export type RegPhase = "idle" | "switching" | "registering" | "operator" | "done" | "error";
export interface RegResult { agentId: bigint | null; hash: Hex; operatorHash?: Hex; operatorError?: string }

/** Is the name free on this network? `takenBy` is the agent id that already holds it (0 or undefined means free). */
export function useNameAvailability(d: V3Deployment, name: string) {
  const valid = v3NameError(name.trim()) === null;
  const r = useReadContract({
    address: d.registry, abi: registryV3Abi, functionName: "agentIdByName", args: valid ? [nameToBytes32(name.trim())] : undefined, chainId: d.chainId,
    query: { enabled: valid },
  });
  return { checked: valid && r.data !== undefined, takenBy: r.data !== undefined && r.data > 0n ? r.data : null };
}

export function useV3Register(d: V3Deployment, onDone?: (agentId: bigint | null) => void) {
  const { address, chainId: walletChainId } = useAccount();
  const publicClient = usePublicClient({ chainId: d.chainId });
  const { writeContractAsync } = useWriteContract();
  const { switchChainAsync } = useSwitchChain();
  const [phase, setPhase] = useState<RegPhase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<RegResult | null>(null);
  const busy = phase === "switching" || phase === "registering" || phase === "operator";

  const fail = useCallback((e: unknown) => {
    const info = describeV3Error(e);
    if (info.kind === "rejected") { setPhase("idle"); toast.info(info.message); return; }
    setError(info.message); setPhase("error"); toast.error(info.message);
  }, []);

  /** Direct registration by the owner. */
  const register = useCallback(async (a: RegisterArgs): Promise<boolean> => {
    if (busy) return false;
    if (!address || !publicClient) { toast.error("Connect your wallet first."); return false; }
    setError(null); setResult(null);
    try {
      if (walletChainId !== d.chainId) { setPhase("switching"); await switchChainAsync({ chainId: d.chainId }); }
      setPhase("registering");
      const args = [a.name, a.uri, a.profileHash, a.minDailyRate, a.payout] as const;
      await publicClient.simulateContract({ account: address, address: d.registry, abi: registryV3Abi, functionName: "registerAgent", args });
      const hash = await writeContractAsync({ address: d.registry, abi: registryV3Abi, functionName: "registerAgent", args, chainId: d.chainId });
      const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: RECEIPT_TIMEOUT_MS });
      if (receipt.status !== "success") throw new Error("The registration reverted onchain.");
      const agentId = registeredAgentId(receipt.logs, d.registry);
      const res: RegResult = { agentId, hash };
      toast.success(agentId !== null ? `Agent #${agentId} registered.` : "Agent registered.");
      if (a.operator && agentId !== null) {
        setPhase("operator");
        try {
          await publicClient.simulateContract({ account: address, address: d.registry, abi: registryV3Abi, functionName: "addOperator", args: [agentId, a.operator] });
          res.operatorHash = await writeContractAsync({ address: d.registry, abi: registryV3Abi, functionName: "addOperator", args: [agentId, a.operator], chainId: d.chainId });
          const r2 = await publicClient.waitForTransactionReceipt({ hash: res.operatorHash, timeout: RECEIPT_TIMEOUT_MS });
          if (r2.status !== "success") throw new Error("Adding the operator reverted onchain.");
          toast.success("Operator added.");
        } catch (e) {
          // The agent exists; only the operator step failed. Say so instead of calling the whole thing failed.
          const info = describeV3Error(e);
          res.operatorError = info.kind === "rejected" ? "Adding the operator was cancelled. The agent is registered; you can add the operator later." : `The agent is registered, but adding the operator failed: ${info.message}`;
        }
      }
      setResult(res); setPhase("done"); onDone?.(agentId);
      return true;
    } catch (e) { fail(e); return false; }
  }, [busy, address, publicClient, walletChainId, d, switchChainAsync, writeContractAsync, onDone, fail]);

  /** Submit a card the owner signed. The submitter pays gas; the agent belongs to the card's owner. */
  const registerWithSig = useCallback(async (card: AgentCardWire3, signature: Hex): Promise<boolean> => {
    if (busy) return false;
    if (!address || !publicClient) { toast.error("Connect your wallet first."); return false; }
    if (card.chainId !== d.chainId) { toast.error("This card is for a different network."); return false; }
    setError(null); setResult(null);
    try {
      if (walletChainId !== d.chainId) { setPhase("switching"); await switchChainAsync({ chainId: d.chainId }); }
      setPhase("registering");
      const args = [toMessage3(card), signature] as const;
      await publicClient.simulateContract({ account: address, address: d.registry, abi: registryV3Abi, functionName: "registerAgentWithSig", args });
      const hash = await writeContractAsync({ address: d.registry, abi: registryV3Abi, functionName: "registerAgentWithSig", args, chainId: d.chainId });
      const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: RECEIPT_TIMEOUT_MS });
      if (receipt.status !== "success") throw new Error("The registration reverted onchain.");
      const agentId = registeredAgentId(receipt.logs, d.registry);
      setResult({ agentId, hash }); setPhase("done");
      toast.success(agentId !== null ? `Agent #${agentId} registered from the card.` : "Agent registered from the card.");
      onDone?.(agentId);
      return true;
    } catch (e) { fail(e); return false; }
  }, [busy, address, publicClient, walletChainId, d, switchChainAsync, writeContractAsync, onDone, fail]);

  return { phase, busy, error, result, register, registerWithSig, reset: () => { setPhase("idle"); setError(null); setResult(null); } };
}
