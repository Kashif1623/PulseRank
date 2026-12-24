// The data and the text of a Peach swap receipt. Pure, so it is tested. Every figure comes from the confirmed
// transaction (its receipt and block), never from the quote that was shown before.
import { type Address, type Hash } from "viem";
import { buildAddressExplorerUrl, buildTxExplorerUrl } from "../onchain-facts";
import { utc } from "../passport/receipts";
import { DIRECTIONS, PEACH_CHAIN_ID, PEACH_V2_ROUTER, type SwapDirection } from "./constants";
import { formatUnits6 } from "./validate";

export interface SwapReceiptData {
  txHash: Hash;
  blockNumber: bigint;
  /** Unix seconds of the block, or undefined when it could not be read. It is never guessed. */
  timestamp: number | undefined;
  direction: SwapDirection;
  owner: Address;
  /** Exact amount paid, in the input token's base units. */
  amountIn: bigint;
  /** Exact amount credited to the wallet by this transaction, read from its receipt. */
  received: bigint;
  /** The minimum the wallet was guaranteed when it signed, if known. */
  minReceived?: bigint;
}

export interface SwapSlipLine { label: string; value: string; href?: string }
export interface SwapSlip { title: string; subtitle: string; lines: SwapSlipLine[]; txUrl: string; notes: string[] }

export const SWAP_RECEIPT_TITLE = "PulseRank x Peach Swap Receipt";
export const SWAP_RECEIPT_NOTE = "Onchain swap receipt — not a tax invoice; verify directly on explorer.";

/** Received / paid at 6 decimals ("0.935236"), or null when nothing was paid. */
export function effectiveRate(amountIn: bigint, received: bigint): string | null {
  return amountIn > 0n ? formatUnits6((received * 1_000_000n) / amountIn) : null;
}

export function swapTxUrl(txHash: Hash): string {
  return buildTxExplorerUrl(PEACH_CHAIN_ID, txHash);
}

export function buildSwapReceipt(d: SwapReceiptData): SwapSlip {
  const { tokenIn, tokenOut } = DIRECTIONS[d.direction];
  const rate = effectiveRate(d.amountIn, d.received);
  const txUrl = swapTxUrl(d.txHash);
  const lines: SwapSlipLine[] = [
    { label: "Network", value: `Arc Mainnet (chain ${PEACH_CHAIN_ID})` },
    { label: "Status", value: `Confirmed in block ${d.blockNumber.toString()}` },
    { label: "Time (UTC)", value: d.timestamp !== undefined ? utc(d.timestamp) : "Unavailable (the block time could not be read)" },
    { label: "Direction", value: `${tokenIn.symbol} → ${tokenOut.symbol}` },
    { label: "You paid", value: `${formatUnits6(d.amountIn)} ${tokenIn.symbol}` },
    { label: "You received", value: `${formatUnits6(d.received)} ${tokenOut.symbol}` },
    { label: "Effective rate", value: rate ? `1 ${tokenIn.symbol} = ${rate} ${tokenOut.symbol}` : "—" },
  ];
  if (d.minReceived !== undefined) lines.push({ label: "Minimum guaranteed", value: `${formatUnits6(d.minReceived)} ${tokenOut.symbol}` });
  lines.push(
    { label: "Wallet", value: d.owner, href: buildAddressExplorerUrl(PEACH_CHAIN_ID, d.owner) },
    { label: "Router (Peach V2)", value: PEACH_V2_ROUTER, href: buildAddressExplorerUrl(PEACH_CHAIN_ID, PEACH_V2_ROUTER) },
    { label: "Transaction", value: d.txHash, href: txUrl },
  );
  return {
    title: SWAP_RECEIPT_TITLE,
    subtitle: `${tokenIn.symbol} to ${tokenOut.symbol} on Arc Mainnet`,
    lines, txUrl,
    notes: [
      SWAP_RECEIPT_NOTE,
      "The amounts above come from the confirmed transaction receipt, not from the quote shown earlier. The network fee is paid in USDC and is not part of the swap amounts.",
    ],
  };
}
