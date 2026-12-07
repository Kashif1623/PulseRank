/**
 * Funding flow for a new stream: USDC allowance check -> approve (only if needed) -> proposeStream,
 * each step gated on its transaction receipt. PulseStreamV2 stays USDC-only (6 decimals).
 * Nothing here touches the contract or its ABI.
 */
import { useCallback, useState } from "react";
import { useAccount, usePublicClient, useReadContract, useWriteContract } from "wagmi";
import { erc20Abi, formatUnits, parseUnits } from "viem";
import { toast } from "sonner";
import contractsJson from "./contracts.json";

const ARC_MAINNET_CHAIN_ID = 5042;
const USDC_ADDRESS = contractsJson.usdc as `0x${string}`; // Arc USDC ERC-20 interface, 6 decimals
const USDC_DECIMALS = 6;
const STREAM_ADDRESS = contractsJson.contracts.PulseStreamV2.address as `0x${string}`;
const MIN_STREAM_AMOUNT = 200_000n; // 0.20 USDC, the contract minimum
const RECEIPT_TIMEOUT_MS = 90_000;

const PROPOSE_STREAM_ABI = [{
  name: "proposeStream", type: "function", stateMutability: "nonpayable",
  inputs: [
    { name: "agent", type: "address" }, { name: "totalAmount", type: "uint256" },
    { name: "durationSecs", type: "uint256" }, { name: "mode", type: "uint8" },
    { name: "taskId", type: "uint256" },
  ],
  outputs: [{ name: "streamId", type: "uint256" }],
}] as const;

export type FundPhase = "idle" | "approving" | "proposing" | "success" | "error";

export interface FundInput {
  agent: string;
  amount: string;        // USDC, decimal string
  durationSecs: number;
  mode: 1 | 2 | 3;
  /** Optional PulseTask link. 0 (the default) means a plain stream with no task. */
  taskId?: bigint;
}

function parseAmount(value: string, decimals: number): bigint | null {
  if (!value || !/^\d*\.?\d+$/.test(value.trim())) return null;
  try { const v = parseUnits(value.trim(), decimals); return v > 0n ? v : null; } catch { return null; }
}

function isUserRejection(e: unknown): boolean {
  const err = e as { name?: string; code?: number; message?: string; cause?: { code?: number } };
  return err?.name === "UserRejectedRequestError" || err?.code === 4001 || err?.cause?.code === 4001
    || /user (rejected|denied)|rejected the request/i.test(err?.message ?? "");
}

function describeError(e: unknown): string {
  const err = e as { shortMessage?: string; message?: string };
  const text = (err?.shortMessage ?? err?.message ?? "Something went wrong.").split("\n")[0];
  return text.length > 160 ? `${text.slice(0, 157)}…` : text;
}

export function useFundStream(input: FundInput, onProposed?: () => void) {
  const { address } = useAccount();
  const publicClient = usePublicClient({ chainId: ARC_MAINNET_CHAIN_ID });
  const { writeContractAsync } = useWriteContract();

  const [phase, setPhase] = useState<FundPhase>("idle");
  const [error, setError] = useState<string | null>(null);

  // Budget and balance (USDC ERC-20 view, 6 decimals)
  const totalAmount = parseAmount(input.amount, USDC_DECIMALS);
  const validBudget = totalAmount !== null && totalAmount >= MIN_STREAM_AMOUNT;

  const { data: usdcBalance, refetch: refetchUsdc } = useReadContract({
    address: USDC_ADDRESS, abi: erc20Abi, functionName: "balanceOf",
    args: address ? [address] : undefined, chainId: ARC_MAINNET_CHAIN_ID,
    query: { enabled: !!address, refetchInterval: 15_000 },
  });
  const shortfall = validBudget && usdcBalance !== undefined && usdcBalance < totalAmount ? totalAmount - usdcBalance : 0n;
  const insufficient = shortfall > 0n;

  const busy = phase === "approving" || phase === "proposing";

  const fail = useCallback((e: unknown) => {
    if (isUserRejection(e)) {
      setPhase("idle");
      toast.info("Cancelled in your wallet.");
      return;
    }
    const message = describeError(e);
    setError(message);
    setPhase("error");
    toast.error(message);
  }, []);

  const waitSuccess = useCallback(async (hash: `0x${string}`, what: string) => {
    if (!publicClient) throw new Error("No RPC client for Arc Mainnet.");
    const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: RECEIPT_TIMEOUT_MS });
    if (receipt.status !== "success") throw new Error(`${what} reverted on-chain (tx ${hash.slice(0, 10)}…).`);
    return receipt;
  }, [publicClient]);

  // Propose Stream: allowance check -> approve (if needed) -> proposeStream
  const fund = useCallback(async (): Promise<boolean> => {
    if (busy) return false;
    if (!address || !publicClient) { toast.error("Connect your wallet first."); return false; }
    if (!/^0x[0-9a-fA-F]{40}$/.test(input.agent)) { toast.error("Enter a valid agent address."); return false; }
    if (!validBudget || totalAmount === null) { toast.error("Minimum stream amount is 0.20 USDC."); return false; }
    if (input.durationSecs <= 0) { toast.error("Select a valid stream duration."); return false; }
    if (insufficient) { toast.error("Your USDC balance is below the stream budget."); return false; }

    setError(null); setPhase("approving");
    try {
      const allowance = await publicClient.readContract({
        address: USDC_ADDRESS, abi: erc20Abi, functionName: "allowance", args: [address, STREAM_ADDRESS],
      });
      if (allowance < totalAmount) {
        const approveHash = await writeContractAsync({
          address: USDC_ADDRESS, abi: erc20Abi, functionName: "approve",
          args: [STREAM_ADDRESS, totalAmount], chainId: ARC_MAINNET_CHAIN_ID,
        });
        await waitSuccess(approveHash, "USDC approval");
      }

      setPhase("proposing");
      const proposeHash = await writeContractAsync({
        address: STREAM_ADDRESS, abi: PROPOSE_STREAM_ABI, functionName: "proposeStream",
        args: [input.agent as `0x${string}`, totalAmount, BigInt(input.durationSecs), input.mode, input.taskId ?? 0n],
        chainId: ARC_MAINNET_CHAIN_ID,
      });
      await waitSuccess(proposeHash, "proposeStream");

      setPhase("success");
      toast.success("Stream proposed. The agent can now accept.");
      void refetchUsdc();
      onProposed?.();
      setTimeout(() => setPhase("idle"), 4_000);
      return true;
    } catch (e) { fail(e); return false; }
  }, [busy, address, publicClient, input, validBudget, totalAmount, insufficient, writeContractAsync, waitSuccess, refetchUsdc, onProposed, fail]);

  const label = phase === "approving" ? "Approving USDC…" : phase === "proposing" ? "Confirming stream…" : "Propose Stream";

  return {
    phase, busy, label, error,
    clearError: () => { setError(null); if (phase === "error") setPhase("idle"); },
    fund, validBudget, totalAmount, usdcBalance, shortfall, insufficient,
    usdcDisplay: usdcBalance === undefined ? "…" : formatUnits(usdcBalance, USDC_DECIMALS),
  };
}
