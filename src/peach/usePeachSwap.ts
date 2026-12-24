// The swap flow as one small state machine: quote -> (exact approval) -> simulate -> swap -> receipt.
// Every step re-checks the pinned router; the wallet only ever signs transactions we built or verified here.
import { useCallback, useState } from "react";
import { erc20Abi, isAddressEqual, parseEventLogs, type Address, type Hash } from "viem";
import { useAccount, usePublicClient, useSendTransaction } from "wagmi";
import { allowanceCovers, assertExactApproval, buildExactApproval } from "./approval";
import { requestQuote, type Quote } from "./client";
import { DEFAULT_DIRECTION, PEACH_CHAIN_ID, PEACH_V2_ROUTER, type SwapDirection } from "./constants";
import { PeachSwapError, toPeachError } from "./errors";
import type { SwapReceiptData } from "./swapReceipt";
import { assertStillFresh, directionOf, parseTokenAmount } from "./validate";

export type SwapStep = "idle" | "quoting" | "quoted" | "approving" | "swapping" | "done";

export interface SwapState {
  step: SwapStep;
  quote?: Quote;
  needsApproval: boolean;
  approvalHash?: Hash;
  swapHash?: Hash;
  /** The output token credited to the wallet by this swap, read from the transaction receipt. */
  received?: bigint;
  /** Everything the receipt slip shows, from the confirmed transaction. */
  receipt?: SwapReceiptData;
  error?: PeachSwapError;
}

const IDLE: SwapState = { step: "idle", needsApproval: false };
const nowSec = (): number => Math.floor(Date.now() / 1000);

export function usePeachSwap(balance: bigint | undefined, direction: SwapDirection = DEFAULT_DIRECTION) {
  const { address } = useAccount();
  const publicClient = usePublicClient({ chainId: PEACH_CHAIN_ID });
  const { sendTransactionAsync } = useSendTransaction();
  const [state, setState] = useState<SwapState>(IDLE);

  const fail = useCallback((e: unknown, keep?: Partial<SwapState>) => {
    setState((s) => ({ ...s, ...keep, step: keep?.step ?? (s.quote ? "quoted" : "idle"), error: toPeachError(e) }));
  }, []);

  const reset = useCallback(() => setState(IDLE), []);

  const readAllowance = useCallback(
    async (owner: Address, token: Address): Promise<bigint> => {
      if (!publicClient) throw new PeachSwapError("NETWORK", "No connection to Arc Mainnet.");
      return publicClient.readContract({ address: token, abi: erc20Abi, functionName: "allowance", args: [owner, PEACH_V2_ROUTER] });
    },
    [publicClient],
  );

  const getQuote = useCallback(
    async (amountText: string, slippageBps: number) => {
      setState({ ...IDLE, step: "quoting" });
      try {
        if (!address) throw new PeachSwapError("INVALID_INPUT", "Connect your wallet first.");
        const { tokenIn } = directionOf({ direction });
        const amountIn = parseTokenAmount(amountText, tokenIn.symbol);
        if (balance !== undefined && amountIn > balance) throw new PeachSwapError("INVALID_INPUT", `You do not have that much ${tokenIn.symbol}.`);
        const quote = await requestQuote({ owner: address, amountIn, slippageBps, direction }, { publicClient: publicClient as never });
        const needsApproval = !allowanceCovers(await readAllowance(address, tokenIn.address), quote.validated.amountIn);
        setState({ step: "quoted", quote, needsApproval });
      } catch (e) {
        setState({ ...IDLE, error: toPeachError(e) });
      }
    },
    [address, balance, direction, publicClient, readAllowance],
  );

  /** Approves exactly the swap amount to the official router. Never more, never anyone else. */
  const approve = useCallback(async () => {
    const quote = state.quote;
    if (!quote || !address || !publicClient) return;
    setState((s) => ({ ...s, step: "approving", error: undefined }));
    try {
      const token = quote.validated.tokenIn.address;
      const call = buildExactApproval(quote.validated.amountIn, token);
      assertExactApproval(call, quote.validated.amountIn, token);
      const hash = await sendTransactionAsync({ to: call.to, data: call.data, value: 0n, chainId: PEACH_CHAIN_ID });
      setState((s) => ({ ...s, approvalHash: hash }));
      await publicClient.waitForTransactionReceipt({ hash });
      if (!allowanceCovers(await readAllowance(address, token), quote.validated.amountIn)) {
        throw new PeachSwapError("INVALID_RESPONSE", "The approval did not go through.");
      }
      setState((s) => ({ ...s, step: "quoted", needsApproval: false }));
    } catch (e) {
      fail(e, { step: "quoted" });
    }
  }, [address, fail, publicClient, readAllowance, sendTransactionAsync, state.quote]);

  const swap = useCallback(async () => {
    const quote = state.quote;
    if (!quote || !address || !publicClient) return;
    setState((s) => ({ ...s, step: "swapping", error: undefined }));
    try {
      const tx = quote.prepared.tx;
      if (!isAddressEqual(tx.to, PEACH_V2_ROUTER)) throw new PeachSwapError("INVALID_ROUTER", "Router check failed.");
      assertStillFresh(quote.validated.deadline, nowSec());
      if (!allowanceCovers(await readAllowance(address, quote.validated.tokenIn.address), quote.validated.amountIn)) {
        throw new PeachSwapError("INVALID_INPUT", `Approve ${quote.validated.tokenIn.symbol} first.`);
      }
      // Bytes outside the decoded plan cannot be checked here, so the exact transaction is dry-run first.
      try {
        await publicClient.call({ account: address, to: tx.to, data: tx.data, value: 0n });
      } catch {
        throw new PeachSwapError("SIMULATION_FAILED", "Dry run failed.");
      }
      const hash = await sendTransactionAsync({ to: tx.to, data: tx.data, value: 0n, chainId: PEACH_CHAIN_ID });
      setState((s) => ({ ...s, swapHash: hash }));
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success") throw new PeachSwapError("SIMULATION_FAILED", "The swap transaction failed on chain.");
      const credited = parseEventLogs({ abi: erc20Abi, eventName: "Transfer", logs: receipt.logs })
        .filter((l) => isAddressEqual(l.address, quote.validated.tokenOut.address) && isAddressEqual(l.args.to, address))
        .reduce((sum, l) => sum + l.args.value, 0n);
      // The block time comes from the chain. If it cannot be read the slip says so; it is never guessed.
      const block = await publicClient.getBlock({ blockNumber: receipt.blockNumber }).catch(() => undefined);
      const slip: SwapReceiptData = {
        txHash: hash, blockNumber: receipt.blockNumber, timestamp: block ? Number(block.timestamp) : undefined,
        direction: quote.validated.direction, owner: address, amountIn: quote.validated.amountIn, received: credited, minReceived: quote.validated.minAmountOut,
      };
      setState((s) => ({ ...s, step: "done", received: credited, receipt: slip }));
    } catch (e) {
      fail(e, { step: "quoted" });
    }
  }, [address, fail, publicClient, readAllowance, sendTransactionAsync, state.quote]);

  return { state, getQuote, approve, swap, reset };
}
