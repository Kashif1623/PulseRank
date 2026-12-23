// Manual helper (not a test): records one real Peach quote so the mock-API tests replay a genuine response.
//   bun run tests/peach/capture-fixture.ts
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { requestQuote } from "../../src/peach/client";

const OWNER = "0x7BfEAfC7857C3b678F0beC15f9D25c26D4c08BA5" as const; // a public test address; nothing is sent
let recorded: { url: string; body: unknown } | undefined;
const recordingFetch = (async (url: string, init?: RequestInit) => {
  const r = await fetch(url, init);
  recorded = { url, body: JSON.parse(await r.clone().text()) };
  return r;
}) as typeof fetch;

const q = await requestQuote({ owner: OWNER, amountIn: 1_000_000n, slippageBps: 50 }, { fetchImpl: recordingFetch });
if (!recorded) throw new Error("nothing recorded");
const out = { capturedAt: new Date().toISOString(), owner: OWNER, amountIn: "1000000", slippageBps: 50, requestUrl: recorded.url, response: recorded.body };
writeFileSync(resolve(import.meta.dirname, "fixtures/quote-eurc-usdc.json"), JSON.stringify(out, null, 2) + "\n");
console.log("saved. expect out:", q.validated.expectAmountOut.toString(), "min:", q.validated.minAmountOut.toString(), "rate:", q.validated.rateText, "providers:", q.validated.providers.join(","));
