import { useState, useCallback, useEffect, useRef, useMemo, forwardRef, useImperativeHandle } from "react";
import { usePublicClient, useReadContract, useReadContracts } from "wagmi";
import { Activity, Zap, CheckCircle, AlertTriangle } from "lucide-react";
import {
  STREAM_ADDR, compareFeedEvents,
  loadCachedEvents, saveCachedEvents, mergeEvents, runFeedScan, subscribeScan,
  type ScanProgress,
} from "./feedScan";
import { subscribeLive } from "./liveFeed";
import { emptyFeedText, feedStatusText, formatFeedTime } from "./feedFormat";
import { parseStream } from "./streamVersions";
import { StreamVersionTag } from "./StreamVersionTag";
import { V3_WRITE_CHAINS, v3Deployment } from "./v3/deployments";
import { FEED_FILTERS, mergeFeeds, type FeedFilter } from "./v3/feedEvents";
import { selectedDeployment, setSelection, useSelection } from "./v3/selection";
import { useV3Feed } from "./v3/useV3Feed";

const ARC_MAINNET_ID = 5042;

const NEXT_STREAM_ABI = [
  { name: "nextStreamId", type: "function", stateMutability: "view",
    inputs: [], outputs: [{ type: "uint256" }] },
] as const;

const STATE_STREAM_ABI = [
  { name: "getStream", type: "function", stateMutability: "view",
    inputs: [{ name: "streamId", type: "uint256" }],
    outputs: [{ type: "tuple", components: [
      { name: "funder", type: "address" }, { name: "agent", type: "address" },
      { name: "totalAmount", type: "uint256" }, { name: "durationSecs", type: "uint256" },
      { name: "ratePerSecX18", type: "uint256" }, { name: "startTime", type: "uint256" },
      { name: "lastHeartbeat", type: "uint256" }, { name: "earnedAmount", type: "uint256" },
      { name: "pausedAt", type: "uint256" }, { name: "pausedDuration", type: "uint256" },
      { name: "missedHeartbeats", type: "uint256" }, { name: "lastMissCheckpoint", type: "uint256" },
      { name: "taskId", type: "uint256" }, { name: "mode", type: "uint8" }, { name: "status", type: "uint8" },
    ] }] },
] as const;

// ── Types ─────────────────────────────────────────────────────────────────────

export type FeedEvent = {
  id:       string;
  kind:     "heartbeat" | "task" | "completed" | "reclaimed";
  label:    string;
  detail:   string;
  ts:       number;
  positive: boolean;
  blockNumber?: bigint;
  /** Position inside the block, used with blockNumber for exact ordering. */
  logIndex?: number;
  /** Which contracts the event belongs to. Missing means V2.3 on Arc Mainnet, where every event used to come from. */
  version?: "V2.3" | "V3";
  /** For V3: the test network, for example "Arc Testnet". */
  network?: string;
};

const T = {
  ink:    "#0f172a",
  muted:  "#334155",
  subtle: "#64748b",
  border: "rgba(186,230,253,0.80)",
  accent: "#0284c7",
};

function KindIcon({ kind, positive }: { kind: FeedEvent["kind"]; positive: boolean }) {
  const col = positive ? "#22c55e" : "#ef4444";
  if (kind === "heartbeat") return <Zap          size={13} style={{ color: col }} />;
  if (kind === "task")      return <Activity      size={13} style={{ color: "#0ea5e9" }} />;
  if (kind === "completed") return <CheckCircle   size={13} style={{ color: col }} />;
  return                           <AlertTriangle size={13} style={{ color: col }} />;
}

