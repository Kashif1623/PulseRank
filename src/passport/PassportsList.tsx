// "V3 Passports" home: the V3 agents on each test network, every row linking to its public passport.
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { PASSPORT_CHAINS, PASSPORT_PENDING_CHAINS, readClient, type PassportChain } from "./config";
import { loadAgentList, passportPath, successRatePct } from "./list";
import type { ReadClient } from "./read";
import { T, agentName, box } from "./PassportSections";
import { sharedWalletNote, walletCounts } from "../sharedWallet";
import { checkWellKnown, loadAgentProfile } from "./metadataFetch";
import { mapLimit } from "./receipts";
import { anyCheckable, availableCategories, facetsFromProfile, filterRows, type ListFilter, type RowFacets } from "./listFilter";
import { ScoreVersionTag } from "../ScoreVersionTag";
import { TIER_BG, TIER_COLOR, tierLabel } from "../scoreDisplay";
import { setSelection, useSelection } from "../v3/selection";

function ChainList({ chain }: { chain: PassportChain }) {
  const q = useQuery({
    queryKey: ["passport-list", chain.chainId],
    queryFn: () => loadAgentList(readClient(chain.chainId) as unknown as ReadClient, chain),
    staleTime: 30_000,
    retry: 1,
  });
  // Profile files are read only for agents that have one, a few at a time, and never block the list itself.
  // Categories come from the profile alone, so they show as soon as it is read. The website check is a second,
  // separate request that runs only when a visitor turns "Website vouches only" on.
  const rows = q.data?.rows ?? [];
  // Several agents can use one wallet. Nothing is hidden; the row just says so.
  const wallets = walletCounts(rows.map((r) => r.owner));
  const withProfile = rows.filter((r) => r.profileURI !== "");
  const facetsQ = useQuery({
    queryKey: ["passport-facets", chain.chainId, rows.map((r) => `${r.agentId}:${r.profileURI}`).join("|")],
    enabled: withProfile.length > 0,
    staleTime: 5 * 60_000,
    retry: false,
    queryFn: async () => {
      const out: Record<string, RowFacets> = {};
      await mapLimit(withProfile, 4, async (r) => {
        const p = await loadAgentProfile(
          { profileURI: r.profileURI, profileHash: "0x" + "0".repeat(64), who: { chainId: chain.chainId, agentId: r.agentId, owner: r.owner, registry: chain.registry } },
          { skipDomain: true },
        );
        const f = facetsFromProfile(p);
        if (f) out[r.agentId.toString()] = f;
      });
      return out;
    },
  });
  const [filter, setFilter] = useState<ListFilter>({ category: null, verifiedOnly: false });
  const baseFacets = new Map(Object.entries(facetsQ.data ?? {}));
  const vouchQ = useQuery({
    queryKey: ["passport-vouch", chain.chainId, [...baseFacets].map(([id, f]) => `${id}:${f.origin ?? ""}`).join("|")],
    enabled: filter.verifiedOnly && anyCheckable(baseFacets),
    staleTime: 5 * 60_000,
    retry: false,
    queryFn: async () => {
      const out: Record<string, boolean> = {};
      const todo = rows.filter((r) => baseFacets.get(r.agentId.toString())?.origin);
      await mapLimit(todo, 4, async (r) => {
        const origin = baseFacets.get(r.agentId.toString())!.origin as string;
        const d = await checkWellKnown(origin, { chainId: chain.chainId, agentId: r.agentId, owner: r.owner, registry: chain.registry });
        out[r.agentId.toString()] = d.state === "verified";
      });
      return out;
    },
  });
  const facets = new Map([...baseFacets].map(([id, f]) => [id, vouchQ.data && id in vouchQ.data ? { ...f, verified: vouchQ.data[id] } : f] as const));
  const cats = availableCategories(facets);
  const canCheck = anyCheckable(facets);
  const shown = filterRows(rows, facets, filter);
  const showControls = cats.length > 0 || canCheck;
  const loadingProfiles = withProfile.length > 0 && facetsQ.isLoading;

  return (
    <div className="rounded-2xl p-4" style={box}>
      <div className="flex items-center justify-between gap-2 mb-2">
        <h3 className="text-sm font-semibold" style={{ color: T.ink }}>{chain.name}</h3>
        <span className="text-[10px] font-semibold uppercase tracking-wide rounded-full px-2 py-0.5" style={{ background: "rgba(245,158,11,0.15)", color: "#b45309" }}>
          {chain.isTestnet ? "Test network" : "Live"}
        </span>
      </div>
      {showControls && (
        <div className="mb-2 flex flex-wrap items-center gap-1.5 text-[11px]" aria-label="Filter agents">
          {cats.length > 0 && (
            <>
              <button onClick={() => setFilter((f) => ({ ...f, category: null }))} aria-pressed={filter.category === null} className="rounded-full px-2 py-0.5 font-medium"
                style={{ background: filter.category === null ? T.accent : "rgba(15,23,42,0.06)", color: filter.category === null ? "#fff" : T.muted }}>All</button>
              {cats.map((c) => (
                <button key={c} onClick={() => setFilter((f) => ({ ...f, category: f.category === c ? null : c }))} aria-pressed={filter.category === c} className="rounded-full px-2 py-0.5 font-medium"
                  style={{ background: filter.category === c ? T.accent : "rgba(15,23,42,0.06)", color: filter.category === c ? "#fff" : T.muted }}>{c}</button>
              ))}
            </>
          )}
          {canCheck && (
            <label className="ml-auto inline-flex items-center gap-1" style={{ color: T.muted }}>
              <input type="checkbox" checked={filter.verifiedOnly} onChange={(e) => setFilter((f) => ({ ...f, verifiedOnly: e.target.checked }))} /> Website vouches only
            </label>
          )}
        </div>
      )}
      {loadingProfiles && <p className="mb-1 text-[11px]" style={{ color: T.subtle }}>Reading agent profiles…</p>}
      {facetsQ.isError && <p className="mb-1 text-[11px]" style={{ color: T.subtle }}>Agent profiles could not be read right now, so there is nothing to filter by yet.</p>}
      {filter.verifiedOnly && vouchQ.isLoading && <p className="mb-1 text-[11px]" style={{ color: T.subtle }}>Asking each agent's website…</p>}
      {showControls && <p className="mb-1 text-[10px]" style={{ color: T.subtle }}>Categories are what each agent declared in its own profile file. They are not part of the verified work.</p>}
      {q.isLoading && <p className="text-xs" style={{ color: T.subtle }}>Reading agents from {chain.name}…</p>}
      {q.isError && <p className="text-xs" style={{ color: "#b91c1c" }}>Could not read this network right now. Try again in a moment.</p>}
      {q.data && q.data.rows.length > 0 && shown.length === 0 && !vouchQ.isLoading && (
        <p className="text-xs" style={{ color: T.subtle }}>{filter.verifiedOnly && !filter.category ? "No agent's website vouches for it yet." : "No agent matches this filter."}</p>
      )}
      {q.data && q.data.rows.length === 0 && <p className="text-xs" style={{ color: T.subtle }}>No agents are registered here yet.</p>}
      {shown.length > 0 && (
        <div className="grid items-center gap-2 pb-2 border-b text-xs font-semibold uppercase tracking-wider" aria-hidden="true"
             style={{ gridTemplateColumns: "1.5rem minmax(0,1fr) 3rem 3rem", color: T.subtle, borderColor: "rgba(186,230,253,0.8)" }}>
          <span>#</span><span>Agent</span><span className="text-right">Score</span><span className="text-right">Rate</span>
        </div>
      )}
      <ol className="divide-y" style={{ borderColor: "rgba(186,230,253,0.8)" }} data-v3-ranking>
        {shown.map((r, i) => {
          const tier = r.scoreInitialized ? tierLabel(r.score, r.tier) : "Unrated";
          const rate = successRatePct(r);
          return (
            <li key={r.agentId.toString()}>
              <a href={passportPath(r.chainId, r.agentId)} className="grid items-center gap-2 py-3 min-w-0" style={{ gridTemplateColumns: "1.5rem minmax(0,1fr) 3rem 3rem" }} aria-label={`Open the passport of ${agentName(r.name)}`}>
                <span className="text-xs font-bold tabular-nums" style={{ color: r.scoreInitialized ? (i === 0 ? "#b45309" : i === 1 ? "#64748b" : i === 2 ? "#c2410c" : T.subtle) : T.subtle }}>{i + 1}</span>
                <span className="flex items-center gap-1.5 min-w-0">
                  <span className="w-6 h-6 sm:w-7 sm:h-7 rounded-full flex items-center justify-center text-xs font-bold shrink-0"
                        style={{ background: TIER_BG[tier] ?? "rgba(14,165,233,0.12)", color: T.accent }}>{agentName(r.name)[0]?.toUpperCase() ?? "?"}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-xs sm:text-sm font-semibold leading-tight" style={{ color: T.ink, overflowWrap: "anywhere" }}>{agentName(r.name)}</span>
                    <span className="block text-[11px] leading-tight" style={{ color: T.subtle }}>
                      Agent #{r.agentId.toString()} · {r.totalStreams.toString()} stream{r.totalStreams === 1n ? "" : "s"}{r.active ? "" : " · inactive"}
                      {sharedWalletNote(wallets, r.owner) && <span title={sharedWalletNote(wallets, r.owner) ?? undefined}> · Shared wallet</span>}
                      {facets.get(r.agentId.toString())?.categories.length ? ` · ${facets.get(r.agentId.toString())!.categories.join(", ")} (self-declared)` : ""}
                    </span>
                    <span className="block text-[10px] sm:text-xs font-bold leading-tight" style={{ color: TIER_COLOR[tier] ?? T.subtle }}>{tier}</span>
                  </span>
                </span>
                <span className="flex flex-col items-end gap-0.5">
                  <span className="text-xs sm:text-sm font-bold tabular-nums" style={{ color: T.ink }}>{r.scoreInitialized ? r.score : "no score"}</span>
                  {r.scoreInitialized && <ScoreVersionTag version="V3" />}
                </span>
                <span className="text-[10px] sm:text-xs tabular-nums text-right" style={{ color: T.accent }}>{rate !== null ? `${rate}%` : "—"}</span>
              </a>
            </li>
          );
        })}
      </ol>
      {q.data && q.data.total > BigInt(q.data.rows.length) && (
        <p className="mt-2 text-[11px]" style={{ color: T.subtle }}>Ranked among the newest {q.data.rows.length} of {q.data.total.toString()} agents.</p>
      )}
    </div>
  );
}

export function PassportsList() {
  // One ranking at a time: the V3 test network picked in the shared choice (v3/selection). Agents of different networks, and
  // V2.3 Mainnet agents, are never ranked together: test networks use test USDC and each has its own agent ids.
  const sel = useSelection();
  const chain = PASSPORT_CHAINS.find((c) => c.chainId === sel.chainId) ?? PASSPORT_CHAINS[0];
  return (
    <div className="space-y-3">
      <p className="text-xs" style={{ color: T.subtle }}>
        V3 agents on test networks, ranked by score within one network. Each passport is read straight from the chain and links every number to its proof. Open one to see its QR code.
      </p>
      {PASSPORT_CHAINS.length > 1 && (
        <div role="group" aria-label="V3 test network" className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px]" style={{ color: T.subtle }}>V3 network:</span>
          {PASSPORT_CHAINS.map((c) => (
            <button key={c.chainId} type="button" aria-pressed={chain?.chainId === c.chainId} onClick={() => setSelection({ chainId: c.chainId })}
              className="min-h-[36px] sm:min-h-0 rounded-full px-2.5 py-1 text-[11px] font-semibold"
              style={{ background: chain?.chainId === c.chainId ? T.accent : "rgba(15,23,42,0.06)", color: chain?.chainId === c.chainId ? "#fff" : T.muted }}>{c.name}</button>
          ))}
        </div>
      )}
      {chain && <ChainList key={chain.chainId} chain={chain} />}
      {PASSPORT_CHAINS.length === 0 && <p className="text-xs" style={{ color: T.subtle }}>No V3 network is enabled yet.</p>}
      {PASSPORT_PENDING_CHAINS.map((c) => (
        <p key={c.chainId} className="text-[11px]" style={{ color: T.subtle }}>{c.name}: V3 is deployed but its passport views are not set up yet.</p>
      ))}
    </div>
  );
}
