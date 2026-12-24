// Gets a Router V2 quote from Peach and refuses it unless it passes validate.ts.
// The official SDK does the heavy part: it decodes the signed execution plan from the calldata and checks it
// against the response. We add our own pinned checks on top and never send an API key.
import { createPublicClient, defineChain, http, type PublicClient } from "viem";
import { ARC_MAINNET_RPC, PEACH_API_BASE, PEACH_CHAIN_ID, PEACH_V2_ROUTER, QUOTE_DEADLINE_SECS, UNUSED_NATIVE_WRAPPER } from "./constants";
import { PeachSwapError, toPeachError } from "./errors";
import { directionOf, validateOrder, validatePrepared, type PreparedLike, type SwapOrder, type ValidatedQuote } from "./validate";

export const arcMainnetChain = defineChain({
  id: PEACH_CHAIN_ID,
  name: "Arc",
  nativeCurrency: { name: "USDC", symbol: "USDC", decimals: 18 },
  rpcUrls: { default: { http: [ARC_MAINNET_RPC] } },
});

export interface QuoteDeps {
  /** Tests inject a fake fetch; the app uses the browser's. */
  fetchImpl?: typeof fetch;
  publicClient?: PublicClient;
  nowSec?: () => number;
  signal?: AbortSignal;
}

export interface Quote {
  /** The SDK's prepared swap, kept unchanged for the confirmation step. */
  prepared: PreparedLike & { tx: PreparedLike["tx"] & { data: `0x${string}` } };
  validated: ValidatedQuote;
  order: SwapOrder;
}

export async function requestQuote(order: SwapOrder, deps: QuoteDeps = {}): Promise<Quote> {
  validateOrder(order);
  const { tokenIn, tokenOut } = directionOf(order);   // only the two pinned tokens, in the chosen direction
  const now = deps.nowSec ?? (() => Math.floor(Date.now() / 1000));
  try {
    const { ArcClient } = await import("@masterpeach/arc-aggregator-sdk");
    const publicClient = deps.publicClient ?? createPublicClient({ chain: arcMainnetChain, transport: http(ARC_MAINNET_RPC) });
    const arc = new ArcClient(
      {
        chainId: PEACH_CHAIN_ID,
        rpcUrl: ARC_MAINNET_RPC,
        executionRouterAddress: PEACH_V2_ROUTER,
        weth: UNUSED_NATIVE_WRAPPER,
      },
      publicClient,
      { api: { baseUrl: PEACH_API_BASE, fetch: deps.fetchImpl ?? (((u, i) => fetch(u, i))) } },
    );
    const prepared = (await arc.allowanceSwap({
      from: tokenIn.address,
      target: tokenOut.address,
      amount: order.amountIn,
      executor: order.owner,
      slippageBps: order.slippageBps,
      deadlineSecs: QUOTE_DEADLINE_SECS,
    })) as unknown as Quote["prepared"];
    const validated = validatePrepared(prepared, order, now());
    return { prepared, validated, order };
  } catch (e) {
    throw e instanceof PeachSwapError ? e : toPeachError(e);
  }
}
