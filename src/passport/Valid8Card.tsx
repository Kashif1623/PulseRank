// "Valid8 Clearance Receipts": a block of its own on the V3 passport, like the Aevum block. Read-only. It is separate from the
// PulseRank score and never changes it. A receipt that is missing or fails its check shows "No Valid8 receipt", never an error.
import { useQuery } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import { T, box } from "./style";
import type { PassportChain } from "./config";
import { VALID8_TTL_MS } from "../valid8/api";
import { formatUtc, lifetimeSecs, loadValid8Receipts, type Decision, type SignedReceipt, type Valid8Block } from "../valid8/load";

export const NO_RECEIPT_TEXT = "No Valid8 receipt";
export const WALLET_LOOKUP_NOTE = "Wallet lookup is coming from Valid8. Until then, only receipts PulseRank has listed for this agent are checked.";

/** The version-aware note: what kind of data this is. */
export function valid8NetworkNote(chain: { name: string; isTestnet: boolean }): string {
  return chain.isTestnet
    ? `Testnet data: this is a V3 passport on ${chain.name}, a test network. Valid8 documents Base mainnet for clearance receipts and has not confirmed testnet support yet.`
    : `This is a V3 passport on ${chain.name}. Valid8 documents Base mainnet for clearance receipts.`;
}

const short = (s: string) => (s.length > 18 ? `${s.slice(0, 10)}…${s.slice(-4)}` : s);

function Pill({ tone, children }: { tone: "good" | "bad" | "warn" | "neutral"; children: React.ReactNode }) {
  const c = tone === "good" ? ["rgba(16,185,129,0.12)", "#047857"] : tone === "bad" ? ["rgba(239,68,68,0.12)", "#b91c1c"]
    : tone === "warn" ? ["rgba(245,158,11,0.14)", "#b45309"] : ["rgba(100,116,139,0.12)", T.muted];
  return <span className="inline-block rounded-full px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap" style={{ background: c[0], color: c[1] }}>{children}</span>;
}

const DECISION: Record<Decision, { label: string; tone: "good" | "bad" | "warn" }> = {
  allow: { label: "Cleared: allow", tone: "good" }, deny: { label: "Blocked: deny", tone: "bad" }, review: { label: "Needs review", tone: "warn" },
};

function ReceiptRow({ r }: { r: SignedReceipt }) {
  const issued = formatUtc(r.issuedAt);
  const life = lifetimeSecs(r.issuedAt, r.expiresAt);
  return (
    <li className="rounded-xl p-3" style={{ background: "rgba(255,255,255,0.7)", border: `1px solid ${T.border}` }}>
      <div className="flex flex-wrap items-center gap-1.5">
        {r.decision && <Pill tone={DECISION[r.decision].tone}>{DECISION[r.decision].label}</Pill>}
        <Pill tone="good">Signature valid</Pill>
        <Pill tone="neutral">{r.expired ? "Expired" : "Not expired"}</Pill>
      </div>
      <dl className="mt-2 space-y-0.5 text-xs" style={{ color: T.muted }}>
        {issued && <div>Issued {issued}{life !== null ? `, valid for ${life} seconds` : ""}</div>}
        {r.ofac && <div>Sanctions screening: {r.ofac.replace(/_/g, " ")}</div>}
        {r.network && <div>Check made for a payment on {r.network}</div>}
      </dl>
      {r.note && <p className="mt-1.5 text-xs" style={{ color: T.muted }}>{r.note}</p>}
      {r.expired && <p className="mt-1.5 text-[11px]" style={{ color: T.subtle }}>Receipts are valid for about 30 seconds, so a stored one always shows as expired. The signature is still checked in your browser.</p>}
      <p className="mt-1.5 break-all text-[11px]" style={{ color: T.subtle }}>
        Receipt {short(r.id)}{r.receiptHash ? ` · hash ${short(r.receiptHash)}` : ""}
      </p>
      <a href={r.verifyUrl} target="_blank" rel="noopener noreferrer" className="mt-1 inline-flex items-center gap-1 text-[11px] underline" style={{ color: T.accent }}>
        Open on Valid8 <ExternalLink size={11} />
      </a>
    </li>
  );
}

export function Valid8View({ block, loading, chain }: { block: Valid8Block | undefined; loading: boolean; chain: { name: string; isTestnet: boolean } }) {
  return (
    <div className="rounded-2xl p-4" style={box} data-valid8-block>
      <h2 className="text-sm font-semibold" style={{ color: T.ink }}>Valid8 Clearance Receipts</h2>
      <p className="mt-0.5 text-[11px]" style={{ color: T.subtle }}>
        Read-only, from Valid8. Signatures are checked in your browser against Valid8's published key. It is separate from the PulseRank score and never changes it.
      </p>
      {loading ? (
        <p className="mt-2 text-xs" style={{ color: T.muted }}>Checking Valid8…</p>
      ) : block && block.signed.length > 0 ? (
        <ul className="mt-3 space-y-2">{block.signed.map((r) => <ReceiptRow key={r.id} r={r} />)}</ul>
      ) : (
        <p className="mt-2 text-xs" style={{ color: T.muted }}>{NO_RECEIPT_TEXT}</p>
      )}
      <p className="mt-3 text-[11px]" style={{ color: T.subtle }}>{valid8NetworkNote(chain)}</p>
      <p className="mt-1 text-[11px]" style={{ color: T.subtle }}>{WALLET_LOOKUP_NOTE}</p>
    </div>
  );
}

/** Read-only and cached for 5 minutes. A failure resolves to an empty block, which reads "No Valid8 receipt". */
export function useValid8Receipts(chain: PassportChain, agentId: bigint, wallets: readonly string[]) {
  return useQuery<Valid8Block>({
    queryKey: ["valid8", chain.chainId, agentId.toString(), ...wallets.map((w) => w.toLowerCase())],
    queryFn: () => loadValid8Receipts({ chainId: chain.chainId, agentId, wallets }).catch(() => ({ items: [], signed: [], checked: 0 })),
    staleTime: VALID8_TTL_MS,
    retry: false,
  });
}

export function Valid8Card({ chain, agentId, owner, payout }: { chain: PassportChain; agentId: bigint; owner: string; payout: string }) {
  const q = useValid8Receipts(chain, agentId, [owner, payout]);
  return <Valid8View block={q.data} loading={q.isLoading} chain={chain} />;
}
