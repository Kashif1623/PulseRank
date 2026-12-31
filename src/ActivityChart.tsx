import { useState, useEffect, useRef, useMemo } from "react";
import type { FeedEvent } from "./ActivityFeed";

const T = {
  ink:    "#0f172a",
  subtle: "#64748b",
  border: "rgba(186,230,253,0.80)",
  grid:   "rgba(186,230,253,0.45)",
};

interface Candle {
  label:    string;
  open:     number;
  high:     number;
  low:      number;
  close:    number;
  volume:   number;
  positive: boolean;
}

const PERIODS   = 30;
const PERIOD_MS = 24 * 60 * 60 * 1000; // 1-day candles (covers 30 days of history)

/**
 * Build candles purely from real feed events.
 * Returns null (empty state) when there are no events at all.
 */
/**
 * Candle size that makes the newest-to-oldest events visible. One day per candle (30 days) when there is
 * recent activity; if the protocol has been quiet, candles grow (up to 14 days each) so older real
 * activity still shows instead of an empty chart.
 */
function pickPeriodMs(events: FeedEvent[]): number {
  if (events.length === 0) return PERIOD_MS;
  const oldest = Math.min(...events.map(e => e.ts));
  const days   = Math.ceil((Date.now() - oldest) / PERIOD_MS);
  const per    = Math.min(14, Math.max(1, Math.ceil(days / PERIODS)));
  return per * PERIOD_MS;
}

function buildCandlesFromEvents(events: FeedEvent[], periodMs: number = 24 * 60 * 60 * 1000): Candle[] | null {
  if (events.length === 0) return null;

  const now    = Date.now();
  const oldest = now - PERIODS * periodMs;

  // Bucket events into 2-hour windows
  const buckets: { positive: number; negative: number }[] =
    Array.from({ length: PERIODS }, () => ({ positive: 0, negative: 0 }));

  events.forEach(ev => {
    if (ev.ts < oldest) return;
    const age    = now - ev.ts;
    const bucket = Math.min(PERIODS - 1, Math.floor(age / periodMs));
    const idx    = PERIODS - 1 - bucket; // newest → rightmost
    if (ev.positive) buckets[idx].positive++;
    else             buckets[idx].negative++;
  });

  // Only build candles for buckets that actually have data
  const hasAnyData = buckets.some(b => b.positive + b.negative > 0);
  if (!hasAnyData) return null;

  const candles: Candle[] = [];
  let price = 400; // baseline — represents initial agent score

  for (let i = 0; i < PERIODS; i++) {
    const b     = buckets[i];
    const total = b.positive + b.negative;

    if (total === 0) {
      // Empty bucket: flat doji candle at current price
      const d = new Date(now - (PERIODS - 1 - i) * periodMs);
      candles.push({
        label:    `${d.getMonth()+1}/${d.getDate()}`,
        open: price, high: price, low: price, close: price,
        volume: 0, positive: true,
      });
    } else {
      const positive  = b.positive >= b.negative;
      // Minimum body swing of 20 price units so a single event renders as a
      // clearly visible candle body — not a flat line or dot.
      const swing     = Math.max(20, total * 8);
      const open      = price;
      const close     = positive
        ? Math.min(1000, open + swing)
        : Math.max(0,    open - swing);
      // Wicks: at least 10 price units above the body top and below the body
      // bottom so they are always visible as distinct lines.
      const bodyTop   = Math.max(open, close);
      const bodyBot   = Math.min(open, close);
      const high      = Math.min(1000, bodyTop + Math.max(10, b.positive * 4));
      const low       = Math.max(0,    bodyBot - Math.max(10, b.negative * 4));
      price = close;

      const d = new Date(now - (PERIODS - 1 - i) * periodMs);
      candles.push({
        label:    `${d.getMonth()+1}/${d.getDate()}`,
        open, high, low, close,
        volume:   total * 15,
        positive,
      });
    }
  }
  return candles;
}

interface Props {
  events?:      FeedEvent[];
  streamCount?: number;
}

