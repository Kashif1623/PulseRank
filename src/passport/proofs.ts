// Transaction-level proof for ONE passport row. Contract views cannot return transaction hashes, but every
// row names the exact block of its funding receipt, its settlement receipt and its client label. So each
// proof is a single-block eth_getLogs query: it works on any RPC (public nodes cap the block range, some at
// 200 blocks), it is cheap, and it never scans history. If a log is not there, the field stays empty:
// a proof is never guessed.
import { decodeEventLog, keccak256, toBytes, toHex } from "viem";
import { streamProofEventsAbi, workTagsAbi } from "./abi.generated";

export interface RowProof {
  proposedTx?: string;
  settledTx?: string;
  /** Which settlement event matched, so the page can say "completed" or "reclaimed". */
  settledEvent?: "StreamCompleted" | "StreamReclaimed";
  taggedTx?: string;
}

export interface RpcLike {
  request(args: { method: string; params: unknown[] }): Promise<unknown>;
}

interface RawLog {
  topics: string[];
  data: string;
  transactionHash: string;
  blockNumber: string;
}

type AbiItemLike = { type: string; name?: string; inputs?: readonly { type: string }[] };

function topic0(name: string, abi: readonly AbiItemLike[]): string {
  const ev = abi.find((i) => i.type === "event" && i.name === name);
  if (!ev || !ev.inputs) throw new Error(`event ${name} missing from ABI`);
  return keccak256(toBytes(`${name}(${ev.inputs.map((i) => i.type).join(",")})`));
}

const idWord = (id: bigint): string => toHex(id, { size: 32 });

async function logsAtBlock(rpc: RpcLike, address: string, topics: (string | string[])[], block: bigint): Promise<RawLog[]> {
  const b = toHex(block);
  return (await rpc.request({ method: "eth_getLogs", params: [{ address, topics, fromBlock: b, toBlock: b }] })) as RawLog[];
}

function sameStream(l: RawLog, streamId: bigint, topicIndex: number): boolean {
  return l.topics.length > topicIndex && BigInt(l.topics[topicIndex]) === streamId;
}

export async function fetchRowProof(opts: {
  rpc: RpcLike;
  core: string;
  tags: string;
  streamId: bigint;
  /** StreamStatus of the row: 3 Completed, 4 Reclaimed decide which settlement event to look for. */
  status: number;
  proposedBlock: bigint;
  settledBlock: bigint;
  taggedBlock: bigint;
}): Promise<RowProof> {
  const coreAbi = streamProofEventsAbi as unknown as readonly AbiItemLike[];
  const proof: RowProof = {};
  const id = idWord(opts.streamId);

  if (opts.proposedBlock > 0n) {
    const logs = await logsAtBlock(opts.rpc, opts.core, [[topic0("StreamProposed", coreAbi)], id], opts.proposedBlock);
    const hit = logs.find((l) => sameStream(l, opts.streamId, 1));
    if (hit) proof.proposedTx = hit.transactionHash;
  }

  if (opts.settledBlock > 0n && (opts.status === 3 || opts.status === 4)) {
    const name = opts.status === 3 ? "StreamCompleted" : "StreamReclaimed";
    const logs = await logsAtBlock(opts.rpc, opts.core, [[topic0(name, coreAbi)], id], opts.settledBlock);
    const hit = logs.find((l) => sameStream(l, opts.streamId, 1));
    if (hit) {
      // Decode to be sure the log really is this stream's event with the expected shape.
      try {
        decodeEventLog({ abi: streamProofEventsAbi, data: hit.data as `0x${string}`, topics: hit.topics as [`0x${string}`, ...`0x${string}`[]] });
        proof.settledTx = hit.transactionHash;
        proof.settledEvent = name;
      } catch { /* undecodable: no proof */ }
    }
  }

  if (opts.taggedBlock > 0n) {
    // WorkTagged(core indexed, streamId indexed, funder indexed, ...): topics = [sig, core, streamId, funder]
    const tagAbi = workTagsAbi as unknown as readonly AbiItemLike[];
    const coreWord = toHex(BigInt(opts.core), { size: 32 });
    const logs = await logsAtBlock(opts.rpc, opts.tags, [[topic0("WorkTagged", tagAbi)], [coreWord], [id]], opts.taggedBlock);
    const hit = logs.find((l) => sameStream(l, opts.streamId, 2));
    if (hit) proof.taggedTx = hit.transactionHash;
  }
  return proof;
}
