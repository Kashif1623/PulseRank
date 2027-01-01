// One open V3 stream on the agent screen: what it is, the heartbeat window (interval, grace, next allowed time,
// timeout time), and the five agent actions with the reason beside every one that is off.
import { useState } from "react";
import { formatUnits } from "viem";
import { useAccount } from "wagmi";
import { formatSecs } from "../core/heartbeat";
import { T } from "../passport/style";
import { ActionButton, ReasonList } from "./ActionButton";
import { agentActions, heartbeatWindow, statusHashFor, type WindowPhase } from "./agent";
import type { AgentTx } from "./useV3AgentSide";
import { activeElapsedSecs, v3StatusLabel, V3_STATUS, type V3Stream } from "./write";
import { StreamVersionTag } from "../StreamVersionTag";

const MODE_NAME: Record<number, string> = { 1: "Strict", 2: "Normal", 3: "Relaxed" };
const PHASE_TONE: Record<WindowPhase, string> = { "not-started": T.amber, paused: T.amber, finished: T.subtle, closed: T.subtle, wait: T.green, due: T.amber, "timed-out": T.red };
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

interface Props { s: V3Stream; /** The test network this stream is on (Arc Testnet, Base Sepolia). */ network: string; usdcDecimals: number; isAgentParty: boolean; nowSec: number; pending: AgentTx | null; onTx: (tx: AgentTx) => void }

export function V3AgentStreamCard({ s, network, usdcDecimals, isAgentParty, nowSec, pending, onTx }: Props) {
  const { address } = useAccount();
  const [note, setNote] = useState("");
  const acts = agentActions(s, { account: address, isAgentParty, nowSec });
  const win = heartbeatWindow(s, nowSec);
  const done = activeElapsedSecs(s, nowSec);
  const pct = s.durationSecs > 0n ? Number((done * 1000n) / s.durationSecs) / 10 : 0;
  const busy = (fn: AgentTx["fn"]) => pending !== null && pending.fn === fn && "streamId" in pending && pending.streamId === s.id;
  const running = s.status === V3_STATUS.Active || s.status === V3_STATUS.Paused;

  return (
    <li className="rounded-xl p-3 space-y-2.5" style={{ background: "rgba(255,255,255,0.65)", border: `1px solid ${T.border}` }}>
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="text-sm font-bold tabular-nums" style={{ color: T.ink }}>V3 stream #{s.id.toString()} <span className="font-normal" style={{ color: T.subtle }}>· from {short(s.funder)}</span> <StreamVersionTag version="V3" network={network} className="align-middle ml-1" /></div>
        <span className="rounded-full px-2 py-0.5 text-[11px] font-semibold" style={{ color: T.muted, background: "rgba(255,255,255,0.8)", border: `1px solid ${T.border}` }}>{v3StatusLabel(s.status)}</span>
      </div>
      <div className="text-xs tabular-nums" style={{ color: T.muted }}>
        {formatUnits(s.totalAmount, usdcDecimals)} USDC · {MODE_NAME[s.mode] ?? `mode ${s.mode}`} · {formatSecs(Number(s.durationSecs))} total
        {running && <> · {formatSecs(Number(done))} used ({pct.toFixed(1)}%)</>}
      </div>

      <div className="rounded-lg px-3 py-2" role="status" aria-label="Heartbeat window" style={{ background: "rgba(14,165,233,0.06)", border: `1px solid ${T.border}` }}>
        <div className="text-xs font-bold" style={{ color: PHASE_TONE[win.phase] }}>{win.headline}</div>
        <div className="text-[11px] mt-0.5" style={{ color: T.muted }}>{win.detail}</div>
        {win.nextAt > 0 && (
          <div className="text-[11px] mt-1 tabular-nums" style={{ color: T.subtle }}>
            {win.phase === "wait" && <>Timeout comes {formatSecs(win.secsToDeadline)} from now. </>}
            {win.phase === "due" && <>Timeout in {formatSecs(win.secsToDeadline)}. </>}
            Last heartbeat {formatSecs(Math.max(0, nowSec - Number(s.lastHeartbeat)))} ago.
          </div>
        )}
      </div>

      {s.status === V3_STATUS.Active && (
        <div>
          <label className="block text-[11px] font-semibold mb-1" style={{ color: T.subtle }} htmlFor={`note-${s.id}`}>Heartbeat note (optional, only its hash goes onchain)</label>
          <input id={`note-${s.id}`} value={note} maxLength={280} onChange={(e) => setNote(e.target.value)} placeholder="e.g. all systems running"
            className="w-full rounded-lg px-3 py-2 text-xs outline-none focus:ring-2 focus:ring-sky-300/60" style={{ background: "rgba(255,255,255,0.8)", border: `1px solid ${T.border}`, color: T.ink }} />
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        <ActionButton label="Accept" primary check={acts.accept} busy={busy("acceptStream")} onClick={() => onTx({ fn: "acceptStream", streamId: s.id })} />
        <ActionButton label="Send heartbeat" primary check={acts.heartbeat} busy={busy("sendHeartbeat")} onClick={() => onTx({ fn: "sendHeartbeat", streamId: s.id, statusHash: statusHashFor(note) })} />
        <ActionButton label="Settle" check={acts.settle} busy={busy("settleStream")} onClick={() => onTx({ fn: "settleStream", streamId: s.id })} />
        <ActionButton label="End early (reclaim)" check={acts.reclaim} busy={busy("triggerReclaim")} onClick={() => onTx({ fn: "triggerReclaim", streamId: s.id })} />
        <ActionButton label="Reclaim timed out" check={acts.timeout} busy={busy("cancelTimedOutStream")} onClick={() => onTx({ fn: "cancelTimedOutStream", streamId: s.id })} />
      </div>
      <ReasonList items={[
        { label: "Accept", check: acts.accept }, { label: "Send heartbeat", check: acts.heartbeat }, { label: "Settle", check: acts.settle },
        { label: "End early", check: acts.reclaim }, { label: "Reclaim timed out", check: acts.timeout },
      ]} />
      <p className="text-[11px]" style={{ color: T.subtle }}>
        End early stops the stream now: the agent keeps what it has earned and the rest goes back to the funder, with no timeout penalty. Reclaim timed out is open to anyone once the heartbeat deadline has passed.
      </p>
    </li>
  );
}
