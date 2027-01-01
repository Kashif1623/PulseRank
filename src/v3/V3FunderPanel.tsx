// Funder screen, V3 side: propose a stream keyed by agentId on a test network, then manage it (see V3StreamList).
// Test networks only (Base Sepolia, Arc Testnet). The V2.3 flow on Arc Mainnet is a different component and is not touched.
import { useEffect, useState } from "react";
import { ConnectKitButton } from "connectkit";
import { ExternalLink, Loader2, Wallet } from "lucide-react";
import { useAccount } from "wagmi";
import { DEFAULT_MODE_TIMING, modeWindowLabel } from "../core/heartbeat";
import { buildTxExplorerUrl } from "../onchain-facts";
import { T } from "../passport/style";
import { V3_WRITE_CHAINS, type V3Deployment } from "./deployments";
import { FaucetLink } from "./FaucetLink";
import { selectedDeployment, setSelection, useSelection } from "./selection";
import { useV3Agent, useV3Fund } from "./useV3Funder";
import { V3ClaimCard } from "./V3ClaimCard";
import { clearV3Prefill, durationFields, useV3Prefill, type V3Prefill } from "./prefill";
import { V3StreamList } from "./V3StreamList";
import { agentNameFromBytes32 } from "./write";

const inputStyle: React.CSSProperties = { background: "rgba(255,255,255,0.80)", border: `1px solid ${T.border}`, color: T.ink };
const inputCls = "w-full rounded-xl px-4 py-3 text-sm outline-none transition-all focus:ring-2 focus:ring-sky-300/60 placeholder-slate-400";
const labelCls = "block text-xs font-semibold uppercase tracking-wider mb-1.5";
const UNIT_SECS = { minutes: 60, hours: 3600, days: 86400 } as const;
type Unit = keyof typeof UNIT_SECS;

