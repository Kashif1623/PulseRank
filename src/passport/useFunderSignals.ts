import { useQuery } from "@tanstack/react-query";
import { funderJobs, loadFunderSignals, type FunderSignals } from "./freshFunders";
import type { PassportRow } from "./compute";

export type FunderState = { state: "loading" } | { state: "ready"; signals: FunderSignals };

/** Read-only explorer lookups for the wallets behind the counted jobs. Cached five minutes; a failure reads "could not be checked". */
export function useFunderSignals(chainId: number | undefined, rows: readonly PassportRow[] | undefined, agentWallets: readonly string[]): FunderState | undefined {
  const jobs = rows ? funderJobs(rows).jobs : [];
  const q = useQuery<FunderSignals>({
    queryKey: ["funder-signals", chainId, ...jobs.map((j) => `${j.funder}:${j.fundedAt}`), ...agentWallets.map((w) => w.toLowerCase())],
    queryFn: () => loadFunderSignals({ chainId: chainId as number, rows: rows as readonly PassportRow[], agentWallets }),
    enabled: chainId !== undefined && rows !== undefined && jobs.length > 0,
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  });
  if (!rows || jobs.length === 0) return rows ? { state: "ready", signals: { totalFunders: 0, asked: 0, checked: 0, fresh: 0, fundedByAgent: 0, flagged: 0 } } : undefined;
  if (q.isLoading) return { state: "loading" };
  return { state: "ready", signals: q.data ?? { totalFunders: jobs.length, asked: jobs.length, checked: 0, fresh: 0, fundedByAgent: 0, flagged: 0 } };
}
