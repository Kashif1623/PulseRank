import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ExternalLink, HeartPulse } from "lucide-react";
import { T, box } from "./style";
import { aevumCheckUrl, fetchAevumRecord, formatHitRate, AEVUM_TTL_MS, type AevumRecord } from "./aevum";
import { CLIENT_WORDS, countsText, pillText, type Concentration } from "./concentration";
import { checkedAtText, liveCheckText, pickHealthEndpoint, runSiteCheck, walletHealth, type LiveCheck } from "./health";
import type { AgentProfile } from "./metadataFetch";

const short = (a: string) => (a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a);

function Pill({ tone, children }: { tone: "good" | "warn" | "neutral"; children: React.ReactNode }) {
  const c = tone === "good" ? ["rgba(16,185,129,0.12)", "#047857"] : tone === "warn" ? ["rgba(245,158,11,0.14)", "#b45309"] : ["rgba(100,116,139,0.12)", T.muted];
  return <span className="inline-block rounded-full px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap" style={{ background: c[0], color: c[1] }}>{children}</span>;
}

// ── Aevum track record ────────────────────────────────────────────────────────────────────────────────────────

/** Read-only, cached per wallet for 5 minutes. A failure resolves to "error", which the card hides. */
export function useAevumRecord(wallet: string | undefined) {
  return useQuery<AevumRecord>({
    queryKey: ["aevum", wallet?.toLowerCase() ?? ""],
    queryFn: () => fetchAevumRecord(wallet ?? ""),
    enabled: !!wallet,
    staleTime: AEVUM_TTL_MS,
    retry: false,
  });
}

export function AevumView({ record, wallet }: { record: AevumRecord | undefined; wallet: string }) {
  if (!record || record.status === "error") return null;               // never a broken or alarming card
  const link = aevumCheckUrl(wallet);
  return (
    <div className="rounded-2xl p-4" style={box}>
      <h2 className="text-sm font-semibold" style={{ color: T.ink }}>Aevum track record</h2>
      <p className="mt-0.5 text-[11px]" style={{ color: T.subtle }}>Read-only, from app.aevumprotocol.io. It is separate from the PulseRank score and never changes it.</p>
      {record.status === "none" ? (
        <p className="mt-2 text-xs" style={{ color: T.muted }}>No Aevum record found</p>
      ) : record.status === "running" ? (
        <p className="mt-2 text-xs" style={{ color: T.muted }}>{record.running === 1 ? "1 call locked, not graded yet" : `${record.running} calls locked, not graded yet`}</p>
      ) : (
        <>
          <div className="mt-3 grid grid-cols-3 gap-2 text-center">
            {([["Right", record.correct], ["Wrong", record.wrong], ["Abandoned", record.abandoned]] as const).map(([label, n]) => (
              <div key={label} className="rounded-xl py-2" style={{ background: "rgba(255,255,255,0.7)" }}>
                <div className="text-lg font-semibold" style={{ color: T.ink }}>{n}</div>
                <div className="text-[11px]" style={{ color: T.subtle }}>{label}</div>
              </div>
            ))}
          </div>
          <p className="mt-2 text-xs" style={{ color: T.muted }}>
            {record.tooFew
              ? `too few calls to judge (${record.counted} counted of ${record.minCalls} needed)`
              : record.hitRatePct !== null ? `Hit rate ${formatHitRate(record.hitRatePct)} over ${record.counted} counted calls` : `${record.counted} counted calls`}
          </p>
          <p className="mt-0.5 text-[11px]" style={{ color: T.subtle }}>Abandoned calls count as wrong.</p>
        </>
      )}
      {link && (
        <a href={link} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex items-center gap-1 text-[11px] underline" style={{ color: T.accent }}>
          Check this wallet on Aevum <ExternalLink size={11} />
        </a>
      )}
    </div>
  );
}

export function AevumCard({ wallet }: { wallet: string }) {
  const q = useAevumRecord(wallet);
  return <AevumView record={q.data} wallet={wallet} />;
}

