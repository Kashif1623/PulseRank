import { useEffect, useState } from "react";
import { Activity, Loader2 } from "lucide-react";
import { V3_CHAIN_ID, V3_ENABLED } from "./config";
import { agoText, describeLiveness } from "./status";
import { useAgentStatusV3 } from "./useAgentStatusV3";

const T = { ink: "#0f172a", muted: "#334155", subtle: "#64748b", accent: "#0284c7", green: "#16a34a", amber: "#b45309", red: "#dc2626", border: "rgba(186,230,253,0.80)" };
const TONE: Record<string, string> = { good: T.green, warn: T.amber, bad: T.red, muted: T.subtle };

function Stat({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="rounded-lg px-3 py-2" style={{ background: "rgba(255,255,255,0.7)", border: `1px solid ${T.border}` }}>
      <div className="text-[10px] font-semibold uppercase" style={{ color: T.subtle, letterSpacing: "0.08em" }}>{label}</div>
      <div className="text-sm font-bold tabular-nums" style={{ color: T.ink }}>{value}</div>
    </div>
  );
}

/**
 * Live heartbeat health of one V3 agent, read only from the chain. Renders nothing until a V3 stream address is
 * configured, so it can ship before V3 is deployed.
 */
export function AgentStatusV3() {
  const [input, setInput] = useState("");
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const t = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 15_000);
    return () => clearInterval(t);
  }, []);

  const agentId = /^\d+$/.test(input.trim()) ? BigInt(input.trim()) : null;
  const { data, isLoading, error } = useAgentStatusV3(agentId);
  if (!V3_ENABLED) return null;

  const view = data ? describeLiveness(data.liveness) : null;
  return (
    <section className="rounded-2xl p-4" style={{ background: "rgba(255,255,255,0.70)", border: `1px solid ${T.border}`, backdropFilter: "blur(18px)" }}>
      <div className="flex items-center gap-2">
        <Activity size={16} style={{ color: T.accent }} aria-hidden />
        <h3 className="text-sm font-bold" style={{ color: T.ink }}>Agent status (V3, live from the chain)</h3>
      </div>
      <label className="mt-3 block text-xs font-semibold" style={{ color: T.muted }} htmlFor="v3-agent-id">Agent ID</label>
      <input
        id="v3-agent-id" inputMode="numeric" value={input} onChange={e => setInput(e.target.value)} placeholder="For example 1"
        className="mt-1 w-full rounded-lg px-3 py-2 text-sm outline-none"
        style={{ background: "rgba(255,255,255,0.9)", border: `1px solid ${T.border}`, color: T.ink, minHeight: 44 }}
      />
      {agentId !== null && isLoading && (
        <p className="mt-3 flex items-center gap-2 text-xs" style={{ color: T.subtle }}><Loader2 size={14} className="animate-spin" /> Reading the chain</p>
      )}
      {agentId !== null && error && (
        <p className="mt-3 text-xs" style={{ color: T.red }}>Could not read this agent from chain {V3_CHAIN_ID}. Check the agent ID and try again.</p>
      )}
      {data && view && (
        <div className="mt-3 space-y-3">
          <div>
            <span className="text-base font-bold" style={{ color: TONE[view.tone] }}>{view.label}</span>
            <p className="text-xs text-pretty" style={{ color: T.muted }}>{view.hint}</p>
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            <Stat label="Last heartbeat" value={agoText(data.lastHeartbeatAt, now)} />
            <Stat label="Running streams" value={data.running} />
            <Stat label="Waiting to settle" value={data.awaitingSettlement} />
            <Stat label="Paused" value={data.paused} />
            <Stat label="With milestones" value={data.taskStreams} />
            <Stat label="Streams ever" value={data.totalStreams} />
          </div>
          {data.truncated && (
            <p className="text-xs text-pretty" style={{ color: T.amber }}>
              This agent has more streams than one refresh can read, so the numbers above are partial.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
