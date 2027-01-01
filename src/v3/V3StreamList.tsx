// The funder's own V3 streams on one test network, with Pause, Resume and Settle. Buttons follow the contract's rules
// (funderActions) and say why one is off. Amounts and times are read from the chain; nothing here is invented.
import { Loader2 } from "lucide-react";
import { ActionButton, ReasonList } from "./ActionButton";
import { formatUnits } from "viem";
import { useAccount } from "wagmi";
import { buildAddressExplorerUrl } from "../onchain-facts";
import { T } from "../passport/style";
import type { V3Deployment } from "./deployments";
import { useNowSec, useV3FunderStreams, useV3StreamAction, V3_SCAN_LIMIT, type StreamActionName } from "./useV3Funder";
import { activeElapsedSecs, funderActions, v3StatusLabel, V3_STATUS, type V3Stream } from "./write";
import { formatSecs } from "../core/heartbeat";
import { StreamVersionTag } from "../StreamVersionTag";
import { setV3Prefill } from "./prefill";

const MODE_NAME: Record<number, string> = { 1: "Strict", 2: "Normal", 3: "Relaxed" };
const STATUS_TONE: Record<number, string> = { 0: T.amber, 1: T.green, 2: T.amber, 3: T.subtle, 4: T.red, 5: T.subtle };

function StreamRow({ d, s, nowSec, onAction, pendingAction }: { d: V3Deployment; s: V3Stream; nowSec: number; onAction: (a: StreamActionName, id: bigint) => void; pendingAction: StreamActionName | null }) {
  const { address } = useAccount();
  const acts = funderActions(s, { account: address, nowSec });
  const done = activeElapsedSecs(s, nowSec);
  const pct = s.durationSecs > 0n ? Number((done * 1000n) / s.durationSecs) / 10 : 0;
  return (
    <li className="rounded-xl p-3 space-y-2" style={{ background: "rgba(255,255,255,0.65)", border: `1px solid ${T.border}` }}>
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="text-sm font-bold tabular-nums" style={{ color: T.ink }}>V3 stream #{s.id.toString()} <span className="font-normal" style={{ color: T.subtle }}>· agent #{s.agentId.toString()}</span> <StreamVersionTag version="V3" network={d.name} className="align-middle ml-1" /></div>
        <span className="rounded-full px-2 py-0.5 text-[11px] font-semibold" style={{ color: STATUS_TONE[s.status] ?? T.subtle, background: "rgba(255,255,255,0.8)", border: `1px solid ${T.border}` }}>{v3StatusLabel(s.status)}</span>
      </div>
      <div className="text-xs tabular-nums" style={{ color: T.muted }}>
        {formatUnits(s.totalAmount, d.usdcDecimals)} USDC · {MODE_NAME[s.mode] ?? `mode ${s.mode}`} · {formatSecs(Number(s.durationSecs))} total
        {s.status !== V3_STATUS.Proposed && <> · {formatSecs(Number(done))} used ({pct.toFixed(1)}%)</>}
      </div>
      <div className="flex flex-wrap gap-2 items-center">
        <ActionButton label="Pause" check={acts.pause} busy={pendingAction === "pauseStream"} onClick={() => onAction("pauseStream", s.id)} />
        <ActionButton label="Resume" check={acts.unpause} busy={pendingAction === "unpauseStream"} onClick={() => onAction("unpauseStream", s.id)} />
        <ActionButton label="Settle" primary check={acts.settle} busy={pendingAction === "settleStream"} onClick={() => onAction("settleStream", s.id)} />
        <ActionButton label="Cancel proposal" check={acts.cancel} busy={pendingAction === "cancelProposal"} onClick={() => onAction("cancelProposal", s.id)} />
        {s.status === V3_STATUS.Completed && (
          <button type="button" data-stream-again onClick={() => setV3Prefill({ chainId: d.chainId, agentId: s.agentId.toString(), amount: formatUnits(s.totalAmount, d.usdcDecimals), durationSecs: Number(s.durationSecs), mode: s.mode })}
            className="min-h-[44px] rounded-xl px-3 text-xs font-semibold" style={{ color: T.accent, background: "rgba(14,165,233,0.08)", border: `1px solid ${T.border}` }}>Stream again</button>
        )}
        <a href={buildAddressExplorerUrl(d.chainId, d.stream)} target="_blank" rel="noopener noreferrer" className="text-[11px] underline ml-auto" style={{ color: T.accent }}>Contract</a>
      </div>
      {s.status !== V3_STATUS.Completed && s.status !== V3_STATUS.Cancelled && s.status !== V3_STATUS.Reclaimed && (
        <ReasonList items={[{ label: "Pause", check: acts.pause }, { label: "Resume", check: acts.unpause }, { label: "Settle", check: acts.settle }, { label: "Cancel proposal", check: acts.cancel }]} />
      )}
      {s.status === V3_STATUS.Proposed && <p className="text-[11px]" style={{ color: T.subtle }}>Waiting for the agent to accept. If it never does, cancel the proposal, then claim your refund below.</p>}
    </li>
  );
}

export function V3StreamList({ d }: { d: V3Deployment }) {
  const { address } = useAccount();
  const nowSec = useNowSec();
  const list = useV3FunderStreams(d, address);
  const act = useV3StreamAction(d, list.refetch);
  if (!address) return null;
  return (
    <div className="glass rounded-2xl p-5" aria-label={`Your V3 streams on ${d.name}`}>
      <h3 className="display text-sm font-bold mb-1" style={{ color: T.ink }}>Your V3 streams on {d.name}</h3>
      <p className="text-[11px] mb-3" style={{ color: T.subtle }}>
        Looks at the newest {V3_SCAN_LIMIT} streams on this network{list.total !== null ? ` (${list.total.toString()} exist)` : ""}. Settling needs the agent to have accepted first.
      </p>
      {list.isLoading ? (
        <div className="flex items-center gap-2 text-xs" style={{ color: T.subtle }}><Loader2 size={13} className="animate-spin" /> Reading streams from {d.name}…</div>
      ) : list.streams.length === 0 ? (
        <p className="text-xs" style={{ color: T.subtle }}>No V3 streams from this wallet among the newest {list.scanned}.</p>
      ) : (
        <ul className="space-y-2">
          {list.streams.map((s) => (
            <StreamRow key={s.id.toString()} d={d} s={s} nowSec={nowSec} onAction={(a, id) => void act.run(a, id)}
              pendingAction={act.pending && act.pending.streamId === s.id ? act.pending.action : null} />
          ))}
        </ul>
      )}
    </div>
  );
}
