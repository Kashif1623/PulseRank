// Testnet only: point an agent's payout back at its own owner wallet (propose, wait out the delay, commit).
import { readFileSync } from "node:fs";
import { createPublicClient, createWalletClient, defineChain, http, parseAbi, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { assertTestChain } from "../../scripts/circle-common";
const [slug, idArg] = process.argv.slice(2);
const rec = JSON.parse(readFileSync(`contracts/deployments/v3-${slug}.json`, "utf8")) as { chainId: number; contracts: Record<string, string> };
const env = Object.fromEntries(readFileSync(`.throwaway/${slug}.env`, "utf8").split("\n").filter((l) => l.includes("=")).map((l) => [l.split("=")[0], l.slice(l.indexOf("=") + 1).trim()]));
const rpc = slug === "base-sepolia" ? "https://sepolia.base.org" : "https://rpc.testnet.arc.io";
assertTestChain(rec.chainId);
const abi = parseAbi(["function proposePayout(uint256,address)", "function commitPayout(uint256)", "function getAgent(uint256) view returns ((bytes32 name,address owner,address payout,string profileURI,bytes32 profileHash,uint256 minDailyRate,uint64 registeredAt,bool active))"]);
const chain = defineChain({ id: rec.chainId, name: slug, nativeCurrency: { name: "g", symbol: "G", decimals: 18 }, rpcUrls: { default: { http: [rpc] } } });
const pub = createPublicClient({ chain, transport: http(rpc) });
const acct = privateKeyToAccount(env.AGENT_PRIVATE_KEY as Hex);
const w = createWalletClient({ account: acct, chain, transport: http(rpc) });
const reg = rec.contracts.PulseRegistryV3 as Hex;
const id = BigInt(idArg);
const a = await pub.readContract({ address: reg, abi, functionName: "getAgent", args: [id] });
if (a.payout.toLowerCase() === a.owner.toLowerCase()) { console.log("payout is already the owner"); process.exit(0); }
for (const [fn, args] of [["proposePayout", [id, a.owner]], ["commitPayout", [id]]] as const) {
  if (fn === "commitPayout") await new Promise((r) => setTimeout(r, 65_000));
  const hash = await w.writeContract({ address: reg, abi, functionName: fn, args } as never);
  const r = await pub.waitForTransactionReceipt({ hash });
  console.log(r.status === "success" ? "ok  " : "FAIL", fn, hash);
}
