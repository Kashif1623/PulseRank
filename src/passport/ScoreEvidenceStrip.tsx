// The Score Evidence strip: four facts shown right under the reputation score, so a score is never read without its sample size.
// Plain text on a pale panel, no truncation and no hidden overflow, so it wraps cleanly on a phone and prints in full.
import { T } from "./style";
import { evidenceView, type DisputeTone, type SampleTone } from "./evidenceDisplay";
import type { ScoreEvidence } from "./scoreEvidence";

const SAMPLE_STYLE: Record<SampleTone, { bg: string; fg: string }> = {
  none: { bg: "rgba(100,116,139,0.14)", fg: "#475569" },
  early: { bg: "rgba(245,158,11,0.16)", fg: "#b45309" },
  established: { bg: "rgba(16,185,129,0.14)", fg: "#047857" },
};
const DISPUTE_COLOR: Record<DisputeTone, string> = { clear: "#047857", note: "#b45309", unknown: "#475569" };

function Item({ caption, children, wide }: { caption: string; children: React.ReactNode; wide?: boolean }) {
  return (
    <div className={wide ? "col-span-2" : undefined}>
      <dt className="text-[11px]" style={{ color: T.subtle }}>{caption}</dt>
      <dd className="mt-0.5 text-xs font-medium break-words" style={{ color: T.ink }}>{children}</dd>
    </div>
  );
}

export function ScoreEvidenceStrip({ evidence }: { evidence: ScoreEvidence }) {
  const v = evidenceView(evidence);
  const sty = SAMPLE_STYLE[v.sampleTone];
  return (
    <section aria-label="Score evidence" className="print-avoid-break mt-3 rounded-xl p-3" style={{ background: "rgba(2,132,199,0.05)", border: "1px solid rgba(2,132,199,0.12)" }}>
      <h3 className="text-[11px] font-semibold uppercase tracking-wide" style={{ color: T.muted }}>Score evidence</h3>
      <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-2.5">
        <Item caption="Sample size">
          <span className="inline-block rounded-full px-2 py-0.5 text-[11px] font-semibold" style={{ background: sty.bg, color: sty.fg }}>{v.sample}</span>
        </Item>
        <Item caption="Recency">{v.recency}</Item>
        <Item caption="Disputes and outcomes" wide>
          <span style={{ color: DISPUTE_COLOR[v.disputesTone] }}>{v.disputes}</span>
        </Item>
        <Item caption="Response time" wide>{v.responseTime}</Item>
      </dl>
      {v.sampleNote && <p className="mt-2 text-[11px]" style={{ color: T.muted }}>{v.sampleNote}</p>}
      {v.partialNote && <p className="mt-1 text-[11px]" style={{ color: T.muted }}>{v.partialNote}</p>}
      <p className="mt-1 text-[11px]" style={{ color: T.subtle }}>Read from the chain. Response time appears only after you press "Run live check" below.</p>
    </section>
  );
}
