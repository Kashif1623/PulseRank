import { useQuery } from "@tanstack/react-query";
import { parseAbi } from "viem";
import { AgentNotFoundError, loadPassport, type PassportData, type ReadClient } from "./read";
import { readClient, type PassportChain } from "./config";
import { fetchPreRegistrationHistory, type PreRegistrationHistory } from "./history";
import { fetchRegistryHistory, type RegistryHistory } from "./registryHistory";
import { loadAgentProfile, type AgentProfile } from "./metadataFetch";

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


/** The registry's own events for one agent: status changes, payout wallet changes, linked IDs. */
export function useRegistryHistory(chain: PassportChain | undefined, agentId: bigint) {
  return useQuery<RegistryHistory, Error>({
    queryKey: ["passport-registry", chain?.chainId, agentId.toString()],
    enabled: chain !== undefined,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    retry: false,
    queryFn: () => fetchRegistryHistory({ chainId: (chain as PassportChain).chainId, registry: (chain as PassportChain).registry, agentId }),
  });
}

const GET_AGENT_ABI = parseAbi([
  "function getAgent(uint256 agentId) view returns ((bytes32 name, address owner, address payout, string profileURI, bytes32 profileHash, uint256 minDailyRate, uint64 registeredAt, bool active))",
]);

/** The agent's self-declared profile file (pulserank-agent/v1) and whether its own website backs it. */
export function useAgentProfile(chain: PassportChain | undefined, agentId: bigint) {
  return useQuery<AgentProfile, Error>({
    queryKey: ["passport-profile", chain?.chainId, agentId.toString()],
    enabled: chain !== undefined,
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
    retry: false,
    queryFn: async () => {
      const c = chain as PassportChain;
      const a = await readClient(c.chainId).readContract({ address: c.registry, abi: GET_AGENT_ABI, functionName: "getAgent", args: [agentId] });
      return loadAgentProfile({ profileURI: a.profileURI, profileHash: a.profileHash, who: { chainId: c.chainId, agentId, owner: a.owner, registry: c.registry } });
    },
  });
}

