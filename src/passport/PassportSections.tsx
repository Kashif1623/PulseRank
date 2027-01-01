import { useState } from "react";
import { ExternalLink, ShieldCheck, ShieldAlert, Loader2 } from "lucide-react";
import { hexToString, type Hex } from "viem";
import { addressLink, txLink } from "./proofLinks";
import {
  describeScore, explainBaseline, formatUsdcAmount, roundingDust, type Bucket, type ClassifiedRow, type VerifiedWork,
} from "./compute";
import type { PassportData } from "./read";
import type { PassportChain } from "./config";
import type { PreRegistrationHistory } from "./history";
import { useRowProof } from "./useReceiptData";
import { agoText, describeLiveness } from "../v3/status";
import { StatusBadge } from "./PassportPro";
import { BUCKET_LABELS, type ReceiptContext } from "./receipts";
import { ReceiptSlip } from "./ReceiptSlip";
import { ScoreEvidenceStrip } from "./ScoreEvidenceStrip";
import type { ScoreEvidence } from "./scoreEvidence";
import type { SybilSignals } from "./sybilSignals";
import type { FunderState } from "./useFunderSignals";

export { T, box } from "./style";
import { T, box } from "./style";
import { MATCH_RULE, Valid8StreamLine, type StreamMatches } from "./Valid8Card";
import { ScoreVersionTag } from "../ScoreVersionTag";
import { StreamVersionTag } from "../StreamVersionTag";

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const day = (sec: number) => new Date(sec * 1000).toISOString().slice(0, 10);
const usdc = (v: bigint) => `${formatUsdcAmount(v)} USDC`;

export function agentName(nameHex: string): string {
  try { return hexToString(nameHex as Hex).replace(/\0+$/, "") || `#${nameHex.slice(0, 10)}`; } catch { return nameHex.slice(0, 10); }
}

function Proof({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-[11px] underline" style={{ color: T.accent }}>
      {children} <ExternalLink size={10} />
    </a>
  );
}

function Card({ title, children, hint }: { title: string; children: React.ReactNode; hint?: string }) {
  return (
    <section className="rounded-2xl p-4 space-y-3" style={box}>
      <div>
        <h2 className="text-sm font-semibold" style={{ color: T.ink }}>{title}</h2>
        {hint && <p className="mt-0.5 text-[11px]" style={{ color: T.subtle }}>{hint}</p>}
      </div>
      {children}
    </section>
  );
}

// ── Header ─────────────────────────────────────────────────────────────────

export function HeaderCard({ chain, data, nowSec }: { chain: PassportChain; data: PassportData; nowSec: number }) {
  const s = data.snapshot;
  const live = data.liveness ? describeLiveness(data.liveness.liveness) : null;
  const tone = live?.tone === "good" ? T.green : live?.tone === "bad" ? T.red : live?.tone === "warn" ? T.amber : T.subtle;
  return (
    <Card title={agentName(s.name)} hint={`Agent #${s.agentId.toString()} on ${chain.name}${chain.isTestnet ? " (test network)" : ""}`}>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="rounded-full px-2 py-0.5 font-medium" style={{ background: "rgba(2,132,199,0.10)", color: "#0369a1" }}>{chain.name}</span>
        <StatusBadge active={s.active} />
        {live && <span className="rounded-full px-2 py-0.5 font-medium" style={{ background: "rgba(15,23,42,0.06)", color: tone }}>{live.label}</span>}
      </div>
      <dl className="grid grid-cols-[auto,1fr] gap-x-3 gap-y-1 text-xs" style={{ color: T.muted }}>
        <dt style={{ color: T.subtle }}>Owner wallet</dt>
        <dd><Proof href={addressLink(chain.chainId, s.owner)}>{short(s.owner)}</Proof></dd>
        <dt style={{ color: T.subtle }}>Registered</dt>
        <dd>{day(Number(s.registeredAt))} <span style={{ color: T.subtle }}>(registry record)</span></dd>
        {data.liveness && (
          <>
            <dt style={{ color: T.subtle }}>Last heartbeat</dt>
            <dd>{data.liveness.lastHeartbeatAt > 0 ? agoText(data.liveness.lastHeartbeatAt, nowSec) : "none on a running stream"} <Proof href={addressLink(chain.chainId, chain.core)}>stream contract</Proof></dd>
            <dt style={{ color: T.subtle }}>Running streams</dt>
            <dd>{data.liveness.running}{data.liveness.awaitingSettlement > 0 ? ` · ${data.liveness.awaitingSettlement} ended, waiting to be settled` : ""}</dd>
          </>
        )}
      </dl>
      {live && <p className="text-[11px]" style={{ color: T.subtle }}>{live.hint}</p>}
    </Card>
  );
}

