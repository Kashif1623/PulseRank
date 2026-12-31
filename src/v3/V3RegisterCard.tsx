// Register a V3 agent from the Agent screen (test networks). The wallet that sends this becomes the agent's owner.
// Optional payout address and operator. The new agent id is shown from the receipt.
import { useEffect, useRef, useState } from "react";
import { ExternalLink, Loader2 } from "lucide-react";
import { useAccount } from "wagmi";
import { buildTxExplorerUrl } from "../onchain-facts";
import { T } from "../passport/style";
import type { V3Deployment } from "./deployments";
import { FaucetLink } from "./FaucetLink";
import { buildRegistration } from "./registration";
import { useNameAvailability, useV3Register } from "./useV3Register";

const field = "w-full rounded-xl px-4 py-3 text-sm outline-none focus:ring-2 focus:ring-sky-300/60 placeholder-slate-400";
const fieldStyle: React.CSSProperties = { background: "rgba(255,255,255,0.80)", border: `1px solid ${T.border}`, color: T.ink };
const lab = "block text-xs font-semibold uppercase tracking-wider mb-1.5";

export function V3RegisterCard({ d, onRegistered, defaultOpen, focus }: { d: V3Deployment; onRegistered?: (agentId: bigint | null) => void; defaultOpen?: boolean; focus?: boolean }) {
  const ref = useRef<HTMLDetailsElement>(null);
  // Arriving from "Try V3 on testnet": bring the form into view.
  useEffect(() => { if (focus) ref.current?.scrollIntoView?.({ behavior: "smooth", block: "start" }); }, [focus]);
  const { address } = useAccount();
  const [name, setName] = useState("");
  const [uri, setUri] = useState("");
  const [rate, setRate] = useState("0");
  const [payout, setPayout] = useState("");
  const [operator, setOperator] = useState("");
  const flow = useV3Register(d, onRegistered);
  const avail = useNameAvailability(d, name);
  const built = buildRegistration({ owner: address, name, profileURI: uri, minDailyRate: rate, payout, operator, usdcDecimals: d.usdcDecimals });
  const touched = name !== "" || uri !== "" || payout !== "" || operator !== "";
  const taken = avail.takenBy !== null;

  return (
    <details ref={ref} id="v3-register" className="rounded-xl p-3" open={defaultOpen} style={{ background: "rgba(255,255,255,0.65)", border: `1px solid ${T.border}` }}>
      <summary className="cursor-pointer min-h-[44px] sm:min-h-0 flex items-center text-sm font-bold" style={{ color: T.ink }}>Register a new V3 agent on {d.name}</summary>
      <form className="space-y-3 mt-3" onSubmit={(e) => { e.preventDefault(); if (built.ok && !taken) void flow.register(built.value); }}>
        <p className="text-[11px]" style={{ color: T.subtle }}>The connected wallet becomes the agent&apos;s owner. A V3 agent is separate from any V2.3 agent: it gets a new ID on {d.name}. Your wallet will be asked to switch to {d.name} when you register. Test USDC only. <FaucetLink className="ml-1" /></p>
        <div>
          <label className={lab} style={{ color: T.subtle }} htmlFor="reg-name">Name</label>
          <input id="reg-name" className={field} style={fieldStyle} placeholder="e.g. my-research-agent" autoCapitalize="none" autoCorrect="off" value={name} onChange={(e) => setName(e.target.value.toLowerCase())} />
          <p className="text-[11px] mt-1" style={{ color: taken ? T.red : T.subtle }}>
            {taken ? `Already taken by agent #${avail.takenBy} on ${d.name}.` : avail.checked ? "Name is free." : "3 to 32 characters: lowercase letters, numbers, dots, dashes, underscores. Cannot be changed later."}
          </p>
        </div>
        <div>
          <label className={lab} style={{ color: T.subtle }} htmlFor="reg-uri">Profile link (optional)</label>
          <input id="reg-uri" className={field} style={fieldStyle} placeholder="https://… or ipfs://…" autoCapitalize="none" value={uri} onChange={(e) => setUri(e.target.value)} />
        </div>
        <div>
          <label className={lab} style={{ color: T.subtle }} htmlFor="reg-rate">Minimum daily rate (USDC)</label>
          <input id="reg-rate" className={field + " tabular-nums"} style={fieldStyle} inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} />
        </div>
        <div>
          <label className={lab} style={{ color: T.subtle }} htmlFor="reg-payout">Payout address (optional)</label>
          <input id="reg-payout" className={field} style={fieldStyle} placeholder="Leave blank to be paid to this wallet" autoCapitalize="none" value={payout} onChange={(e) => setPayout(e.target.value)} />
        </div>
        <div>
          <label className={lab} style={{ color: T.subtle }} htmlFor="reg-op">Operator (optional)</label>
          <input id="reg-op" className={field} style={fieldStyle} placeholder="A wallet that may accept streams and send heartbeats" autoCapitalize="none" value={operator} onChange={(e) => setOperator(e.target.value)} />
          <p className="text-[11px] mt-1" style={{ color: T.subtle }}>An operator needs a second confirmation after registration.</p>
        </div>
        {!built.ok && touched && <p className="text-xs" style={{ color: T.subtle }}>{built.error}</p>}
        <button type="submit" disabled={!address || !built.ok || taken || flow.busy} className="w-full min-h-[44px] rounded-xl py-3 text-sm font-bold flex items-center justify-center gap-2 disabled:opacity-60 disabled:cursor-not-allowed"
          style={{ background: "linear-gradient(135deg, #0284c7 0%, #06b6d4 100%)", color: "#fff" }}>
          {flow.busy && <Loader2 size={15} className="animate-spin" />}
          {flow.phase === "switching" ? "Switching network…" : flow.phase === "registering" ? "Registering…" : flow.phase === "operator" ? "Adding operator…" : "Register agent"}
        </button>
        {!address && <p className="text-xs font-semibold text-center" role="note" data-register-hint style={{ color: T.amber }}>Connect your wallet to register</p>}
        {flow.error && <p className="text-xs" role="alert" style={{ color: T.red }}>{flow.error}</p>}
        {flow.phase === "done" && flow.result && (
          <div className="rounded-lg px-3 py-2 space-y-1" role="status" style={{ background: "rgba(22,163,74,0.08)", border: "1px solid rgba(22,163,74,0.3)" }}>
            <p className="text-sm font-bold" style={{ color: T.green }}>{flow.result.agentId !== null ? `Agent #${flow.result.agentId.toString()} registered on ${d.name}.` : `Agent registered on ${d.name}.`}</p>
            {flow.result.agentId !== null && <p className="text-xs" style={{ color: T.muted }}>Use this agent ID when someone funds you: <b className="tabular-nums">{flow.result.agentId.toString()}</b></p>}
            {flow.result.operatorError && <p className="text-xs" style={{ color: T.amber }}>{flow.result.operatorError}</p>}
            <a href={buildTxExplorerUrl(d.chainId, flow.result.hash)} target="_blank" rel="noopener noreferrer" className="text-xs underline inline-flex items-center gap-1" style={{ color: T.accent }}>View transaction <ExternalLink size={11} /></a>
          </div>
        )}
      </form>
    </details>
  );
}
