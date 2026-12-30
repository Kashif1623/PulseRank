// Funder side: what is waiting for the connected wallet in the V3 stream contract (refunds of cancelled or reclaimed
// streams, unearned amounts after a settle) and the button to pull it. Claiming is a pull: nothing moves until you tap.
import { formatUnits } from "viem";
import { useAccount } from "wagmi";
import { T } from "../passport/style";
import { ActionButton } from "./ActionButton";
import { claimState } from "./agent";
import type { V3Deployment } from "./deployments";
import { usePendingPayout, useV3AgentAction } from "./useV3AgentSide";

export function V3ClaimCard({ d }: { d: V3Deployment }) {
  const { address } = useAccount();
  const pending = usePendingPayout(d, address);
  const act = useV3AgentAction(d, () => { void pending.refetch(); });
  if (!address) return null;
  const fmt = (v: bigint) => formatUnits(v, d.usdcDecimals);
  const claim = claimState({ account: address, payout: address, pendingConnected: pending.data, pendingPayout: pending.data, fmt });
  return (
    <div className="glass rounded-2xl p-5 space-y-2" aria-label={`Refunds on ${d.name}`}>
      <h3 className="display text-sm font-bold" style={{ color: T.ink }}>Refunds waiting on {d.name}</h3>
      <p className="text-xs tabular-nums" style={{ color: T.muted }}>Claimable by this wallet: <b>{pending.data === undefined ? "…" : `${fmt(pending.data)} USDC`}</b></p>
      <ActionButton label="Claim refund" primary check={claim.check} busy={act.pending?.fn === "claimPayout"} onClick={() => void act.run({ fn: "claimPayout" })} />
      {claim.check.reason && <p className="text-[11px]" style={{ color: T.subtle }}>{claim.check.reason}</p>}
      <p className="text-[11px]" style={{ color: T.subtle }}>When a proposal is cancelled, or a stream ends and part of the budget is unearned, the money is credited here and stays in the contract until you claim it.</p>
    </div>
  );
}
