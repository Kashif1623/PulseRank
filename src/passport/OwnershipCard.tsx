// "Website ownership": does the agent's own site repeat this agent's id, network and owner wallet? Read-only and separate from the score.
import { useQuery } from "@tanstack/react-query";
import { Copy, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { getAddress } from "viem";
import { T, box } from "./style";
import { VALID8_TTL_MS } from "../valid8/api";
import { WELL_KNOWN_PATH } from "./metadata";
import { checkOwnership, networkOf, ownershipCheckedText, ownershipFile, ownershipReasonText, type OwnershipState, type OwnershipWho } from "./ownership";

export const VERIFIED_TEXT = "Website verified by owner";
export const NOT_VERIFIED_TEXT = "Not verified";

function Chip({ good, children }: { good: boolean; children: React.ReactNode }) {
  return <span className="inline-block rounded-full px-2 py-0.5 text-[11px] font-semibold" style={good ? { background: "rgba(16,185,129,0.12)", color: "#047857" } : { background: "rgba(100,116,139,0.12)", color: T.muted }} data-ownership-chip>{children}</span>;
}

export function OwnershipView({ state, loading, origin, who, chainName }: { state: OwnershipState | undefined; loading: boolean; origin: string | null; who: OwnershipWho; chainName: string }) {
  const [copied, setCopied] = useState(false);
  const file = ownershipFile(who);
  const host = origin ? origin.replace(/^https?:\/\//, "") : null;
  const copy = () => { void navigator.clipboard?.writeText(file).then(() => setCopied(true), () => setCopied(false)); };
  const checked = state ? ownershipCheckedText(state.checkedAt) : null;
  return (
    <div className="rounded-2xl p-4" style={box} data-ownership-block>
      <h2 className="flex items-center gap-1.5 text-sm font-semibold" style={{ color: T.ink }}><ShieldCheck size={14} style={{ color: T.accent }} /> Website ownership</h2>
      <p className="mt-0.5 text-[11px]" style={{ color: T.subtle }}>Checks that the agent's own website repeats this agent's id, network and owner wallet. It is informational and never changes the PulseRank score.</p>
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        {loading ? <span className="text-xs" style={{ color: T.muted }}>Checking the website…</span>
          : state?.state === "verified" ? <Chip good>{VERIFIED_TEXT}</Chip> : <Chip good={false}>{NOT_VERIFIED_TEXT}</Chip>}
        {host && <span className="font-mono text-[11px] break-all" style={{ color: T.subtle }}>{host}</span>}
      </div>
      {!loading && state && state.state === "not_verified" && <p className="mt-1 text-xs" style={{ color: T.muted }} data-ownership-reason>{ownershipReasonText(state.reason)}</p>}
      {!loading && checked && <p className="mt-0.5 text-[11px]" style={{ color: T.subtle }}>{checked}</p>}
      {!loading && state?.state !== "verified" && (
        <div className="mt-3 rounded-xl p-3" style={{ background: "rgba(255,255,255,0.7)", border: `1px solid ${T.border}` }} data-ownership-howto>
          <p className="text-xs font-semibold" style={{ color: T.ink }}>For the owner of this agent</p>
          <p className="mt-0.5 text-[11px]" style={{ color: T.muted }}>
            Put this file at <span className="font-mono break-all">{host ? `https://${host}` : "https://your-site"}{WELL_KNOWN_PATH}</span>. The owner wallet must be the registered owner of agent #{who.agentId.toString()} on {chainName} ({networkOf(who.chainId)}).
          </p>
          <pre className="mt-2 overflow-x-auto rounded-lg p-2 text-[11px] leading-snug" style={{ background: "rgba(15,23,42,0.05)", color: T.ink }} data-ownership-file>{file}</pre>
          <button type="button" onClick={copy} className="mt-2 inline-flex min-h-[44px] items-center gap-1.5 rounded-xl px-3 text-xs font-semibold" style={{ color: T.accent, background: "rgba(14,165,233,0.08)", border: `1px solid ${T.border}` }}>
            <Copy size={12} /> {copied ? "Copied" : "Copy the file"}
          </button>
        </div>
      )}
    </div>
  );
}

export function OwnershipCard({ chain, agentId, owner, origin }: { chain: { chainId: number; name: string }; agentId: bigint; owner: string; origin: string | null }) {
  const who: OwnershipWho = { chainId: chain.chainId, agentId, owner: getAddress(owner) };
  const q = useQuery<OwnershipState>({
    queryKey: ["ownership", chain.chainId, agentId.toString(), who.owner, origin],
    queryFn: () => checkOwnership(origin, who),
    staleTime: VALID8_TTL_MS,
    retry: false,
    enabled: origin !== null,
  });
  return <OwnershipView state={origin === null ? { state: "not_verified", reason: "no_website" } : q.data} loading={origin !== null && q.isLoading} origin={origin} who={who} chainName={chain.name} />;
}