export function ActivityChart({ events = [] }: Props) {
  const svgRef = useRef<SVGSVGElement>(null);
  const [dims, setDims] = useState({ w: 340, h: 160 });

  useEffect(() => {
    if (!svgRef.current) return;
    const ro = new ResizeObserver(entries => {
      const entry = entries[0];
      if (entry) setDims({
        w: entry.contentRect.width,
        h: Math.max(140, entry.contentRect.width * 0.38),
      });
    });
    ro.observe(svgRef.current.parentElement!);
    return () => ro.disconnect();
  }, []);

  const periodMs = useMemo(() => pickPeriodMs(events), [events]);
  const candles = useMemo(() => buildCandlesFromEvents(events, periodMs), [events, periodMs]);

  // ── Empty state ─────────────────────────────────────────────────────────────
  if (!candles) {
    return (
      <div style={{ width: "100%" }}>
        <div
          className="flex flex-col items-center justify-center rounded-xl"
          style={{
            height: dims.h,
            border: `1px dashed ${T.border}`,
            background: "rgba(186,230,253,0.06)",
          }}
        >
          {/* Flat baseline rule */}
          <svg width="60%" height="24" style={{ display: "block", margin: "0 auto 8px" }}>
            <line x1="0" x2="100%" y1="12" y2="12"
                  stroke={T.border} strokeWidth="1.5" strokeDasharray="4 3" />
            <circle cx="50%" cy="12" r="3" fill={T.border} />
          </svg>
          <p className="text-xs font-medium" style={{ color: T.subtle }}>
            No activity recorded yet
          </p>
          <p className="text-xs mt-0.5" style={{ color: T.border }}>
            Chart updates when heartbeats, tasks or reclaims appear on-chain
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mt-1 px-1">
          <div className="flex items-center gap-1">
            <div className="w-2.5 h-2.5 rounded-sm" style={{ background: "#22c55e" }} />
            <span className="text-xs" style={{ color: T.subtle }}>Heartbeat / completed</span>
          </div>
          <div className="flex items-center gap-1">
            <div className="w-2.5 h-2.5 rounded-sm" style={{ background: "#ef4444" }} />
            <span className="text-xs" style={{ color: T.subtle }}>Reclaim / penalty</span>
          </div>
        </div>
      </div>
    );
  }

  // ── Chart ────────────────────────────────────────────────────────────────────
  const PAD       = { top: 14, right: 12, bottom: 28, left: 40 };
  const chartW    = dims.w - PAD.left - PAD.right;
  const chartH    = dims.h - PAD.top  - PAD.bottom;
  const allPrices = candles.flatMap(c => [c.high, c.low]);
  // Pad Y axis by at least 30 units on each side so even a single candle
  // with a 20-unit body never touches the chart edges.
  const rawMin    = Math.min(...allPrices);
  const rawMax    = Math.max(...allPrices);
  const pad       = Math.max(30, (rawMax - rawMin) * 0.18);
  const priceMin  = Math.max(0,    rawMin - pad);
  const priceMax  = Math.min(1000, rawMax + pad);
  const priceRange = priceMax - priceMin || 1;
  const volMax    = Math.max(...candles.map(c => c.volume), 1);
  const n         = candles.length;
  const slotW     = chartW / n;
  const candleW   = Math.max(4, slotW * 0.55);

  function py(p: number) { return PAD.top + chartH - ((p - priceMin) / priceRange) * chartH; }
  function px(i: number) { return PAD.left + (i + 0.5) * slotW; }

  return (
    <div style={{ width: "100%", position: "relative" }}>
      <svg ref={svgRef} width="100%" height={dims.h} viewBox={`0 0 ${dims.w} ${dims.h}`}
           style={{ display: "block", overflow: "visible" }}>

        {/* Grid lines */}
        {Array.from({ length: 4 }, (_, gi) => {
          const gp = priceMin + (priceRange / 3) * gi;
          const gy = py(gp);
          return (
            <g key={gi}>
              <line x1={PAD.left} x2={PAD.left + chartW} y1={gy} y2={gy}
                    stroke={T.grid} strokeWidth={0.8} strokeDasharray="3 3" />
              <text x={PAD.left - 5} y={gy + 3.5} textAnchor="end"
                    fontSize={9} fill={T.subtle}>{Math.round(gp)}</text>
            </g>
          );
        })}

        {/* Volume bars */}
        {candles.map((c, i) => {
          const volH = (c.volume / volMax) * (chartH * 0.22);
          return (
            <rect key={`vol-${i}`}
                  x={px(i) - candleW / 2} y={PAD.top + chartH - volH}
                  width={candleW} height={Math.max(volH, 0)}
                  fill={c.positive ? "rgba(34,197,94,0.18)" : "rgba(239,68,68,0.18)"}
                  rx={1.5} />
          );
        })}

        {/* Candles */}
        {candles.map((c, i) => {
          const cx       = px(i);
          const bodyTop  = py(Math.max(c.open, c.close));
          const bodyBot  = py(Math.min(c.open, c.close));
          const bodyH    = Math.max(2, bodyBot - bodyTop);
          const col      = c.positive ? "#22c55e" : "#ef4444";
          const wickCol  = c.positive ? "#16a34a" : "#dc2626";
          return (
            <g key={`c-${i}`}>
              <line x1={cx} x2={cx} y1={py(c.high)} y2={bodyTop}
                    stroke={wickCol} strokeWidth={1.2} />
              <rect x={cx - candleW / 2} y={bodyTop} width={candleW} height={bodyH}
                    fill={col} rx={1.5} opacity={0.92} />
              <line x1={cx} x2={cx} y1={bodyBot} y2={py(c.low)}
                    stroke={wickCol} strokeWidth={1.2} />
            </g>
          );
        })}

        {/* X-axis labels */}
        {candles.map((c, i) => i % 3 === 0 && (
          <text key={`xl-${i}`} x={px(i)} y={dims.h - 4} textAnchor="middle"
                fontSize={8} fill={T.subtle}>{c.label}</text>
        ))}

        {/* Y-axis label */}
        <text x={PAD.left - 28} y={PAD.top + chartH / 2} textAnchor="middle"
              transform={`rotate(-90, ${PAD.left - 28}, ${PAD.top + chartH / 2})`}
              fontSize={8} fill={T.subtle}>Score (V2.3)</text>
      </svg>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mt-1 px-1">
        <div className="flex items-center gap-1">
          <div className="w-2.5 h-2.5 rounded-sm" style={{ background: "#22c55e" }} />
          <span className="text-xs" style={{ color: T.subtle }}>Heartbeat / completed</span>
          {periodMs > PERIOD_MS && (
          <span className="ml-auto text-xs" style={{ color: T.subtle }}>
            1 candle = {Math.round(periodMs / PERIOD_MS)} days
          </span>
        )}
      </div>
        <div className="flex items-center gap-1">
          <div className="w-2.5 h-2.5 rounded-sm" style={{ background: "#ef4444" }} />
          <span className="text-xs" style={{ color: T.subtle }}>Reclaim / penalty</span>
        </div>
      </div>
    </div>
  );
}
