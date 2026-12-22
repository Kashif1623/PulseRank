import { createPublicClient, http } from "viem";
import { baseSepolia } from "viem/chains";
import dep from "../../contracts/deployments/v3-base-sepolia.json";
import help from "../../contracts/deployments/passport-base-sepolia.json";
import { loadPassport, AgentNotFoundError, type ReadClient } from "../../src/passport/read";
import { computeVerifiedWork, describeScore, formatUsdcAmount } from "../../src/passport/compute";
import { hexToString, type Hex } from "viem";
const agentName = (h: string) => hexToString(h as Hex).replace(/\0+$/, "");

const client = createPublicClient({ chain: baseSepolia, transport: http("https://sepolia.base.org") });
const chain = { core: dep.contracts.PulseStreamV3 as `0x${string}`, passportViews: help.contracts.PulsePassportViews as `0x${string}` };
for (const id of [1n, 2n, 3n]) {
  try {
    const d = await loadPassport(client as unknown as ReadClient, chain, id);
    const w = computeVerifiedWork(d.rows);
    const sc = describeScore(d.snapshot);
    console.log(`\nagent #${id} "${agentName(d.snapshot.name)}" block ${d.blockNumber} owner ${d.snapshot.owner}`);
    console.log("  streams:", d.rows.length, "complete:", d.complete, "liveness:", d.liveness?.liveness, "score:", JSON.stringify(sc, (_, v) => typeof v === "bigint" ? v.toString() : v));
    console.log("  verified:", w.verifiedStreams, formatUsdcAmount(w.verifiedUsdc), "clients:", w.uniqueClients, "new agent:", w.isNewAgent);
    for (const c of w.rows) console.log(`   stream #${c.row.streamId} ${c.bucket} funder ${c.row.funder.slice(0, 8)} size ${formatUsdcAmount(c.row.totalAmount)} earned ${formatUsdcAmount(c.row.agentEarnedNow)} full=${c.row.fullDuration} self=${c.row.selfFunded} blocks ${c.row.proposedBlock}/${c.row.settledBlock}`);
  } catch (e) {
    console.log(`\nagent #${id}:`, e instanceof AgentNotFoundError ? "not found (honest empty)" : (e as Error).message.slice(0, 120));
  }
}

// proofs for the newest stream of agent #2, using only the block numbers the passport rows carry
import { fetchRowProof } from "../../src/passport/proofs";
{
  const d = await loadPassport(client as unknown as ReadClient, chain, 2n);
  const r = d.rows[0];
  const rpc = { request: (a: { method: string; params: unknown[] }) => client.request(a as never) as Promise<unknown> };
  const proof = await fetchRowProof({ rpc, core: chain.core, tags: help.contracts.PulseWorkTags, streamId: r.streamId, status: r.status,
    proposedBlock: r.proposedBlock, settledBlock: r.settledBlock, taggedBlock: r.taggedBlock });
  console.log("\nproof for agent #2 stream", r.streamId.toString(), JSON.stringify(proof));
  console.log("tagged:", r.tagged, "category:", r.category, "taggedBlock:", r.taggedBlock.toString());
}
