/**
 * Version switch shared by the Funder and Agent screens. V2.3 (live, Arc Mainnet) is the default and is rendered
 * exactly as before; V3 is a separate test-network flow. The badge always says which one you are on, so a V3 test
 * stream is never mistaken for real money on Arc Mainnet.
 */
import type { ReactNode } from "react";
import { FlaskConical, ShieldCheck } from "lucide-react";
import { T } from "./passport/style";
import { setSelection, useSelection } from "./v3/selection";

export type FunderVersion = "v2" | "v3";

export const VERSION_TEXT: Record<FunderVersion, { title: string; sub: string }> = {
  v2: { title: "You are on V2.3", sub: "Live on Arc Mainnet. Real USDC." },
  v3: { title: "You are on V3", sub: "Test networks only. Test USDC, no real money." },
};

/** The always-visible "which version am I on" line. */
export function VersionBadge({ version }: { version: FunderVersion }) {
  const live = version === "v2";
  const tone = live ? { bg: "rgba(22,163,74,0.10)", fg: "#15803d", bd: "rgba(22,163,74,0.30)" } : { bg: "rgba(245,158,11,0.12)", fg: "#b45309", bd: "rgba(245,158,11,0.35)" };
  return (
    <div role="status" aria-label="Contract version in use" data-version={version}
         className="flex items-center gap-2 rounded-xl px-3 py-2" style={{ background: tone.bg, border: `1px solid ${tone.bd}` }}>
      {live ? <ShieldCheck size={14} style={{ color: tone.fg }} /> : <FlaskConical size={14} style={{ color: tone.fg }} />}
      <div className="min-w-0">
        <div className="text-xs font-bold" style={{ color: tone.fg }}>{VERSION_TEXT[version].title}</div>
        <div className="text-[11px]" style={{ color: T.muted }}>{VERSION_TEXT[version].sub}</div>
      </div>
    </div>
  );
}

/**
 * `v2` is the existing V2.3 panel, untouched; `v3` is only mounted when its tab is open.
 * The version is one shared choice (see v3/selection): it is the same on every tab and is remembered for the session.
 */
export function VersionSwitch({ v2, v3 }: { v2: ReactNode; v3: ReactNode }) {
  const { version } = useSelection();
  const setVersion = (v: FunderVersion) => setSelection({ version: v });
  const options: { id: FunderVersion; label: string }[] = [
    { id: "v2", label: "V2.3 · Arc Mainnet" },
    { id: "v3", label: "V3 · Test networks" },
  ];
  return (
    <div className="space-y-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div role="tablist" aria-label="Contract version" className="inline-flex rounded-xl p-1 self-start" style={{ background: "rgba(255,255,255,0.60)", border: `1px solid ${T.border}` }}>
          {options.map((o) => (
            <button key={o.id} role="tab" type="button" aria-selected={version === o.id} onClick={() => setVersion(o.id)}
              className="min-h-[44px] sm:min-h-0 rounded-lg px-3 py-1.5 text-xs font-semibold transition-all"
              style={{ background: version === o.id ? "rgba(2,132,199,0.14)" : "transparent", color: version === o.id ? T.accent : T.muted }}>
              {o.label}
            </button>
          ))}
        </div>
        <VersionBadge version={version} />
      </div>
      {version === "v2" ? v2 : v3}
    </div>
  );
}
