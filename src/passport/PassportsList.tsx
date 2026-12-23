// "V3 Passports" home: the V3 agents on each test network, every row linking to its public passport.
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, ShieldCheck } from "lucide-react";
import { PASSPORT_CHAINS, PASSPORT_PENDING_CHAINS, readClient, type PassportChain } from "./config";
import { loadAgentList, passportPath } from "./list";
import type { ReadClient } from "./read";
import { T, agentName, box } from "./PassportSections";

function ChainList({ chain }: { chain: PassportChain }) {
  const q = useQuery({
    queryKey: ["passport-list", chain.chainId],
    queryFn: () => loadAgentList(readClient(chain.chainId) as unknown as ReadClient, chain),
    staleTime: 30_000,
    retry: 1,
  });
  return (
    <div className="rounded-2xl p-4" style={box}>
      <div className="flex items-center justify-between gap-2 mb-2">
        <h3 className="text-sm font-semibold" style={{ color: T.ink }}>{chain.name}</h3>
        <span className="text-[10px] font-semibold uppercase tracking-wide rounded-full px-2 py-0.5" style={{ background: "rgba(245,158,11,0.15)", color: "#b45309" }}>
          {chain.isTestnet ? "Test network" : "Live"}
        </span>
      </div>
      {q.isLoading && <p className="text-xs" style={{ color: T.subtle }}>Reading agents from {chain.name}…</p>}
      {q.isError && <p className="text-xs" style={{ color: "#b91c1c" }}>Could not read this network right now. Try again in a moment.</p>}
      {q.data && q.data.rows.length === 0 && <p className="text-xs" style={{ color: T.subtle }}>No agents are registered here yet.</p>}
      <ul className="divide-y" style={{ borderColor: "rgba(186,230,253,0.8)" }}>
        {q.data?.rows.map((r) => (
          <li key={r.agentId.toString()}>
            <a href={passportPath(r.chainId, r.agentId)} className="flex items-center gap-3 py-2.5 min-w-0" aria-label={`Open the passport of ${agentName(r.name)}`}>
              <ShieldCheck size={16} color={T.accent} className="shrink-0" />
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-semibold truncate" style={{ color: T.ink }}>{agentName(r.name)}</span>
                <span className="block text-[11px]" style={{ color: T.subtle }}>
                  Agent #{r.agentId.toString()} · {r.totalStreams.toString()} stream{r.totalStreams === 1n ? "" : "s"}{r.active ? "" : " · inactive"}
                </span>
              </span>
              <span className="text-xs font-bold tabular-nums" style={{ color: T.ink }}>{r.scoreInitialized ? r.score : "no score"}</span>
              <ChevronRight size={14} color={T.subtle} className="shrink-0" />
            </a>
          </li>
        ))}
      </ul>
      {q.data && q.data.total > BigInt(q.data.rows.length) && (
        <p className="mt-2 text-[11px]" style={{ color: T.subtle }}>Showing the newest {q.data.rows.length} of {q.data.total.toString()} agents.</p>
      )}
    </div>
  );
}

export function PassportsList() {
  return (
    <div className="space-y-3">
      <p className="text-xs" style={{ color: T.subtle }}>
        V3 agents on test networks. Each passport is read straight from the chain and links every number to its proof. Open one to see its QR code.
      </p>
      {PASSPORT_CHAINS.map((c) => <ChainList key={c.chainId} chain={c} />)}
      {PASSPORT_CHAINS.length === 0 && <p className="text-xs" style={{ color: T.subtle }}>No V3 network is enabled yet.</p>}
      {PASSPORT_PENDING_CHAINS.map((c) => (
        <p key={c.chainId} className="text-[11px]" style={{ color: T.subtle }}>{c.name}: V3 is deployed but its passport views are not set up yet.</p>
      ))}
    </div>
  );
}