/** All / V2.3 Mainnet / V3 Testnet, and for V3 the test network. Presentational, so it is tested on its own. */
export function FeedControls({ filter, onFilter, chainId, onChain }: { filter: FeedFilter; onFilter: (f: FeedFilter) => void; chainId: number; onChain: (id: number) => void }) {
  const chip = (on: boolean) => ({ background: on ? T.accent : "rgba(15,23,42,0.06)", color: on ? "#fff" : T.muted });
  return (
    <div className="mb-2 space-y-1.5" data-feed-controls>
      <div role="group" aria-label="Feed filter" className="flex flex-wrap items-center gap-1.5">
        {FEED_FILTERS.map(f => (
          <button key={f.id} type="button" aria-pressed={filter === f.id} onClick={() => onFilter(f.id)}
                  className="min-h-[36px] sm:min-h-0 rounded-full px-2.5 py-1 text-[11px] font-semibold" style={chip(filter === f.id)}>{f.label}</button>
        ))}
      </div>
      {filter !== "v2" && (
        <div role="group" aria-label="V3 test network" className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px]" style={{ color: T.subtle }}>V3 network:</span>
          {V3_WRITE_CHAINS.map(c => (
            <button key={c.chainId} type="button" aria-pressed={chainId === c.chainId} onClick={() => onChain(c.chainId)}
                    className="min-h-[36px] sm:min-h-0 rounded-full px-2.5 py-1 text-[11px] font-semibold" style={chip(chainId === c.chainId)}>{c.name}</button>
          ))}
        </div>
      )}
    </div>
  );
}

interface Props {
  onEvent?: (ev: FeedEvent) => void;
}

export interface ActivityFeedHandle {
  push: (ev: FeedEvent) => void;
}

// ── Component ─────────────────────────────────────────────────────────────────

