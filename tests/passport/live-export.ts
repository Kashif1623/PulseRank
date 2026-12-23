// Manual check: real receipt slip + CSV from a real chain. bun run tests/passport/live-export.ts <base-sepolia|arc-testnet> <agentId>
import { readFileSync } from "node:fs";
import { createPublicClient, defineChain, http, hexToString, type Hex } from "viem";
import { computeVerifiedWork } from "../../src/passport/compute";
import { loadPassport, type ReadClient } from "../../src/passport/read";
import { fetchRowProof, type RowProof } from "../../src/passport/proofs";
import { fetchAgentHeartbeats } from "../../src/passport/heartbeats";
import { buildReceipt, heartbeatsCsv, streamsCsv, badgeSnippets, type ReceiptContext } from "../../src/passport/receipts";
const [slug, idArg] = process.argv.slice(2);
const d = JSON.parse(readFileSync(`contracts/deployments/v3-${slug}.json`, "utf8")) as { chainId: number; contracts: Record<string, string> };
const p = JSON.parse(readFileSync(`contracts/deployments/passport-${slug}.json`, "utf8")) as { contracts: Record<string, string> };
const rpc = slug === "base-sepolia" ? "https://sepolia.base.org" : "https://rpc.testnet.arc.io";
const name = slug === "base-sepolia" ? "Base Sepolia" : "Arc Testnet";
const client = createPublicClient({ chain: defineChain({ id: d.chainId, name, nativeCurrency: { name: "g", symbol: "G", decimals: 18 }, rpcUrls: { default: { http: [rpc] } } }), transport: http(rpc) });
const chain = { chainId: d.chainId, name, isTestnet: true, core: d.contracts.PulseStreamV3 as Hex, registry: d.contracts.PulseRegistryV3 as Hex, passportViews: p.contracts.PulsePassportViews as Hex, workTags: p.contracts.PulseWorkTags as Hex };
const data = await loadPassport(client as unknown as ReadClient, chain, BigInt(idArg));
const work = computeVerifiedWork(data.rows);
const ctx: ReceiptContext = { chainId: d.chainId, chainName: name, isTestnet: true, agentId: BigInt(idArg), agentName: hexToString(data.snapshot.name as Hex).replace(/\0+$/, ""), owner: data.snapshot.owner, core: chain.core, passportUrl: `https://www.pulserank.tech/agent/${d.chainId}/${idArg}` };
const rpcLike = { request: (a: { method: string; params: unknown[] }) => client.request(a as never) };
const proofs = new Map<string, RowProof>();
for (const c of work.rows.filter((r) => r.row.status === 3 || r.row.status === 4)) {
  proofs.set(c.row.streamId.toString(), await fetchRowProof({ rpc: rpcLike, core: chain.core, tags: chain.workTags, streamId: c.row.streamId, status: c.row.status, proposedBlock: c.row.proposedBlock, settledBlock: c.row.settledBlock, taggedBlock: c.row.taggedBlock }));
}
const first = work.rows.find((r) => r.row.status === 3);
if (first) {
  const slip = buildReceipt(first, proofs.get(first.row.streamId.toString()), ctx);
  console.log("SLIP", slip.title, "|", slip.lines.map((l) => `${l.label}: ${l.value}`).join(" | ").slice(0, 400));
  console.log("TXS", slip.txs.map((t) => `${t.label}@${t.block}`).join(", "));
}
const csv = streamsCsv(work.rows, proofs, ctx).trim().split("\r\n");
console.log("STREAMS CSV rows:", csv.length - 1, "\n" + csv.map((l) => l.slice(0, 190)).join("\n"));
const hb = await fetchAgentHeartbeats({ chainId: d.chainId, core: chain.core, streamIds: new Set(work.rows.map((r) => r.row.streamId)) });
console.log("HEARTBEATS", hb.rows.length, "complete", hb.complete, hb.unavailable ?? "");
console.log(heartbeatsCsv(hb.rows, ctx).trim().split("\r\n").map((l) => l.slice(0, 160)).join("\n"));
console.log(badgeSnippets({ chainId: d.chainId, agentId: BigInt(idArg), agentName: ctx.agentName, chainName: name }).markdown);
