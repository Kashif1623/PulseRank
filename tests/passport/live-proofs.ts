import { createPublicClient, http, parseAbi } from "viem";
import { baseSepolia } from "viem/chains";
import { fetchRowProof } from "../../src/passport/proofs";
import dep from "../../contracts/deployments/v3-base-sepolia.json";

const client = createPublicClient({ chain: baseSepolia, transport: http("https://sepolia.base.org") });
const core = dep.contracts.PulseStreamV3 as `0x${string}`;
const abi = parseAbi([
  "function fundingReceiptOf(uint256) view returns ((uint256 receiptId,uint256 streamId,address funder,uint256 agentId,address agentOwner,address token,uint256 totalAmount,uint64 durationSecs,uint8 mode,uint256 taskId,uint256 policyId,uint16 penaltyBps,uint256 requiredBond,uint256 timestamp,uint256 blockNumber,bytes32 rulesHash))",
  "function settlementReceiptOf(uint256) view returns ((uint256 receiptId,uint256 streamId,uint8 outcome,uint256 agentEarned,uint256 funderRefund,uint256 penalty,uint256 bondReturned,uint256 bondSlashed,uint256 timestamp,uint256 blockNumber,int256 scoreChange,uint256 unresolvedTranches))",
  "function getStream(uint256) view returns ((uint256 id,address funder,address agent,uint256 agentId,uint8 status))",
]);
const rpc = { request: (a: { method: string; params: unknown[] }) => client.request(a as never) as Promise<unknown> };
for (const id of [1n, 2n, 3n]) {
  try {
    const f = await client.readContract({ address: core, abi, functionName: "fundingReceiptOf", args: [id] });
    const s = await client.readContract({ address: core, abi, functionName: "settlementReceiptOf", args: [id] });
    const proof = await fetchRowProof({
      rpc, core, tags: "0x0000000000000000000000000000000000000001", streamId: id, status: 3,
      proposedBlock: f.blockNumber, settledBlock: s.blockNumber, taggedBlock: 0n,
    });
    console.log("stream", id.toString(), "proposedBlock", f.blockNumber.toString(), "settledBlock", s.blockNumber.toString(), JSON.stringify(proof));
  } catch (e) { console.log("stream", id.toString(), "n/a:", (e as Error).message.split("\n")[0].slice(0, 90)); }
}