// ── Verified work ──────────────────────────────────────────────────────────

function Metric({ label, value, proof }: { label: string; value: React.ReactNode; proof?: React.ReactNode }) {
  return (
    <div className="rounded-xl p-3" style={{ background: "rgba(255,255,255,0.7)", border: `1px solid ${T.border}` }}>
      <p className="text-[11px]" style={{ color: T.subtle }}>{label}</p>
      <p className="mt-0.5 text-base font-semibold" style={{ color: T.ink }}>{value}</p>
      {proof && <div className="mt-1">{proof}</div>}
    </div>
  );
}

export function VerifiedWorkCard({ chain, data, work, evidence, signals, funders }: { chain: PassportChain; data: PassportData; work: VerifiedWork; evidence?: ScoreEvidence; signals?: SybilSignals; funders?: FunderState }) {
  const score = describeScore(data.snapshot);
  const coreProof = <Proof href={addressLink(chain.chainId, chain.core)}>stream contract</Proof>;
  return (
    <Card title="PulseRank Verified Work" hint="Read from the chain every time this page opens. Nothing here can be edited by the agent.">
      {work.isNewAgent ? (
        <>
          <div className="flex items-start gap-2 rounded-xl p-3 text-sm" style={{ background: "rgba(2,132,199,0.07)", color: T.muted }}>
            <ShieldAlert size={16} className="mt-0.5 shrink-0" style={{ color: T.accent }} />
            <div>
              <p className="font-medium" style={{ color: T.ink }}>New Agent - No verified work yet</p>
              <p className="text-xs">This agent is registered but has no streams on {chain.name}.</p>
            </div>
          </div>
          {evidence && <ScoreEvidenceStrip evidence={evidence} signals={signals} funders={funders} />}
        </>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-2">
            <Metric label="Completed jobs" value={work.verifiedStreams} proof={coreProof} />
            <Metric label="USDC settled" value={usdc(work.verifiedUsdc)} proof={coreProof} />
            <Metric label="Unique funder wallets" value={work.uniqueClients} proof={coreProof} />
            <Metric
              label="Reputation score"
              value={score.kind === "uninitialized" ? "None yet" : <span className="inline-flex items-center gap-1.5">{score.score.toString()} <ScoreVersionTag version="V3" /></span>}
              proof={data.snapshot.scoreModule !== "0x0000000000000000000000000000000000000000"
                ? <Proof href={addressLink(chain.chainId, data.snapshot.scoreModule)}>score contract</Proof> : undefined}
            />
          </div>
          {score.kind === "baseline" && <p className="text-[11px]" style={{ color: T.subtle }}>{explainBaseline(score.score, work)}</p>}
          {score.kind === "earned" && <p className="text-[11px]" style={{ color: T.subtle }}>Tier {score.tier}. The score module is governed by the protocol owner, so treat it as a protocol metric.</p>}
          {evidence && <ScoreEvidenceStrip evidence={evidence} signals={signals} funders={funders} />}
          {work.noVerifiedWork && (
            <p className="rounded-xl p-3 text-xs" style={{ background: "rgba(2,132,199,0.07)", color: T.muted }}>
              No verified work yet. Streams exist (see below) but none has finished its full duration with an independent funder.
            </p>
          )}
          {work.categories.length > 0 && (
            <div>
              <p className="mb-1 text-[11px]" style={{ color: T.subtle }}>Work categories (labelled by the paying client)</p>
              <div className="flex flex-wrap gap-1.5">
                {work.categories.map((c) => (
                  <span key={String(c.category)} className="rounded-full px-2 py-0.5 text-[11px] font-medium" style={{ background: "rgba(2,132,199,0.10)", color: "#0369a1" }}>
                    {c.name} · {c.streams}
                  </span>
                ))}
              </div>
            </div>
          )}
          {work.clients.length > 0 && (
            <div>
              <p className="mb-1 text-[11px]" style={{ color: T.subtle }}>
                Funder wallets{work.concentrated ? ` · one wallet provides ${Math.round(work.topClientShare * 100)}% of the verified USDC` : ""}
              </p>
              <ul className="space-y-1 text-xs" style={{ color: T.muted }}>
                {work.clients.slice(0, 5).map((c) => (
                  <li key={c.funder} className="flex items-center justify-between gap-2">
                    <Proof href={addressLink(chain.chainId, c.funder)}>{short(c.funder)}</Proof>
                    <span>{c.streams} stream{c.streams === 1 ? "" : "s"} · {usdc(c.usdc)} · {Math.round(c.share * 100)}%</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {work.verifiedWithOpenMilestones > 0 && (
            <p className="text-[11px]" style={{ color: T.amber }}>{work.verifiedWithOpenMilestones} counted stream(s) still have undecided milestone money, so the total can change.</p>
          )}
        </>
      )}
      <details className="text-[11px]" style={{ color: T.subtle }}>
        <summary className="cursor-pointer">What counts, and what this does not prove</summary>
        <ul className="mt-1 list-disc space-y-0.5 pl-4">
          <li>Counted: funded by a wallet that is not the agent's owner, operator or payout address; ran its whole duration; at least {formatUsdcAmount(work.minVerifiedAmount)} USDC; the agent was credited.</li>
          <li>This is accounting recorded by the contracts. It does not prove the work was delivered off-chain.</li>
          <li>A second wallet the agent controls looks like an independent client. Unique wallets are not proof of unique people.</li>
          <li>Categories are set by the funder of each stream and may be missing.</li>
        </ul>
      </details>
    </Card>
  );
}

// ── Not counted ────────────────────────────────────────────────────────────

const BUCKET_LABEL = BUCKET_LABELS;

export function ExcludedCard({ work }: { work: VerifiedWork }) {
  const order: Bucket[] = ["selfFunded", "settledEarly", "belowThreshold", "reclaimed", "running", "proposed", "cancelled"];
  const shown = order.filter((b) => work.buckets[b].streams > 0);
  if (shown.length === 0) return null;
  return (
    <Card title="Not counted as verified work" hint="Shown openly so nothing is hidden. Self-funded streams are never mixed into the totals above.">
      <ul className="space-y-1 text-xs" style={{ color: T.muted }}>
        {shown.map((b) => (
          <li key={b} className="flex items-start justify-between gap-2">
            <span>{BUCKET_LABEL[b]}</span>
            <span className="shrink-0 font-medium" style={{ color: b === "selfFunded" ? T.amber : T.ink }}>
              {work.buckets[b].streams}{b === "settledEarly" || b === "selfFunded" || b === "reclaimed" ? ` · ${usdc(work.buckets[b].usdc)}` : ""}
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

// ── Streams ────────────────────────────────────────────────────────────────

function ProofLinks({ chain, row }: { chain: PassportChain; row: ClassifiedRow["row"] }) {
  const q = useRowProof(chain, row, true);
  if (q.isLoading) return <p className="flex items-center gap-1 text-[11px]" style={{ color: T.subtle }}><Loader2 size={11} className="animate-spin" /> Looking up transactions…</p>;
  if (q.isError) return <p className="text-[11px]" style={{ color: T.red }}>Could not look up the transactions right now. The contract address is above.</p>;
  const p = q.data ?? {};
  const links: [string, string | undefined][] = [["Funded", p.proposedTx], [p.settledEvent === "StreamReclaimed" ? "Reclaimed" : "Settled", p.settledTx], ["Client label", p.taggedTx]];
  const found = links.filter(([, h]) => h);
  if (found.length === 0) return <p className="text-[11px]" style={{ color: T.subtle }}>No transaction found in the recorded blocks.</p>;
  return <div className="flex flex-wrap gap-3">{found.map(([l, h]) => <Proof key={l} href={txLink(chain.chainId, h as string)}>{l} tx</Proof>)}</div>;
}

function StreamRow({ chain, c, ctx, readAtBlock, valid8 }: { chain: PassportChain; c: ClassifiedRow; ctx: ReceiptContext; readAtBlock: bigint; valid8?: StreamMatches }) {
  const [open, setOpen] = useState(false);
  const [slip, setSlip] = useState(false);
  const r = c.row;
  const countedTag = r.tagged ? (r.selfFunded ? "self-funded label" : "client label") : null;
  return (
    <li className="rounded-xl p-2.5 text-xs" style={{ background: "rgba(255,255,255,0.7)", border: `1px solid ${T.border}`, color: T.muted }}>
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 font-medium" style={{ color: T.ink }}>Stream #{r.streamId.toString()} <StreamVersionTag version="V3" network={chain.name} /></span>
        <span className="flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium"
          style={{ background: c.bucket === "verified" ? "rgba(22,163,74,0.12)" : "rgba(15,23,42,0.06)", color: c.bucket === "verified" ? T.green : T.subtle }}>
          {c.bucket === "verified" && <ShieldCheck size={10} />}{BUCKET_LABEL[c.bucket]}
        </span>
      </div>
      <p className="mt-1">
        Funder <Proof href={addressLink(chain.chainId, r.funder)}>{short(r.funder)}</Proof> · size {usdc(r.totalAmount)}
        {(r.status === 3 || r.status === 4) && <> · credited {usdc(r.agentEarnedNow)}</>}
        {roundingDust(r) > 0n && <> · {usdc(roundingDust(r))} rounding dust returned</>}
        {r.status === 3 && <> · {r.fullDuration ? "full duration" : `${r.activeElapsedAtSettle.toString()}s of ${r.durationSecs.toString()}s`}</>}
        {countedTag && <> · <span style={{ color: T.amber }}>{countedTag}</span></>}
      </p>
      {valid8 && <Valid8StreamLine receipt={valid8.byStream.get(r.streamId.toString())} loading={valid8.loading} />}
      {c.milestonesOpen && <p className="text-[11px]" style={{ color: T.amber }}>Milestone money still undecided: {usdc(r.unresolvedNow)}</p>}
      <div className="mt-1 flex gap-3">
        <button onClick={() => setOpen((o) => !o)} className="text-[11px] underline" style={{ color: T.accent }}>{open ? "Hide proof" : "Show proof"}</button>
        {(r.status === 3 || r.status === 4) && <button onClick={() => setSlip(true)} className="text-[11px] underline" style={{ color: T.accent }}>Receipt (print or PDF)</button>}
      </div>
      {open && <div className="mt-1"><ProofLinks chain={chain} row={r} /></div>}
      {slip && <ReceiptSlip chain={chain} ctx={ctx} c={c} readAtBlock={readAtBlock} onClose={() => setSlip(false)} />}
    </li>
  );
}

export function StreamsCard({ chain, work, complete, ctx, readAtBlock, valid8 }: { chain: PassportChain; work: VerifiedWork; complete: boolean; ctx: ReceiptContext; readAtBlock: bigint; valid8?: StreamMatches }) {
  const [limit, setLimit] = useState(10);
  if (work.rows.length === 0) return null;
  return (
    <Card title="Streams" hint="Every stream behind the numbers above, newest first.">
      {!complete && <p className="text-[11px]" style={{ color: T.amber }}>This agent has more streams than one page can read. The newest are shown and totals cover only these.</p>}
      {valid8 && <p className="text-[11px]" style={{ color: T.subtle }} data-valid8-match-rule>{MATCH_RULE}</p>}
      <ul className="space-y-2">{work.rows.slice(0, limit).map((c) => <StreamRow key={c.row.streamId.toString()} chain={chain} c={c} ctx={ctx} readAtBlock={readAtBlock} valid8={valid8} />)}</ul>
      {limit < work.rows.length && (
        <button onClick={() => setLimit((l) => l + 20)} className="text-xs underline" style={{ color: T.accent }}>Show more ({work.rows.length - limit} left)</button>
      )}
    </Card>
  );
}

// ── Pre-registration ───────────────────────────────────────────────────────

export function PreRegCard({ loading, history }: { loading: boolean; history: PreRegistrationHistory | undefined }) {
  return (
    <Card title="Pre-PulseRank Onchain Activity" hint="What the owner wallet did before it registered. This is explorer-indexed data and not an endorsement: open each link to check it.">
      {loading && <p className="flex items-center gap-1 text-xs" style={{ color: T.subtle }}><Loader2 size={12} className="animate-spin" /> Asking the explorer…</p>}
      {!loading && history?.status === "unsupported" && <p className="text-xs" style={{ color: T.subtle }}>{history.reason}</p>}
      {!loading && history?.status === "unavailable" && <p className="text-xs" style={{ color: T.amber }}>History unavailable right now ({history.reason}). Nothing is assumed; try again later.</p>}
      {!loading && history?.status === "ok" && (
        history.empty ? (
          <p className="text-xs" style={{ color: T.muted }}>No transactions from or to this wallet were found before registration. <Proof href={history.addressUrl}>Check the wallet</Proof></p>
        ) : (
          <div className="space-y-2 text-xs" style={{ color: T.muted }}>
            <p>
              First activity {history.firstTxAt ? day(history.firstTxAt) : "unknown"}
              {history.distinctContractsInSample > 0 && <> · {history.distinctContractsInSample} contract{history.distinctContractsInSample === 1 ? "" : "s"} used in the oldest {history.sample.length} transaction{history.sample.length === 1 ? "" : "s"}</>}
            </p>
            <ul className="space-y-1">
              {history.sample.map((t) => (
                <li key={t.hash} className="flex items-center justify-between gap-2">
                  <span>{day(t.timestamp)} · {t.isCreation ? "created a contract" : (t.method ?? (t.toIsContract ? "contract call" : "transfer"))}</span>
                  <Proof href={t.url}>tx</Proof>
                </li>
              ))}
            </ul>
            {!history.sampleIsComplete && <p style={{ color: T.subtle }}>Showing the oldest transactions only. <Proof href={history.addressUrl}>See the full list on the explorer</Proof></p>}
          </div>
        )
      )}
    </Card>
  );
}

// ── How to verify ──────────────────────────────────────────────────────────

export function VerifyCard({ chain, data }: { chain: PassportChain; data: PassportData }) {
  const rpc = "<" + chain.name + " RPC>";
  return (
    <Card title="Verify it yourself" hint={`Read at block ${data.blockNumber.toString()} on ${chain.name}.`}>
      <ul className="space-y-1 text-xs" style={{ color: T.muted }}>
        <li>Stream contract: <Proof href={addressLink(chain.chainId, chain.core)}>{short(chain.core)}</Proof></li>
        <li>Registry: <Proof href={addressLink(chain.chainId, chain.registry)}>{short(chain.registry)}</Proof></li>
        <li>Passport reader: <Proof href={addressLink(chain.chainId, chain.passportViews)}>{short(chain.passportViews)}</Proof></li>
        <li>Work labels: <Proof href={addressLink(chain.chainId, chain.workTags)}>{short(chain.workTags)}</Proof></li>
      </ul>
      <code className="block overflow-x-auto rounded-lg p-2 text-[10px]" style={{ background: "rgba(15,23,42,0.06)", color: T.ink }}>
        cast call {chain.passportViews} "agentSnapshot(uint256)" {data.snapshot.agentId.toString()} --rpc-url {rpc}
      </code>
      {chain.isTestnet && <p className="text-[11px]" style={{ color: T.amber }}>This is a test network. Amounts are test tokens with no real value.</p>}
    </Card>
  );
}
