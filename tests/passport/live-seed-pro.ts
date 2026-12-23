// Testnet only. Creates REAL registry events for an agent with the agent's own throwaway key, so the passport's
// registry card, linked IDs and profile card can be checked against the real chain:
//   bun run tests/passport/live-seed-pro.ts <base-sepolia|arc-testnet> <agentId>
import { readFileSync } from "node:fs";
import { createPublicClient, createWalletClient, defineChain, http, keccak256, parseAbi, stringToHex, toBytes, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { assertTestChain } from "../../scripts/circle-common";

const [slug, idArg] = process.argv.slice(2);
if (!slug || !idArg) throw new Error("usage: live-seed-pro.ts <base-sepolia|arc-testnet> <agentId>");
const rec = JSON.parse(readFileSync(`contracts/deployments/v3-${slug}.json`, "utf8")) as { chainId: number; contracts: Record<string, string> };
const env = Object.fromEntries(readFileSync(`.throwaway/${slug}.env`, "utf8").split("\n").filter((l) => l.includes("=")).map((l) => [l.split("=")[0], l.slice(l.indexOf("=") + 1).trim()]));
const rpc = slug === "base-sepolia" ? "https://sepolia.base.org" : "https://rpc.testnet.arc.io";
const agentId = BigInt(idArg);
const registry = rec.contracts.PulseRegistryV3 as Hex;
const abi = parseAbi([
  "function proposePayout(uint256 agentId, address addr)", "function commitPayout(uint256 agentId)",
  "function updateProfile(uint256 agentId, string uri, bytes32 profileHash, uint256 minDailyRate)",
  "function deactivate(uint256 agentId)", "function reactivate(uint256 agentId)",
  "function linkExternalId(uint256 agentId, bytes32 label, string value)", "function getAgent(uint256 agentId) view returns ((bytes32 name,address owner,address payout,string profileURI,bytes32 profileHash,uint256 minDailyRate,uint64 registeredAt,bool active))",
]);
const probe = await fetch(rpc, { method: "POST", headers: { "content-type": "application/json" }, body: '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' }).then((r) => r.json()) as { result: string };
const chainId = Number(probe.result);
if (chainId !== rec.chainId) throw new Error(`RPC is chain ${chainId}, expected ${rec.chainId}`);
assertTestChain(chainId);
const chain = defineChain({ id: chainId, name: slug, nativeCurrency: { name: "gas", symbol: "G", decimals: 18 }, rpcUrls: { default: { http: [rpc] } } });
const pub = createPublicClient({ chain, transport: http(rpc) });
const account = privateKeyToAccount(env.AGENT_PRIVATE_KEY as Hex);
const wallet = createWalletClient({ account, chain, transport: http(rpc) });
const deployer = privateKeyToAccount(env.DEPLOYER_PRIVATE_KEY as Hex).address;

const agent = await pub.readContract({ address: registry, abi, functionName: "getAgent", args: [agentId] });
if (agent.owner.toLowerCase() !== account.address.toLowerCase()) throw new Error("the throwaway agent key does not own this agent");
const send = async (functionName: string, args: unknown[]) => {
  const hash = await wallet.writeContract({ address: registry, abi, functionName, args } as never);
  const r = await pub.waitForTransactionReceipt({ hash });
  console.log(r.status === "success" ? "ok  " : "FAIL", functionName, hash);
};

const meta = JSON.stringify({
  schema: "pulserank-agent/v1", name: agent.name ? undefined : undefined, version: "1.0.0",
  description: "Testnet demo agent. Everything in this file is written by the agent itself.",
  categories: ["Monitoring", "Research"], tags: ["testnet", "demo"],
  endpoints: { website: "https://www.pulserank.tech", docs: "https://www.pulserank.tech" },
});
const uri = `data:application/json,${encodeURIComponent(meta)}`;
await send("updateProfile", [agentId, uri, keccak256(toBytes(meta)), 0n]);
await send("linkExternalId", [agentId, stringToHex("erc8004", { size: 32 }), `eip155:${chainId}:${registry}#${agentId}`]);
await send("linkExternalId", [agentId, stringToHex("demo", { size: 32 }), "https://www.pulserank.tech"]);
await send("deactivate", [agentId]);
await send("reactivate", [agentId]);
if (agent.payout.toLowerCase() !== deployer.toLowerCase()) {
  await send("proposePayout", [agentId, deployer]);
  console.log("waiting for the payout delay (testnet: 60 s)…");
  await new Promise((r) => setTimeout(r, 65_000));
  await send("commitPayout", [agentId]);
}
console.log("done");
