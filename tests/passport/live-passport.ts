// Manual live check (not part of `bun test`): reads real passports from a deployed chain with the same code the page uses.
//   bun run tests/passport/live-passport.ts <slug> <rpc> <agentId>...     e.g. arc-testnet https://rpc.testnet.arc.io 1 2
import { createPublicClient, defineChain, hexToString, http, type Hex } from "viem";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { loadPassport, AgentNotFoundError, type ReadClient } from "../../src/passport/read";
import { computeVerifiedWork, describeScore, formatUsdcAmount } from "../../src/passport/compute";
import { fetchRowProof } from "../../src/passport/proofs";

const [slug, rpcUrl, ...ids] = process.argv.slice(2);
const dir = resolve(import.meta.dirname, "../../contracts/deployments");
const v3 = JSON.parse(readFileSync(resolve(dir, `v3-${slug}.json`), "utf8")) as { chainId: number; network: string; contracts: Record<string, string> };
const helpers = JSON.parse(readFileSync(resolve(dir, `passport-${slug}.json`), "utf8")) as { contracts: Record<string, string> };
const chain = defineChain({ id: v3.chainId, name: v3.network, nativeCurrency: { name: "gas", symbol: "GAS", decimals: 18 }, rpcUrls: { default: { http: [rpcUrl] } } });
const client = createPublicClient({ chain, transport: http(rpcUrl) });
const cfg = { core: v3.contracts.PulseStreamV3 as Hex, passportViews: helpers.contracts.PulsePassportViews as Hex };
const rpc = { request: (a: { method: string; params: unknown[] }) => client.request(a as never) as Promise<unknown> };
const nameOf = (h: string) => hexToString(h as Hex).replace(/\0+$/, "");

for (const id of ids.map(BigInt)) {
  try {
    const d = await loadPassport(client as unknown as ReadClient, cfg, id);
    const w = computeVerifiedWork(d.rows);
    console.log(`\n[${v3.network}] agent #${id} "${nameOf(d.snapshot.name)}" read at block ${d.blockNumber} owner ${d.snapshot.owner}`);
    console.log("  score:", JSON.stringify(describeScore(d.snapshot), (_, v) => (typeof v === "bigint" ? v.toString() : v)), "| liveness:", d.liveness?.liveness, "| all streams read:", d.complete);
    console.log("  verified:", w.verifiedStreams, "streams,", formatUsdcAmount(w.verifiedUsdc), "USDC,", w.uniqueClients, "client(s), new agent:", w.isNewAgent);
    for (const c of w.rows) {
      const r = c.row;
      console.log(`   stream #${r.streamId} -> ${c.bucket} | size ${formatUsdcAmount(r.totalAmount)} earned ${formatUsdcAmount(r.agentEarnedNow)} full=${r.fullDuration} selfFunded=${r.selfFunded} tag=${r.tagged ? r.category : "none"}`);
      const proof = await fetchRowProof({ rpc, core: cfg.core, tags: helpers.contracts.PulseWorkTags as Hex, streamId: r.streamId, status: r.status,
        proposedBlock: r.proposedBlock, settledBlock: r.settledBlock, taggedBlock: r.taggedBlock });
      console.log("     proof:", JSON.stringify(proof));
    }
  } catch (e) {
    console.log(`\n[${v3.network}] agent #${id}:`, e instanceof AgentNotFoundError ? "not found (honest empty)" : (e as Error).message.slice(0, 140));
  }
}
