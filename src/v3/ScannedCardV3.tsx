// A scanned or pasted V3 Agent Card: checks the signature against that network's registry, shows what it would
// register, and lets any connected wallet submit it (registerAgentWithSig). Nothing is registered without a tap.
import { setSelection } from "./selection";
import { setV3Prefill } from "./prefill";
import { useEffect, useState } from "react";
import { ExternalLink, Loader2, ShieldAlert, ShieldCheck } from "lucide-react";
import { zeroAddress } from "viem";
import { useAccount, useReadContract } from "wagmi";
import { VersionBadge } from "../VersionSwitch";
import { buildTxExplorerUrl } from "../onchain-facts";
import { T } from "../passport/style";
import { registryV3Abi } from "./abi";
import { card3Expired, verifyCard3, type SignedAgentCard3 } from "./card3";
import { v3Deployment } from "./deployments";
import { nameToBytes32 } from "./registration";
import { useV3Register } from "./useV3Register";

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

export function ScannedCardV3({ signed }: { signed: SignedAgentCard3 }) {
  const c = signed.card;
  const d = v3Deployment(c.chainId);
  return (
    <div className="rounded-2xl p-5 space-y-3" style={{ background: "rgba(255,255,255,0.70)", border: `1px solid ${T.border}` }}>
      <VersionBadge version="v3" />
      {d ? <Checked signed={signed} chainId={c.chainId} /> : (
        <p className="text-sm font-semibold" role="alert" style={{ color: T.red }}>This V3 card is for chain {c.chainId}, which this app does not support. Supported test networks: Base Sepolia and Arc Testnet.</p>
      )}
    </div>
  );
}

