// "Valid8 Clearance Receipts": a block of its own on the V3 passport, like the Aevum block. Read-only. It is separate from the
// PulseRank score and never changes it. A receipt that is missing or fails its check shows "No Valid8 receipt", never an error.
import { useQuery } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import { T, box } from "./style";
import type { PassportChain } from "./config";
import { VALID8_TTL_MS } from "../valid8/api";
import { MATCH_RULE, matchStreams, type MatchStream } from "../valid8/match";
import { MAX_FUNDER_WALLETS, formatLifetime, formatUtc, loadValid8ForFunders, loadValid8Receipts, networkLabel, type Decision, type SignedReceipt, type Valid8Block } from "../valid8/load";

export const NO_RECEIPT_TEXT = "No Valid8 receipt";
export const LOOKUP_NOTE = "Found through Valid8's free public lookup by this agent's owner and payout wallets (newest 10).";
export const PAYMENT_WINDOW_CLOSED = "payment window closed (by design)";

/** The version-aware note: what kind of data this is. Each receipt names the network it was issued for. */
export function valid8NetworkNote(chain: { name: string; isTestnet: boolean }): string {
  return chain.isTestnet
    ? `Testnet data: this is a V3 passport on ${chain.name}, a test network. Each receipt shows the network it was issued for.`
    : `This is a V3 passport on ${chain.name}. Each receipt shows the network it was issued for.`;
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

function ReceiptRow({ r, chain }: { r: SignedReceipt; chain: { chainId: number } }) {
  const issued = formatUtc(r.issuedAt);
  const life = formatLifetime(r.lifetimeSecs);
  const net = networkLabel(r.network);
  const elsewhere = r.network !== null && r.network !== `eip155:${chain.chainId}`;
  const until = formatUtc(r.expiresAt);
  return (
    <li className="rounded-xl p-3" style={{ background: "rgba(255,255,255,0.7)", border: `1px solid ${T.border}` }} data-valid8-receipt>
      <p className="text-sm font-semibold" style={{ color: T.ink }}>{issued ? `Verified, issued ${issued}` : "Verified"}</p>
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
        {r.decision && <Pill tone={DECISION[r.decision].tone}>{DECISION[r.decision].label}</Pill>}
        <Pill tone="good">Signature valid</Pill>
      </div>
      <dl className="mt-2 space-y-0.5 text-xs" style={{ color: T.muted }}>
        {net && <div data-valid8-network={r.network}>Network: {net}{elsewhere ? <span style={{ color: T.subtle }}> (not this passport's network)</span> : null}</div>}
        {r.ofac && <div>Sanctions screening: {r.ofac.replace(/_/g, " ")}</div>}
      </dl>
      {r.note && <p className="mt-1.5 text-xs" style={{ color: T.muted }}>{r.note}</p>}
      <p className="mt-1.5 text-[11px]" style={{ color: T.subtle }} data-valid8-window>
        {life ? `Valid for ${life}` : "Lifetime not stated"} · {r.expired ? PAYMENT_WINDOW_CLOSED : until ? `payment window open until ${until}` : "payment window open"}
      </p>
      <p className="mt-1 break-all text-[11px]" style={{ color: T.subtle }}>
        Receipt {short(r.id)}{r.receiptHash ? ` · hash ${short(r.receiptHash)}` : ""}
      </p>
      <a href={r.verifyUrl} target="_blank" rel="noopener noreferrer" className="mt-1 inline-flex items-center gap-1 text-[11px] underline" style={{ color: T.accent }}>
        Open on Valid8 <ExternalLink size={11} />
      </a>
    </li>
  );
}

export function Valid8View({ block, loading, chain }: { block: Valid8Block | undefined; loading: boolean; chain: { name: string; isTestnet: boolean; chainId: number } }) {
  return (
    <div className="rounded-2xl p-4" style={box} data-valid8-block>
      <h2 className="text-sm font-semibold" style={{ color: T.ink }}>Valid8 Clearance Receipts</h2>
      <p className="mt-0.5 text-[11px]" style={{ color: T.subtle }}>
        Read-only, from Valid8. Signatures are checked in your browser against Valid8's published key. It is separate from the PulseRank score and never changes it.
      </p>
      {loading ? (
        <p className="mt-2 text-xs" style={{ color: T.muted }}>Checking Valid8…</p>
      ) : block && block.signed.length > 0 ? (
        <ul className="mt-3 space-y-2">{block.signed.map((r) => <ReceiptRow key={r.id} r={r} chain={chain} />)}</ul>
      ) : (
        <p className="mt-2 text-xs" style={{ color: T.muted }}>{NO_RECEIPT_TEXT}</p>
      )}
      <p className="mt-3 text-[11px]" style={{ color: T.subtle }}>{valid8NetworkNote(chain)}</p>
      <p className="mt-1 text-[11px]" style={{ color: T.subtle }}>{LOOKUP_NOTE}</p>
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

// ── A receipt beside the stream it cleared ──────────────────────────────────────────────────────────────────────────

export const NO_STREAM_RECEIPT_TEXT = "No Valid8 receipt for this stream";
export { MATCH_RULE };

/** The line under a stream: the matched receipt, or a small muted "No Valid8 receipt for this stream". */
export function Valid8StreamLine({ receipt, loading }: { receipt: SignedReceipt | undefined; loading: boolean }) {
  if (receipt) {
    const issued = formatUtc(receipt.issuedAt);
    const net = networkLabel(receipt.network);
    return (
      <div className="mt-1.5 rounded-lg px-2 py-1.5" style={{ background: "rgba(16,185,129,0.07)", border: "1px solid rgba(16,185,129,0.25)" }} data-valid8-stream={receipt.id}>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] font-semibold" style={{ color: T.ink }}>Valid8 receipt</span>
          {receipt.decision && <Pill tone={DECISION[receipt.decision].tone}>{DECISION[receipt.decision].label}</Pill>}
          <Pill tone="good">Signature valid</Pill>
        </div>
        <p className="mt-1 text-[11px]" style={{ color: T.muted }}>
          {issued ? `Issued ${issued}` : "Issue time unreadable"}{net ? ` · ${net}` : ""} ·{" "}
          <a href={receipt.verifyUrl} target="_blank" rel="noopener noreferrer" className="underline" style={{ color: T.accent }}>open on Valid8</a>
        </p>
      </div>
    );
  }
  return <p className="mt-1 text-[11px]" style={{ color: T.subtle }} data-valid8-stream-none>{loading ? "Checking Valid8…" : NO_STREAM_RECEIPT_TEXT}</p>;
}

export interface StreamMatches { loading: boolean; byStream: ReadonlyMap<string, SignedReceipt> }

/** Receipts of the streams' funder wallets, matched to each stream by the rule above. Read-only; a failure means no match. */
export function useValid8StreamMatches(chain: PassportChain | undefined, agentWallets: readonly string[], streams: readonly MatchStream[]): StreamMatches {
  const funders = [...new Set(streams.map((s) => s.funder.toLowerCase()))].slice(0, MAX_FUNDER_WALLETS);
  const q = useQuery<SignedReceipt[]>({
    queryKey: ["valid8-funders", chain?.chainId, ...funders],
    queryFn: () => loadValid8ForFunders(funders).catch(() => []),
    staleTime: VALID8_TTL_MS,
    retry: false,
    enabled: !!chain && funders.length > 0,
  });
  const byStream = q.data && chain ? matchStreams(streams, q.data, agentWallets, chain.chainId) : new Map<string, SignedReceipt>();
  return { loading: funders.length > 0 && q.isLoading, byStream };
}
