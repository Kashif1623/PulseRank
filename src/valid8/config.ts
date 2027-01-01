// Which Valid8 clearance receipts belong to an agent.
//
// They are found by the agent's own wallets through Valid8's free public lookup (GET /api/x402/clearance/by-wallet), see api.ts.
// Nothing is listed by hand any more. The lookup is a function with the ReceiptLookup shape, so another source can be swapped in
// by passing it to loadValid8Receipts.

/** The most receipts shown for one agent. */
export const MAX_RECEIPTS_PER_AGENT = 10;

/** Valid8 ids look like v8clr_ followed by letters and digits. Anything else is never put in a URL. */
export const RECEIPT_ID = /^v8clr_[A-Za-z0-9]{8,64}$/;

/** A receipt as the lookup hands it over: its id and the full signed receipt, not yet checked. */
export interface ReceiptCandidate { id: string; receipt: unknown }

export interface ReceiptLookupContext {
  chainId: number;
  agentId: bigint;
  /** The agent's owner and payout wallets (a receipt must name one of them as payer). */
  wallets: readonly string[];
}

export type ReceiptLookup = (ctx: ReceiptLookupContext) => Promise<readonly ReceiptCandidate[]>;

/**
 * Plain-words notes PulseRank keeps for receipts it asked for itself, shown with the receipt (by receipt id).
 * A receipt found by the lookup that is not listed here simply has no note.
 */
export const VALID8_RECEIPT_NOTES: Readonly<Record<string, string>> = {
  // Issued by Valid8's free issue call on 2026-12-31 with valid8-test-agent's wallet as payer. No payment was made.
  v8clr_f7b1606f42e0c8b645e1a334: "A demo screening PulseRank requested for this wallet as payer. No payment was made.",
};