function AgentField({ d, a, text, onText }: { d: V3Deployment; a: ReturnType<typeof useV3Agent>; text: string; onText: (v: string) => void }) {
  return (
    <div>
      <label className={labelCls} style={{ color: T.subtle }} htmlFor="v3-agent">Agent (V3 agent ID or owner address)</label>
      <input id="v3-agent" className={inputCls} style={inputStyle} placeholder="e.g. 2, or 0x…" value={text} onChange={(e) => onText(e.target.value)} />
      {a.state === "loading" && <p className="text-xs mt-1" style={{ color: T.subtle }}>Looking up the agent on {d.name}…</p>}
      {a.state === "missing" && <p className="text-xs mt-1" style={{ color: T.red }}>No V3 agent found on {d.name} for that input. V2.3 agents are not carried over: the agent registers on V3 first.</p>}
      {a.state === "inactive" && <p className="text-xs mt-1" style={{ color: T.amber }}>This agent is deactivated, so it cannot receive a stream.</p>}
      {a.state === "found" && a.agent && a.agentId !== null && (
        <p className="text-xs mt-1 tabular-nums" style={{ color: T.muted }}>
          Agent #{a.agentId.toString()} · {agentNameFromBytes32(a.agent.name)} · owner {a.agent.owner.slice(0, 6)}…{a.agent.owner.slice(-4)}
        </p>
      )}
      {a.ids.length > 1 && (
        <div className="flex flex-wrap gap-1.5 mt-1.5" aria-label="This owner has several agents">
          {a.ids.map((id) => (
            <button key={id.toString()} type="button" onClick={() => a.pick(id)} className="min-h-[44px] sm:min-h-0 rounded-lg px-2.5 py-1 text-xs font-semibold"
              style={{ background: a.agentId === id ? "rgba(2,132,199,0.14)" : "rgba(255,255,255,0.6)", border: `1px solid ${a.agentId === id ? T.accent : T.border}`, color: a.agentId === id ? T.accent : T.muted }}>
              Agent #{id.toString()}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function ProposeCard({ d }: { d: V3Deployment }) {
  const { isConnected } = useAccount();
  const [agentText, setAgentText] = useState("");
  const [amount, setAmount] = useState("");
  const [mode, setMode] = useState(2);
  const [durationVal, setDurationVal] = useState("");
  const [unit, setUnit] = useState<Unit>("minutes");
  const durationSecs = Math.round((parseFloat(durationVal) || 0) * UNIT_SECS[unit]);

  // "Stream again" (from the list below) and "Stream to this agent" (from a scanned card) hand their values over here once.
  const prefill = useV3Prefill();
  const [applied, setApplied] = useState<V3Prefill | null>(null);
  if (prefill && prefill !== applied && prefill.chainId === d.chainId) {
    // Adjusting state while rendering (React's pattern for "a prop changed"), so the form never flashes the old values.
    setApplied(prefill);
    setAgentText(prefill.agentId);
    setAmount(prefill.amount ?? "");
    setMode(prefill.mode ?? 2);
    const f = prefill.durationSecs !== undefined ? durationFields(prefill.durationSecs) : { value: "", unit: "minutes" as Unit };
    setDurationVal(f.value);
    setUnit(f.unit);
  }
  useEffect(() => {
    if (!prefill || prefill !== applied) return;
    clearV3Prefill();                                                    // used up: it is applied once
    document.getElementById("v3-propose")?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  }, [prefill, applied]);

  const a = useV3Agent(d, agentText);
  const flow = useV3Fund(d, { agentId: a.state === "found" ? a.agentId : null, amount, durationSecs, mode }, () => { setAmount(""); setDurationVal(""); });
  const ready = flow.built.ok && !flow.insufficient;

  if (!isConnected) {
    return (
      <div className="flex flex-col items-center gap-3 rounded-2xl py-8 px-6 text-center" style={{ border: "1.5px dashed rgba(14,165,233,0.35)", background: "rgba(14,165,233,0.06)" }}>
        <Wallet size={18} style={{ color: T.accent }} />
        <p className="text-xs" style={{ color: T.subtle }}>Connect your wallet to propose a V3 test stream.</p>
        <ConnectKitButton />
      </div>
    );
  }
  return (
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void flow.fund(); }}>
      <AgentField d={d} a={a} text={agentText} onText={setAgentText} />
      <div>
        <label className={labelCls} style={{ color: T.subtle }} htmlFor="v3-amount">Total amount (USDC) <span style={{ color: T.accent, fontWeight: 400 }}>· min 0.20</span></label>
        <input id="v3-amount" className={inputCls + " tabular-nums"} style={inputStyle} inputMode="decimal" placeholder="e.g. 1.00" value={amount} onChange={(e) => setAmount(e.target.value)} />
        <p className="text-[11px] mt-1 tabular-nums" style={{ color: T.subtle }}>Your test USDC on {d.name}: {flow.usdcDisplay}</p>
      </div>
      <div>
        <span className={labelCls} style={{ color: T.subtle }}>Duration</span>
        <div className="flex gap-2">
          <input aria-label="Duration" className={inputCls + " flex-1 tabular-nums"} style={inputStyle} type="number" min="1" step="1" placeholder="e.g. 5" value={durationVal} onChange={(e) => setDurationVal(e.target.value)} />
          <div className="flex rounded-xl overflow-hidden shrink-0" style={{ border: `1px solid ${T.border}` }}>
            {(Object.keys(UNIT_SECS) as Unit[]).map((u) => (
              <button key={u} type="button" onClick={() => setUnit(u)} className="min-h-[44px] px-3 text-xs font-semibold capitalize"
                style={{ background: unit === u ? "rgba(2,132,199,0.14)" : "rgba(255,255,255,0.70)", color: unit === u ? T.accent : T.muted }}>{u}</button>
            ))}
          </div>
        </div>
      </div>
      <div>
        <span className={labelCls} style={{ color: T.subtle }}>Heartbeat mode</span>
        <div className="grid grid-cols-3 gap-2">
          {([1, 2, 3] as const).map((m) => (
            <button key={m} type="button" onClick={() => setMode(m)} aria-pressed={mode === m} className="rounded-xl px-3 py-2.5 text-left min-h-[44px]"
              style={{ background: mode === m ? "rgba(2,132,199,0.10)" : "rgba(255,255,255,0.60)", border: `1px solid ${mode === m ? T.accent : T.border}` }}>
              <div className="text-sm font-semibold" style={{ color: mode === m ? T.accent : T.ink }}>{["", "Strict", "Normal", "Relaxed"][m]}</div>
              <div className="text-xs mt-0.5 whitespace-nowrap" style={{ color: T.subtle }}>{modeWindowLabel(DEFAULT_MODE_TIMING[m].interval, DEFAULT_MODE_TIMING[m].grace)}</div>
            </button>
          ))}
        </div>
      </div>
      <p className="text-[11px] rounded-lg px-3 py-2" style={{ background: "rgba(14,165,233,0.06)", border: `1px solid ${T.border}`, color: T.subtle }}>
        V3 starts the stream when the agent accepts, and records a first heartbeat then. No penalty or bond applies at launch. Funds stay in escrow until you settle or reclaim.
      </p>
      {flow.wrongChain && <p className="text-xs" style={{ color: T.amber }}>Your wallet is on another network. It will ask to switch to {d.name} when you continue.</p>}
      {!flow.built.ok && (amount || durationVal || agentText) && <p className="text-xs" style={{ color: T.subtle }}>{flow.built.error}</p>}
      <button type="submit" disabled={flow.busy || !ready} className="w-full min-h-[44px] rounded-xl py-3.5 text-sm font-bold transition-all hover:brightness-105 active:scale-[0.98] flex items-center justify-center gap-2 disabled:opacity-60 disabled:cursor-not-allowed"
        style={{ background: "linear-gradient(135deg, #0284c7 0%, #06b6d4 100%)", color: "#fff", boxShadow: "0 4px 14px rgba(2,132,199,0.28)" }}>
        {flow.busy && <Loader2 size={15} className="animate-spin" />}{flow.label}
      </button>
      {flow.insufficient && <p className="text-xs text-center" style={{ color: T.amber }}>Your test USDC ({flow.usdcDisplay}) is below this budget. Use "Get test USDC" in the sidebar.</p>}
      {flow.error && <p className="text-xs text-center" role="alert" style={{ color: T.red }}>{flow.error}</p>}
      {flow.phase === "success" && flow.lastTx && (
        <p className="text-xs text-center" style={{ color: T.green }}>
          {flow.lastTx.streamId !== null ? `Stream #${flow.lastTx.streamId.toString()} proposed. ` : "Stream proposed. "}The agent can now accept.{" "}
          <a href={buildTxExplorerUrl(d.chainId, flow.lastTx.hash)} target="_blank" rel="noopener noreferrer" className="underline inline-flex items-center gap-1" style={{ color: T.accent }}>View transaction <ExternalLink size={11} /></a>
        </p>
      )}
    </form>
  );
}

export function V3FunderPanel() {
  // The network is the one shared choice (see selection.ts): the same on every tab, kept for the session.
  const sel = useSelection();
  const d = selectedDeployment(sel);
  const chainId = d?.chainId ?? 0;
  const setChainId = (id: number) => setSelection({ chainId: id });
  if (!d) return <div className="glass rounded-2xl p-5 text-sm" style={{ color: T.subtle }}>No V3 test deployment is configured.</div>;
  return (
    <div className="space-y-4">
      <div className="glass rounded-2xl p-5 sm:p-6">
        <div className="flex items-start justify-between gap-3 flex-wrap mb-1">
          <h2 className="display text-lg font-bold" style={{ color: T.ink }}>Create a V3 stream</h2>
          <div role="tablist" aria-label="V3 network" className="inline-flex rounded-xl p-1" style={{ background: "rgba(255,255,255,0.60)", border: `1px solid ${T.border}` }}>
            {V3_WRITE_CHAINS.map((c) => (
              <button key={c.chainId} role="tab" type="button" aria-selected={c.chainId === chainId} onClick={() => setChainId(c.chainId)}
                className="min-h-[44px] sm:min-h-0 rounded-lg px-3 py-1.5 text-xs font-semibold"
                style={{ background: c.chainId === chainId ? "rgba(2,132,199,0.14)" : "transparent", color: c.chainId === chainId ? T.accent : T.muted }}>{c.name}</button>
            ))}
          </div>
        </div>
        <p className="text-sm mb-5" style={{ color: T.subtle }}>Escrow test USDC for an agent, keyed by its V3 agent ID, on {d.name}. <FaucetLink className="ml-1" /></p>
        <div id="v3-propose"><ProposeCard key={d.chainId} d={d} /></div>
      </div>
      <V3StreamList key={d.chainId} d={d} />
      <V3ClaimCard key={`claim-${d.chainId}`} d={d} />
    </div>
  );
}
