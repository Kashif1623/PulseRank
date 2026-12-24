// Manual helper (not a test): records one real Peach quote per direction so the mock-API tests replay genuine responses.
// Read-only: it only asks the API for a quote; nothing is signed or sent.
//   bun run tests/peach/capture-fixture.ts [EURC_TO_USDC|USDC_TO_EURC]
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { requestQuote } from "../../src/peach/client";
import { DIRECTIONS, isDirection, type SwapDirection } from "../../src/peach/constants";

const OWNER = "0x7BfEAfC7857C3b678F0beC15f9D25c26D4c08BA5" as const; // a public test address
const arg = process.argv[2];
const dirs: SwapDirection[] = arg && isDirection(arg) ? [arg] : ["EURC_TO_USDC", "USDC_TO_EURC"];
const names: Record<SwapDirection, string> = { EURC_TO_USDC: "quote-eurc-usdc.json", USDC_TO_EURC: "quote-usdc-eurc.json" };

for (const direction of dirs) {
  let recorded: { url: string; body: unknown } | undefined;
  const recordingFetch = (async (url: string, init?: RequestInit) => {
    const r = await fetch(url, init);
    recorded = { url, body: JSON.parse(await r.clone().text()) };
    return r;
  }) as typeof fetch;
  const q = await requestQuote({ owner: OWNER, amountIn: 1_000_000n, slippageBps: 50, direction }, { fetchImpl: recordingFetch });
  if (!recorded) throw new Error("nothing recorded");
  const { tokenIn, tokenOut } = DIRECTIONS[direction];
  const out = { capturedAt: new Date().toISOString(), direction, owner: OWNER, amountIn: "1000000", slippageBps: 50, requestUrl: recorded.url, response: recorded.body };
  const file = resolve(import.meta.dirname, "fixtures", names[direction]);
  if (direction === "EURC_TO_USDC" && !arg) { console.log("kept the existing EURC to USDC fixture; live check only"); }
  else writeFileSync(file, JSON.stringify(out, null, 2) + "\n");
  console.log(`${tokenIn.symbol} -> ${tokenOut.symbol}: expect ${q.validated.expectAmountOut} min ${q.validated.minAmountOut} rate ${q.validated.rateText} providers ${q.validated.providers.join(",")} router ${q.validated.router}`);
}
