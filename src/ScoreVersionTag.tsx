// A small tag that says which contracts a score came from. V2.3 (Arc Mainnet) and V3 (test networks) score
// agents on separate contracts with separate histories, so a number is never shown without its version.

export type ScoreVersion = "V2.3" | "V3";

export const SCORE_SCALE_NOTE =
  "V2.3 scores are from Arc Mainnet and V3 scores are from testnet. They come from separate contracts and histories, so compare agents within the same version.";

export const SCORE_VERSION_INFO: Record<ScoreVersion, { label: string; title: string; bg: string; fg: string; border: string }> = {
  "V2.3": {
    label: "V2.3",
    title: "Score from the V2.3 contracts on Arc Mainnet",
    bg: "rgba(22,163,74,0.10)", fg: "#15803d", border: "rgba(22,163,74,0.30)",
  },
  V3: {
    label: "V3",
    title: "Score from the V3 contracts on a test network (test USDC only)",
    bg: "rgba(124,58,237,0.10)", fg: "#6d28d9", border: "rgba(124,58,237,0.30)",
  },
};

export function ScoreVersionTag({ version, className = "" }: { version: ScoreVersion; className?: string }) {
  const v = SCORE_VERSION_INFO[version];
  return (
    <span
      title={v.title}
      aria-label={v.title}
      data-score-version={version}
      className={`inline-block shrink-0 rounded px-1 text-[9px] font-bold leading-4 tracking-wide ${className}`}
      style={{ background: v.bg, color: v.fg, border: `1px solid ${v.border}` }}
    >
      {v.label}
    </span>
  );
}

/** One short line, shown near every list that can show scores from both versions. */
export function ScoreScaleNote() {
  return (
    <p role="note" className="rounded-lg px-3 py-2 text-[11px] leading-snug"
       style={{ background: "rgba(2,132,199,0.06)", color: "#475569", border: "1px solid rgba(186,230,253,0.8)" }}>
      {SCORE_SCALE_NOTE}
    </p>
  );
}
