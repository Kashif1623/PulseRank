// Agent screen, V3 side (test networks only): the agent's streams read through PulsePassportViews, then accept,
// heartbeat, settle, end early, reclaim a timed-out stream and claim the payout. Registration and the V3 Agent Card
// are not here yet. The V2.3 Agent screen is a different component and is not touched.
import { useEffect, useRef, useState } from "react";
import { ConnectKitButton } from "connectkit";
import { Loader2, Wallet } from "lucide-react";
import { formatUnits } from "viem";
import { useAccount } from "wagmi";
import { buildAddressExplorerUrl } from "../onchain-facts";
import { T } from "../passport/style";
import { ActionButton } from "./ActionButton";
import { claimState, splitRows, type ClaimState } from "./agent";
import { V3_WRITE_CHAINS, type V3Deployment } from "./deployments";
import { FaucetLink } from "./FaucetLink";
import { selectedDeployment, setSelection, useSelection } from "./selection";
import { useNowSec } from "./useV3Funder";
import { useAgentAuth, useAgentRows, useOpenStreams, useOwnedAgentIds, usePendingPayout, useV3AgentAction, type AgentRowsResult, type AgentTx } from "./useV3AgentSide";
import { V3AgentStreamCard } from "./V3AgentStreamCard";
import { V3RegisterCard } from "./V3RegisterCard";
import { agentNameFromBytes32, parseAgentInput, v3StatusLabel, type V3Stream } from "./write";

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

type Auth = ReturnType<typeof useAgentAuth>;

export interface AgentSideViewProps {
  d: V3Deployment;
  nowSec: number;
  account: string | undefined;
  manual: string;
  onManual: (v: string) => void;
  ownedIds: readonly bigint[];
  ownedLoading: boolean;
  agentId: bigint | null;
  auth: Pick<Auth, "agent" | "loading" | "missing" | "isParty" | "isOwner" | "payout">;
  rowsLoading: boolean;
  rowsError: boolean;
  rows: AgentRowsResult | undefined;
  streams: V3Stream[];
  claim: ClaimState;
  pending: AgentTx | null;
  onTx: (tx: AgentTx) => void;
  /** Called with the new agent id after a registration; the container uses it to switch to that agent. */
  onRegistered?: (agentId: bigint | null) => void;
  /** Keep the register form open and scroll to it (the visitor came from "Try V3 on testnet"). */
  openRegister?: boolean;
}

