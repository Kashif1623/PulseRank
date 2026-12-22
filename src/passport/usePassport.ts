import { useQuery } from "@tanstack/react-query";
import { AgentNotFoundError, loadPassport, type PassportData, type ReadClient } from "./read";
import { readClient, type PassportChain } from "./config";
import { fetchPreRegistrationHistory, type PreRegistrationHistory } from "./history";
import { fetchRowProof, type RowProof, type RpcLike } from "./proofs";
import type { PassportRow } from "./compute";

export function usePassport(chain: PassportChain | undefined, agentId: bigint) {
  return useQuery<PassportData, Error>({
    queryKey: ["passport", chain?.chainId, agentId.toString()],
    enabled: chain !== undefined,
    staleTime: 15_000,
    refetchOnWindowFocus: false,
    // "No such agent" is an answer, not a glitch: do not retry it.
    retry: (count, err) => !(err instanceof AgentNotFoundError) && count < 2,
    queryFn: () => {
      if (!chain) throw new Error("chain not enabled");
      return loadPassport(readClient(chain.chainId) as unknown as ReadClient, chain, agentId);
    },
  });
}

export function usePreRegistration(chainId: number | undefined, owner: string | undefined, registeredAt: bigint | undefined) {
  return useQuery<PreRegistrationHistory, Error>({
    queryKey: ["passport-history", chainId, owner, registeredAt?.toString()],
    enabled: chainId !== undefined && owner !== undefined && registeredAt !== undefined,
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
    retry: false,
    queryFn: () => fetchPreRegistrationHistory({ chainId: chainId as number, owner: owner as string, registeredAt: Number(registeredAt) }),
  });
}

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