// ── client concentration ─────────────────────────────────────────────────────────────────────────────────────

export function ConcentrationCard({ c }: { c: Concentration }) {
  if (c.total === 0) return null;
  return (
    <div className="rounded-2xl p-4" style={box}>
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold" style={{ color: T.ink }}>Client concentration</h2>
        <Pill tone={c.level === "diverse" ? "good" : c.level === "high" ? "warn" : "neutral"}>{pillText(c, CLIENT_WORDS)}</Pill>
      </div>
      <p className="mt-2 text-xs" style={{ color: T.muted }}>{countsText(c, CLIENT_WORDS)}. Top client: {c.topSharePct}% of counted streams.</p>
      <p className="mt-1 text-[11px]" style={{ color: T.subtle }}>An informational signal from the data above. It does not change the onchain contract score.</p>
    </div>
  );
}

// ── health check ─────────────────────────────────────────────────────────────────────────────────────────────

export function HealthCard({ owner, payout, profile, onChecked }: { owner: string; payout: string; profile: AgentProfile | undefined; onChecked?: (r: LiveCheck) => void }) {
  const w = walletHealth(owner, payout);
  const endpoint = profile && profile.status === "ok" ? pickHealthEndpoint(profile.data.endpoints) : null;
  const [result, setResult] = useState<LiveCheck | "running" | null>(null);
  const run = async () => {
    if (!endpoint || result === "running") return;
    setResult("running");
    const r = await runSiteCheck(endpoint.url);
    setResult(r);
    onChecked?.(r);
  };
  let host = "";
  try { host = endpoint ? new URL(endpoint.url).host : ""; } catch { host = ""; }
  return (
    <div className="rounded-2xl p-4" style={box}>
      <h2 className="flex items-center gap-1.5 text-sm font-semibold" style={{ color: T.ink }}><HeartPulse size={14} style={{ color: T.accent }} /> Health check</h2>
      <p className="mt-0.5 text-[11px]" style={{ color: T.subtle }}>Separate from settled USDC history. It checks wiring, not the quality of the work.</p>
      <dl className="mt-3 space-y-2 text-xs">
        <div className="flex items-start justify-between gap-3">
          <dt style={{ color: T.muted }}>Payout wallet</dt>
          <dd className="text-right">
            {w.same ? <Pill tone="good">Same as the registered owner</Pill> : <Pill tone="neutral">Different wallet</Pill>}
            {!w.same && <span className="mt-1 block font-mono text-[11px] break-all" style={{ color: T.subtle }}>{short(payout)} (owner {short(owner)})</span>}
          </dd>
        </div>
        <div className="flex items-start justify-between gap-3">
          <dt style={{ color: T.muted }}>Public endpoint</dt>
          <dd className="text-right">
            {endpoint ? (
              <>
                <span className="block font-mono text-[11px] break-all" style={{ color: T.ink }}>{host} ({endpoint.kind})</span>
                <button type="button" onClick={() => { void run(); }} disabled={result === "running"} className="mt-1 rounded-lg px-2.5 py-1 text-[11px] font-semibold disabled:opacity-60"
                  style={{ background: "rgba(14,165,233,0.12)", color: T.accent }}>{result === "running" ? "Checking…" : "Run live check"}</button>
                {result && result !== "running" && (
                  <span className="mt-1 block text-[11px]" style={{ color: result.state === "reachable" ? "#047857" : "#b45309" }} data-site-check>{liveCheckText(result)}{checkedAtText(result) ? <span className="block" style={{ color: T.subtle }}>{checkedAtText(result)}</span> : null}</span>
                )}
              </>
            ) : <span style={{ color: T.subtle }}>None declared (https only)</span>}
          </dd>
        </div>
      </dl>
      {endpoint && <p className="mt-2 text-[11px]" style={{ color: T.subtle }}>Only runs when you press the button. PulseRank's own server makes the request. "Reachable" means the site answered without a server error.</p>}
    </div>
  );
}