/** Everything the agent screen shows, from plain props, so it can be rendered and tested without a wallet or a chain. */
export function AgentSideView(p: AgentSideViewProps) {
  const { d, auth, agentId } = p;
  const fmt = (v: bigint) => formatUnits(v, d.usdcDecimals);
  const closed = splitRows(p.rows?.rows ?? []).closed;
  return (
    <div className="space-y-4">
      <V3RegisterCard d={d} onRegistered={p.onRegistered} defaultOpen={p.openRegister || (p.ownedIds.length === 0 && !p.ownedLoading)} focus={p.openRegister} />
      <div>
        <label htmlFor="v3-agent-id" className="block text-xs font-semibold uppercase tracking-wider mb-1.5" style={{ color: T.subtle }}>Agent ID {p.ownedIds.length > 0 && <span className="normal-case font-normal">· your wallet owns {p.ownedIds.map((i) => `#${i}`).join(", ")}</span>}</label>
        <input id="v3-agent-id" inputMode="numeric" value={p.manual} onChange={(e) => p.onManual(e.target.value)} placeholder={p.ownedIds.length > 0 ? `Using #${p.ownedIds[0]}. Type another ID to switch.` : "Type a V3 agent ID (operators can enter the agent they run)"}
          className="w-full rounded-xl px-4 py-3 text-sm outline-none focus:ring-2 focus:ring-sky-300/60 tabular-nums" style={{ background: "rgba(255,255,255,0.80)", border: `1px solid ${T.border}`, color: T.ink }} />
      </div>

      {agentId === null ? (
        <p className="text-sm" style={{ color: T.subtle }}>
          {p.ownedLoading ? "Looking for agents owned by this wallet…" : `This wallet owns no V3 agent on ${d.name}. Register one above, or enter an agent ID to look at one.`}
        </p>
      ) : auth.loading ? (
        <div className="flex items-center gap-2 text-xs" style={{ color: T.subtle }}><Loader2 size={13} className="animate-spin" /> Reading agent #{agentId.toString()}…</div>
      ) : auth.missing || !auth.agent ? (
        <p className="text-sm" style={{ color: T.red }}>No V3 agent #{agentId.toString()} on {d.name}.</p>
      ) : (
        <>
          <div className="rounded-xl p-3 space-y-1" style={{ background: "rgba(255,255,255,0.65)", border: `1px solid ${T.border}` }}>
            <div className="text-sm font-bold" style={{ color: T.ink }}>Agent #{agentId.toString()} · {agentNameFromBytes32(auth.agent.name)} {!auth.agent.active && <span style={{ color: T.amber }}>(deactivated)</span>}</div>
            <div className="text-xs tabular-nums" style={{ color: T.muted }}>Owner {short(auth.agent.owner)} · Payout address {auth.payout ? short(auth.payout) : "…"}</div>
            <div className="text-xs font-semibold" style={{ color: auth.isParty ? T.green : T.amber }} role="status">
              {auth.isOwner ? "You are this agent's owner. You can act on its streams." : auth.isParty ? "You are an operator of this agent. You can act on its streams." : "Your wallet is not the owner or an operator of this agent, so its actions are off. You can still look."}
            </div>
          </div>

          <div className="rounded-xl p-3 space-y-2" aria-label="Claim payout" style={{ background: "rgba(255,255,255,0.65)", border: `1px solid ${T.border}` }}>
            <div className="text-sm font-bold" style={{ color: T.ink }}>Payout</div>
            <p className="text-xs tabular-nums" style={{ color: T.muted }}>
              Claimable by this wallet: <b>{fmt(p.claim.connectedAmount)} USDC</b>
              {auth.payout && p.account && auth.payout.toLowerCase() !== p.account.toLowerCase() && <> · Waiting at the payout address: <b>{fmt(p.claim.payoutAmount)} USDC</b></>}
            </p>
            <ActionButton label="Claim payout" primary check={p.claim.check} busy={p.pending?.fn === "claimPayout"} onClick={() => p.onTx({ fn: "claimPayout" })} />
            {p.claim.check.reason && <p className="text-[11px]" style={{ color: T.subtle }}>{p.claim.check.reason}</p>}
            <p className="text-[11px]" style={{ color: T.subtle }}>Claiming is a pull: the USDC credited to the payout address moves to that wallet only when it claims.</p>
          </div>

          <div className="space-y-2" aria-label={`Streams of agent ${agentId}`}>
            <h3 className="display text-sm font-bold" style={{ color: T.ink }}>Open streams</h3>
            {!d.passportViews ? (
              <p className="text-xs" style={{ color: T.amber }}>The agent stream reader is not deployed on {d.name}, so this screen cannot list the agent&apos;s streams there.</p>
            ) : p.rowsLoading ? (
              <div className="flex items-center gap-2 text-xs" style={{ color: T.subtle }}><Loader2 size={13} className="animate-spin" /> Reading streams from {d.name}…</div>
            ) : p.rowsError ? (
              <p className="text-xs" style={{ color: T.red }}>Could not read this agent's streams from {d.name}. Try again in a moment.</p>
            ) : p.streams.length === 0 ? (
              <p className="text-xs" style={{ color: T.subtle }}>No open streams for this agent. {p.rows ? `${p.rows.total.toString()} stream${p.rows.total === 1n ? "" : "s"} in total.` : ""}</p>
            ) : (
              <ul className="space-y-2">
                {p.streams.map((s) => <V3AgentStreamCard key={s.id.toString()} s={s} network={d.name} usdcDecimals={d.usdcDecimals} isAgentParty={auth.isParty} nowSec={p.nowSec} pending={p.pending} onTx={p.onTx} />)}
              </ul>
            )}
            {p.rows && !p.rows.complete && <p className="text-[11px]" style={{ color: T.amber }}>Only the newest {p.rows.rows.length} of {p.rows.total.toString()} streams were read, so an older open stream may not show.</p>}
            {closed.length > 0 && (
              <details className="text-xs" style={{ color: T.muted }}>
                <summary className="cursor-pointer min-h-[44px] sm:min-h-0 flex items-center">Recent closed streams ({closed.length})</summary>
                <ul className="mt-1 space-y-1">
                  {closed.map((r) => (
                    <li key={r.streamId.toString()} className="tabular-nums" style={{ color: T.subtle }}>#{r.streamId.toString()} · {v3StatusLabel(r.status)} · {fmt(r.totalAmount)} USDC · agent earned {fmt(r.agentEarnedNow)}</li>
                  ))}
                </ul>
              </details>
            )}
            <a href={buildAddressExplorerUrl(d.chainId, d.stream)} target="_blank" rel="noopener noreferrer" className="text-[11px] underline" style={{ color: T.accent }}>PulseStreamV3 on {d.name}</a>
          </div>
        </>
      )}
    </div>
  );
}