function Checked({ signed, chainId }: { signed: SignedAgentCard3; chainId: number }) {
  const d = v3Deployment(chainId)!;
  const c = signed.card;
  const { address } = useAccount();
  const [verified, setVerified] = useState<boolean | null>(null);
  const [openedAt] = useState(() => Math.floor(Date.now() / 1000));
  const expired = card3Expired(c, openedAt);
  const reg = useV3Register(d);

  useEffect(() => {
    let cancelled = false;
    void verifyCard3(signed, d).then((ok) => { if (!cancelled) setVerified(ok); });
    return () => { cancelled = true; };
  }, [signed, d]);

  const existing = useReadContract({ address: d.registry, abi: registryV3Abi, functionName: "agentIdByName", args: [nameToBytes32(c.name)], chainId: d.chainId });
  const existingId = existing.data !== undefined && existing.data > 0n ? existing.data : null;
  const holder = useReadContract({ address: d.registry, abi: registryV3Abi, functionName: "getAgent", args: [existingId ?? 0n], chainId: d.chainId, query: { enabled: existingId !== null } });
  const ownedByCardOwner = existingId !== null && holder.data?.owner.toLowerCase() === c.owner.toLowerCase();
  const takenByOther = existingId !== null && holder.data !== undefined && !ownedByCardOwner;
  const valid = verified === true && !expired;
  const registeredId = reg.result?.agentId ?? (ownedByCardOwner ? existingId : null);

  return (
    <>
      <div className="flex items-center gap-2">
        {valid ? <ShieldCheck size={16} style={{ color: T.green }} /> : <ShieldAlert size={16} style={{ color: T.red }} />}
        <h3 className="text-sm font-bold" style={{ color: T.ink }}>Scanned V3 Agent Card</h3>
        <span className="ml-auto text-xs font-semibold" style={{ color: valid ? T.green : T.red }}>{verified === null ? "Checking signature…" : expired ? "Expired" : verified ? "Signature valid" : "Signature does NOT match"}</span>
      </div>
      <dl className="text-xs grid grid-cols-[110px_1fr] gap-y-1.5" style={{ color: T.muted }}>
        <dt style={{ color: T.subtle }}>Network</dt><dd className="font-semibold" style={{ color: T.ink }}>{d.name}</dd>
        <dt style={{ color: T.subtle }}>Name</dt><dd className="font-semibold" style={{ color: T.ink }}>{c.name}</dd>
        <dt style={{ color: T.subtle }}>Owner wallet</dt><dd className="font-mono break-all">{c.owner}</dd>
        <dt style={{ color: T.subtle }}>Payout address</dt><dd className="font-mono break-all">{c.payout}</dd>
        <dt style={{ color: T.subtle }}>Operator</dt><dd className="font-mono break-all">{c.operator.toLowerCase() === zeroAddress ? "None" : c.operator}</dd>
        <dt style={{ color: T.subtle }}>Profile</dt><dd className="break-all">{c.profileURI || "None"}</dd>
        <dt style={{ color: T.subtle }}>Min daily rate</dt><dd>{(Number(c.minDailyRate) / 10 ** d.usdcDecimals).toFixed(2)} USDC</dd>
        <dt style={{ color: T.subtle }}>Valid until</dt><dd>{new Date(Number(c.expiry) * 1000).toLocaleString()}</dd>
      </dl>
      <p className="text-xs" style={{ color: T.subtle }}>Check these details before you act. A QR code can be copied by anyone; only the signature proves the owner approved this exact card.</p>
      {!valid && verified !== null && <p className="text-xs font-semibold" style={{ color: T.red }}>This card cannot be used: {expired ? "it has expired." : "the signature does not match the owner."}</p>}
      {valid && takenByOther && <p className="text-xs font-semibold" style={{ color: T.red }}>This name is already registered on {d.name} by a different wallet, so this card is not trustworthy.</p>}
      {valid && existingId === null && !reg.result && (
        <div className="space-y-2">
          <button type="button" onClick={() => void reg.registerWithSig(c, signed.signature)} disabled={reg.busy || !address} className="w-full min-h-[44px] rounded-xl py-2.5 text-sm font-bold text-white flex items-center justify-center gap-2" style={{ background: reg.busy || !address ? "#94a3b8" : "linear-gradient(135deg,#0ea5e9,#2563eb)" }}>
            {reg.busy && <Loader2 size={14} className="animate-spin" />}{reg.busy ? "Registering…" : "Register this agent"}
          </button>
          <p className="text-[11px]" style={{ color: T.subtle }}>{address ? `Anyone can submit a signed card. You pay the gas; the agent belongs to ${short(c.owner)}.` : "Connect a wallet to submit this card."}</p>
        </div>
      )}
      {reg.error && <p className="text-xs" role="alert" style={{ color: T.red }}>{reg.error}</p>}
      {valid && registeredId !== null && (
        <div className="space-y-1" role="status">
          <p className="text-xs font-semibold" style={{ color: T.green }}>Registered on {d.name} as agent #{registeredId.toString()}.</p>
          <div className="flex flex-wrap gap-3">
            <a href={`/agent/${d.chainId}/${registeredId}`} className="text-xs underline" style={{ color: T.accent }}>Open the passport</a>
            {reg.result && <a href={buildTxExplorerUrl(d.chainId, reg.result.hash)} target="_blank" rel="noopener noreferrer" className="text-xs underline inline-flex items-center gap-1" style={{ color: T.accent }}>View transaction <ExternalLink size={11} /></a>}
          </div>
          <button type="button" data-stream-to-agent onClick={() => { if (setV3Prefill({ chainId: d.chainId, agentId: registeredId.toString() })) { setSelection({ version: "v3", chainId: d.chainId }); window.dispatchEvent(new CustomEvent("pulserank:navigate", { detail: "funder" })); } }}
            className="min-h-[44px] rounded-xl px-3 text-xs font-semibold" style={{ color: T.accent, background: "rgba(14,165,233,0.08)", border: `1px solid ${T.border}` }}>Stream to this agent</button>
          <p className="text-[11px]" style={{ color: T.subtle }}>Opens Funder, V3 · Test networks, {d.name}, with agent ID {registeredId.toString()} filled in.</p>
        </div>
      )}
    </>
  );
}
