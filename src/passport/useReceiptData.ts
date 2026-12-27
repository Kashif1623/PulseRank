// The two hooks the receipt slip and the "Show proof" button use. Kept apart from the page-level hooks so a test can
// replace just these two without touching the rest.
import { useQuery } from "@tanstack/react-query";
import { readClient, type PassportChain } from "./config";
import { fetchRowProof, type RowProof, type RpcLike } from "./proofs";
import type { PassportRow } from "./compute";

/** Transaction hashes for one row. Loaded only when the reader opens the row. */
export function useRowProof(chain: PassportChain, row: PassportRow, enabled: boolean) {
  return useQuery<RowProof, Error>({
    queryKey: ["passport-proof", chain.chainId, row.streamId.toString(), row.status],
    enabled,
    staleTime: Infinity,
    retry: 1,
    queryFn: () => {
      const client = readClient(chain.chainId);
      const rpc: RpcLike = { request: (a) => client.request(a as never) };
      return fetchRowProof({
        rpc, core: chain.core, tags: chain.workTags, streamId: row.streamId, status: row.status,
        proposedBlock: row.proposedBlock, settledBlock: row.settledBlock, taggedBlock: row.taggedBlock,
      });
    },
  });
}

/** Block times (unix seconds) for the receipt slip. Keys are block numbers as text. */
export function useBlockTimes(chain: PassportChain, blocks: bigint[], enabled: boolean) {
  const key = blocks.filter((b) => b > 0n).map((b) => b.toString()).join(",");
  return useQuery<Record<string, number>, Error>({
    queryKey: ["passport-block-times", chain.chainId, key],
    enabled: enabled && key !== "",
    staleTime: Infinity,
    retry: 1,
    queryFn: async () => {
      const client = readClient(chain.chainId);
      const out: Record<string, number> = {};
      for (const b of key.split(",")) {
        const blk = await client.getBlock({ blockNumber: BigInt(b) });
        out[b] = Number(blk.timestamp);
      }
      return out;
    },
  });
}