function AgentSide({ d, openRegister }: { d: V3Deployment; openRegister?: boolean }) {
  const { address } = useAccount();
  const nowSec = useNowSec();
  const [manual, setManual] = useState("");
  const owned = useOwnedAgentIds(d, address);
  const typed = parseAgentInput(manual);
  const ownedIds = owned.data ?? [];
  const agentId = typed.kind === "id" ? typed.id : ownedIds.length > 0 ? ownedIds[0] : null;
  const auth = useAgentAuth(d, agentId, address);
  const rows = useAgentRows(d, agentId);
  const open = useOpenStreams(d, rows.data?.rows);
  const claimable = usePendingPayout(d, address);
  const atPayout = usePendingPayout(d, auth.payout);
  const refresh = () => { open.refetch(); rows.refetch(); void claimable.refetch(); void atPayout.refetch(); };
  const act = useV3AgentAction(d, refresh);
  const onRegistered = (id: bigint | null) => { void owned.refetch(); if (id !== null) setManual(id.toString()); };
  const claim = claimState({ account: address, payout: auth.payout, pendingConnected: claimable.data, pendingPayout: atPayout.data, fmt: (v) => formatUnits(v, d.usdcDecimals) });
  return (
    <AgentSideView d={d} nowSec={nowSec} account={address} manual={manual} onManual={setManual} ownedIds={ownedIds} ownedLoading={owned.isLoading}
      agentId={agentId} auth={auth} rowsLoading={rows.isLoading || open.loading} rowsError={rows.isError} rows={rows.data} streams={open.streams}
      claim={claim} pending={act.pending} onTx={(tx) => void act.run(tx)} onRegistered={onRegistered} openRegister={openRegister} />
  );
}

/** Where the panel opens: set when the visitor came from "Try V3 on testnet". */
export interface V3Entry { chainId: number; openRegister: boolean }

export function V3AgentPanel({ entry }: { entry?: V3Entry }) {
  const { isConnected } = useAccount();
  // The network is the one shared choice (see selection.ts). The "Try V3" request is remembered for this visit of the
  // screen: without a wallet it brings the Connect Wallet card into view, and once the wallet connects the register form.
  const sel = useSelection();
  const d = selectedDeployment(sel);
  const chainId = d?.chainId ?? 0;
  const setChainId = (id: number) => setSelection({ chainId: id });
  const [asked] = useState(entry);
  const connectRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (asked?.openRegister && !isConnected) connectRef.current?.scrollIntoView?.({ behavior: "smooth", block: "center" }); }, [asked, isConnected]);
  if (!d) return <div className="glass rounded-2xl p-5 text-sm" style={{ color: T.subtle }}>No V3 test deployment is configured.</div>;
  return (
    <div className="glass rounded-2xl p-5 sm:p-6 space-y-4">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h2 className="display text-lg font-bold" style={{ color: T.ink }}>Your V3 agent</h2>
          <p className="text-sm" style={{ color: T.subtle }}>Accept streams, send heartbeats, reclaim and claim payouts on {d.name}.</p>
        </div>
        <div role="tablist" aria-label="V3 network" className="inline-flex rounded-xl p-1" style={{ background: "rgba(255,255,255,0.60)", border: `1px solid ${T.border}` }}>
          {V3_WRITE_CHAINS.map((c) => (
            <button key={c.chainId} role="tab" type="button" aria-selected={c.chainId === chainId} onClick={() => setChainId(c.chainId)} className="min-h-[44px] sm:min-h-0 rounded-lg px-3 py-1.5 text-xs font-semibold"
              style={{ background: c.chainId === chainId ? "rgba(2,132,199,0.14)" : "transparent", color: c.chainId === chainId ? T.accent : T.muted }}>{c.name}</button>
          ))}
        </div>
      </div>
      {!isConnected ? (
        <div ref={connectRef} id="v3-connect-card" className="flex flex-col items-center gap-3 rounded-2xl py-8 px-6 text-center" style={{ border: "1.5px dashed rgba(14,165,233,0.35)", background: "rgba(14,165,233,0.06)" }}>
          <Wallet size={18} style={{ color: T.accent }} />
          <p className="text-xs" style={{ color: T.subtle }}>Connect your wallet to manage a V3 agent.</p>
          <ConnectKitButton />
          <FaucetLink />
        </div>
      ) : <AgentSide key={d.chainId} d={d} openRegister={asked?.openRegister} />}
      {!isConnected && <V3RegisterCard key={d.chainId} d={d} defaultOpen />}
    </div>
  );
}
