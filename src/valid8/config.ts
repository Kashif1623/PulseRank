// Which Valid8 clearance receipts belong to which agent.
//
// Valid8 has no "list receipts by wallet" endpoint yet (it is planned for a later build). Until then PulseRank keeps a short list of
// receipt ids per agent here, and every id is fetched and checked on its own. When Valid8 ships a wallet lookup, write one function
// with the ReceiptLookup shape below and pass it to loadValid8Receipts: nothing else in the app changes.

export interface KnownReceipt {
  id: string;
  /** What this receipt is, in plain words, shown with it. */
  note?: string;
}

export interface ReceiptLookupContext {
  chainId: number;
  agentId: bigint;
  /** The agent's owner and payout wallets (a receipt must name one of them as payer). */
  wallets: readonly string[];
}

export type ReceiptLookup = (ctx: ReceiptLookupContext) => Promise<readonly KnownReceipt[]>;

export const MAX_RECEIPTS_PER_AGENT = 10;

/** Valid8 ids look like v8clr_ followed by hex. Anything else is never put in a URL. */
export const RECEIPT_ID = /^v8clr_[A-Za-z0-9]{8,64}$/;

/** "chainId:agentId" to the receipts known for that agent. */
export const VALID8_KNOWN_RECEIPTS: Readonly<Record<string, readonly KnownReceipt[]>> = {
  // valid8-test-agent on Base Sepolia. Issued by Valid8's free issue call on 2026-12-31 for this wallet as payer. No payment was made.
  "84532:4": [
    {
      id: "v8clr_f7b1606f42e0c8b645e1a334",
      note: "A demo screening PulseRank requested for this wallet as payer. No payment was made.",
    },
  ],
};

export const receiptKey = (chainId: number, agentId: bigint | number | string): string => `${chainId}:${agentId.toString()}`;

/** The lookup in use today: the ids written above. */
export const lookupConfiguredReceipts: ReceiptLookup = (ctx) =>
  Promise.resolve(
    (VALID8_KNOWN_RECEIPTS[receiptKey(ctx.chainId, ctx.agentId)] ?? []).filter((r) => RECEIPT_ID.test(r.id)).slice(0, MAX_RECEIPTS_PER_AGENT),
  );