export const ActivityFeed = forwardRef<ActivityFeedHandle, Props>(function ActivityFeed({ onEvent }, ref) {
  // Hydrate from localStorage on mount so events survive page refresh
  const [events, setEvents]         = useState<FeedEvent[]>(() => loadCachedEvents());
  const [scan, setScan]             = useState<ScanProgress>({ phase: "recent", coveredFrom: null, latest: null, daysLoaded: null, complete: false });
  const startedRef                  = useRef(false);
  // The scan talks to a rate-limited public RPC. After a while with no end in sight, say so instead of repeating "scanning".
  const [slow, setSlow]             = useState(false);
  const arcClient                   = usePublicClient({ chainId: ARC_MAINNET_ID });
  // The version is the shared choice (v3/selection). The filter starts from it, and follows it whenever it changes; a tap on a
  // filter chip overrides it until the version changes again.
  const sel                         = useSelection();
  const [pick, setPick]             = useState<{ forVersion: string; filter: FeedFilter } | null>(null);
  const filter: FeedFilter          = pick && pick.forVersion === sel.version ? pick.filter : sel.version;
  const wantV2                      = filter !== "v3";
  // V2.3 history is only scanned while the feed shows V2.3 events: a V3-only view makes no Arc Mainnet requests.
  const client                      = wantV2 ? arcClient : undefined;
  const v3chainId                   = selectedDeployment(sel)?.chainId ?? 0;
  const v3                          = useV3Feed(v3chainId, filter !== "v2");

  // On-chain fallback: read nextStreamId to seed synthetic events when logs are empty
  const { data: nextStreamIdRaw } = useReadContract({
    address: STREAM_ADDR, abi: NEXT_STREAM_ABI,
    functionName: "nextStreamId", chainId: ARC_MAINNET_ID,
    query: { retry: 3, staleTime: 30_000, enabled: wantV2 },
  });

  // Stable push: deduplicates by id, caps at 200, newest first, persists to localStorage
  const push = useCallback((ev: FeedEvent) => {
    setEvents(prev => {
      if (prev.some(e => e.id === ev.id)) return prev;
      const next = mergeEvents([ev], prev);
      saveCachedEvents(next);
      return next;
    });
    onEvent?.(ev);
  }, [onEvent]);

  useImperativeHandle(ref, () => ({ push }), [push]);

  // ── Historical fetch ──────────────────────────────────────────────────────
  // 1) Replay cached events to the parent (chart) immediately so a refresh never shows an empty chart.
  // 2) Scan RPC logs newest-first. Every batch is saved and streamed in through subscribeScan, so the
  //    chart fills from "now" backwards and a reload resumes where the scan stopped.
  useEffect(() => {
    const seen = new Set<string>();
    const unsubscribe = subscribeScan((batch, progress) => {
      setScan(progress);
      if (batch.length === 0) return;
      const fresh = batch.filter(ev => !seen.has(ev.id));
      fresh.forEach(ev => seen.add(ev.id));
      if (fresh.length === 0) return;
      setEvents(prev => mergeEvents(fresh, prev));
      fresh.forEach(ev => onEvent?.(ev));
    });
    return unsubscribe;
  }, [onEvent]);

  useEffect(() => {
    if (startedRef.current || !client) return;
    startedRef.current = true;
    loadCachedEvents().forEach(ev => onEvent?.(ev));
    void runFeedScan(client);
  }, [client, onEvent]);

  useEffect(() => {
    if (scan.phase !== "recent") return;
    const t = setTimeout(() => setSlow(true), 20_000);
    return () => { clearTimeout(t); setSlow(false); };
  }, [scan.phase]);

  // Retry while the RPC is busy, and top up the newest blocks when the tab comes back to the foreground.
  useEffect(() => {
    if (!client) return;
    const rerun = () => { if (!document.hidden) void runFeedScan(client); };
    const timer = scan.phase === "retrying" ? setTimeout(rerun, 20_000) : undefined;
    document.addEventListener("visibilitychange", rerun);
    return () => { if (timer) clearTimeout(timer); document.removeEventListener("visibilitychange", rerun); };
  }, [client, scan.phase]);

  // ── Instant paint from contract state ─────────────────────────────────────
  // Each stream's start time and last heartbeat are real on-chain timestamps, so the chart shows recent
  // activity within a second, before the log scan has finished. Not cached: scanned events replace them.
  const streamTotal = nextStreamIdRaw !== undefined ? Math.max(0, Number(nextStreamIdRaw) - 1) : 0;
  const stateIds = useMemo(
    () => Array.from({ length: Math.min(streamTotal, 30) }, (_, i) => streamTotal - i),
    [streamTotal],
  );
  const { data: stateStreams } = useReadContracts({
    contracts: stateIds.map(id => ({
      address: STREAM_ADDR, abi: STATE_STREAM_ABI, functionName: "getStream" as const,
      args: [BigInt(id)] as const, chainId: ARC_MAINNET_ID,
    })),
    query: { enabled: wantV2 && stateIds.length > 0, staleTime: 20_000 },
  });
  const stateEvents = useMemo<FeedEvent[]>(() => {
    if (!stateStreams) return [];
    const out: FeedEvent[] = [];
    stateStreams.forEach((r, i) => {
      const st = r.status === "success" ? parseStream(stateIds[i], r.result) : null;
      if (!st || st.startTime === 0) return;
      out.push({ id: `st-act-${st.id}`, kind: "task", positive: true, label: `Stream #${st.id} Activated`,
        detail: "Agent accepted stream", ts: st.startTime * 1000 });
      if (st.lastHeartbeat > st.startTime) {
        out.push({ id: `st-hb-${st.id}-${st.lastHeartbeat}`, kind: "heartbeat", positive: true,
          label: `Heartbeat OK — Stream #${st.id}`, detail: "Latest heartbeat (contract state)", ts: st.lastHeartbeat * 1000 });
      }
    });
    return out;
  }, [stateStreams, stateIds]);
  const pushedState = useRef(new Set<string>());
  useEffect(() => {
    stateEvents.forEach(ev => {
      if (pushedState.current.has(ev.id)) return;
      pushedState.current.add(ev.id);
      onEvent?.(ev);
    });
  }, [stateEvents, onEvent]);

  // ── Live events ───────────────────────────────────────────────────────────────
  // One shared poller for every feed on the page (see liveFeed.ts), instead of one filter watcher per event type.
  useEffect(() => {
    if (!client) return;
    return subscribeLive(client, evs => evs.forEach(push));
  }, [client, push]);

  // ── Render ────────────────────────────────────────────────────────────────────

  // Chain events are ordered strictly by block number, then log index (newest first). The contract-state
  // events only fill in while no chain event is known yet, so the two kinds are never interleaved by time.
  const v2Events = useMemo(
    () => (events.length > 0 ? [...events].sort(compareFeedEvents) : [...stateEvents].sort(compareFeedEvents)),
    [events, stateEvents],
  );
  const displayEvents: FeedEvent[] = useMemo(
    () => (filter === "v2" ? v2Events : filter === "v3" ? v3.events : mergeFeeds(v2Events, v3.events)),
    [filter, v2Events, v3.events],
  );

  const statusText = wantV2 ? feedStatusText(scan) : null;
  const empty = emptyFeedText(scan, slow);
  const controls = <FeedControls filter={filter} onFilter={f => setPick({ forVersion: sel.version, filter: f })} chainId={v3chainId} onChain={id => setSelection({ chainId: id })} />;
  // One small line when the V3 read failed. The rest of the feed stays as it is.
  const v3Note = filter !== "v2" && v3.unavailable
    ? <p className="text-[11px] text-center mb-2" role="status" data-v3-unavailable style={{ color: "#b45309" }}>V3 events unavailable right now</p>
    : null;

  if (displayEvents.length === 0) {
    const v3Only = filter === "v3";
    return (
      <div className="min-w-0">
        {controls}
        {v3Note}
        <div className="text-sm text-center py-6" style={{ color: T.subtle }}>
          <Activity size={18} className="mx-auto mb-2 opacity-40" style={{ color: T.accent }} />
          {v3Only ? (
            <>
              <p className="font-medium" style={{ color: T.muted }}>{v3.loading ? "Reading V3 events…" : "No V3 events yet"}</p>
              <p className="text-xs mt-0.5">{v3.loading ? `From ${v3Deployment(v3chainId)?.name ?? "the test network"}` : "Streams proposed, accepted or settled on this test network appear here"}</p>
            </>
          ) : (
            <>
              <p className="font-medium" style={{ color: T.muted }}>{empty.title}</p>
              <p className="text-xs mt-0.5">{empty.sub}</p>
            </>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="min-w-0">
      {controls}
      {v3Note}
      {filter !== "v2" && v3.loading && <p className="text-[11px] text-center mb-2" style={{ color: T.subtle }}>Reading V3 events…</p>}
      {statusText && (
        <p className="text-xs text-center mb-2 pb-2 border-b" style={{ color: T.subtle, borderColor: T.border }}>
          {statusText}
        </p>
      )}
      <div className="space-y-1.5 max-h-64 overflow-y-auto pr-1">
        {displayEvents.map(ev => (
          <div key={ev.id}
               className="flex items-start gap-2.5 px-3 py-2 rounded-xl transition-colors"
               style={{ background: "rgba(186,230,253,0.15)", border: `1px solid ${T.border}` }}>
            <div className="mt-0.5 shrink-0">
              <KindIcon kind={ev.kind} positive={ev.positive} />
            </div>
            <div className="flex-1 min-w-0">
              <div className="text-xs font-semibold truncate" style={{ color: T.ink }}>{ev.label}</div>
              <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 min-w-0 text-xs" style={{ color: T.subtle }}>
                <StreamVersionTag version={ev.version ?? "V2.3"} network={ev.network} />
                <span className="min-w-0 break-words">{ev.detail}</span>
              </div>
            </div>
            <div className="text-xs shrink-0 tabular-nums" style={{ color: T.subtle }}>
              {formatFeedTime(ev.ts)}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
});
