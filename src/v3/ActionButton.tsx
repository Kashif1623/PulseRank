// One action button for a V3 stream. When it is off it says why: in the tooltip for a mouse and as visible text
// (see ReasonList) for a phone, where there is no hover.
import { Loader2 } from "lucide-react";
import { T } from "../passport/style";
import type { ActionCheck } from "./write";

export function ActionButton({ label, busy, check, onClick, primary }: { label: string; busy: boolean; check: ActionCheck; onClick: () => void; primary?: boolean }) {
  return (
    <button type="button" onClick={onClick} disabled={!check.allowed || busy} title={check.reason ?? undefined}
      aria-label={check.reason ? `${label} (unavailable: ${check.reason})` : label}
      className="min-h-[44px] sm:min-h-0 rounded-lg px-3 py-1.5 text-xs font-semibold transition-all disabled:opacity-45 disabled:cursor-not-allowed inline-flex items-center gap-1.5"
      style={primary && check.allowed
        ? { background: T.accent, color: "#fff" }
        : { background: "rgba(255,255,255,0.7)", border: `1px solid ${T.border}`, color: T.muted }}>
      {busy && <Loader2 size={12} className="animate-spin" />}{label}
    </button>
  );
}

/** "Why is it off" lines for every disabled button, so the reason is readable without hovering. */
export function ReasonList({ items }: { items: { label: string; check: ActionCheck }[] }) {
  const off = items.filter((i) => !i.check.allowed && i.check.reason);
  if (off.length === 0) return null;
  return (
    <ul className="space-y-0.5" aria-label="Why some actions are unavailable">
      {off.map((i) => (
        <li key={i.label} className="text-[11px]" style={{ color: T.subtle }}><span className="font-semibold" style={{ color: T.muted }}>{i.label}:</span> {i.check.reason}</li>
      ))}
    </ul>
  );
}
