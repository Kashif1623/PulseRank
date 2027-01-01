// Which contracts a stream (or a feed event) belongs to: a small V2.3 (green) or V3 (violet) tag, the same style as the score
// tags, and for V3 the test network it lives on. Used on every stream card and every feed row.
import { SCORE_VERSION_INFO, ScoreVersionTag, type ScoreVersion } from "./ScoreVersionTag";

export function StreamVersionTag({ version, network, className = "" }: { version: ScoreVersion; network?: string; className?: string }) {
  const info = SCORE_VERSION_INFO[version];
  const net = version === "V3" ? network : undefined;
  return (
    <span className={`inline-flex items-center gap-1 shrink-0 ${className}`} data-stream-version={version} data-stream-network={net}>
      <ScoreVersionTag version={version} />
      {net && (
        <span title={`${info.title}: ${net}`} className="rounded px-1 text-[9px] font-semibold leading-4 whitespace-nowrap"
              style={{ background: "rgba(245,158,11,0.12)", color: "#b45309", border: "1px solid rgba(245,158,11,0.30)" }}>
          {net}
        </span>
      )}
    </span>
  );
}
