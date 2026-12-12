import { useState, useCallback, useEffect, useRef, useMemo, forwardRef, useImperativeHandle } from "react";
import { usePublicClient, useWatchContractEvent, useReadContract, useReadContracts } from "wagmi";
import { Activity, Zap, CheckCircle, AlertTriangle } from "lucide-react";
import {
  STREAM_ADDR, TASK_ADDR, STREAM_EVENTS_ABI, TASK_EVENTS_ABI,
  loadCachedEvents, saveCachedEvents, mergeEvents, runFeedScan, subscribeScan, shortAddr,
  type ScanProgress,
} from "./feedScan";
import { parseStream } from "./streamVersions";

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
  const [scan, setScan]             = useState<ScanProgress>({ phase: "recent", coveredFrom: null, latest: null, daysLoaded: null });
  // Stable base timestamp for seed events — initialised once, never mutated.
  const [baseTs]                    = useState(() => 1_000_000_000_000); // fixed epoch, not Date.now()
  const startedRef                  = useRef(false);
  const client                      = usePublicClient({ chainId: ARC_MAINNET_ID });

  // On-chain fallback: read nextStreamId to seed synthetic events when logs are empty
  const { data: nextStreamIdRaw } = useReadContract({
    address: STREAM_ADDR, abi: NEXT_STREAM_ABI,
    functionName: "nextStreamId", chainId: ARC_MAINNET_ID,
    query: { retry: 3, staleTime: 30_000 },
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
    query: { enabled: stateIds.length > 0, staleTime: 20_000 },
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

  // ── On-chain fallback: derive seed events from nextStreamId during render ───
  // This is intentionally a derived value (not an effect) so it never triggers
  // cascading renders. Seeds are only visible when logs and live watchers found nothing.
  const streamCount = nextStreamIdRaw !== undefined ? Math.max(0, Number(nextStreamIdRaw) - 1) : 0;
  const seedEvents = useMemo<FeedEvent[]>(() => {
    if (scan.phase === "recent" || streamCount === 0 || events.length > 0 || stateEvents.length > 0) return [];
    return Array.from({ length: Math.min(streamCount, 5) }, (_, i) => ({
      id:       `seed-stream-${i + 1}`,
      kind:     "task" as const,
      positive: true,
      label:    `Stream #${i + 1} detected on-chain`,
      detail:   "Synthesised from contract state",
      ts:       baseTs - (i + 1) * 60_000,
    }));
  }, [scan.phase, streamCount, events.length, stateEvents.length, baseTs]);

  // ── Live watchers ─────────────────────────────────────────────────────────────

  useWatchContractEvent({
    address: STREAM_ADDR, abi: STREAM_EVENTS_ABI,
    eventName: "HeartbeatSent", chainId: ARC_MAINNET_ID,
    onLogs(logs) {
      logs.forEach(log => {
        const { streamId, missedHeartbeats, timestamp } = log.args;
        push({
          id:       `hb-${log.transactionHash}-${log.logIndex}`,
          kind:     "heartbeat", positive: true,
          label:    `Heartbeat OK — Stream #${streamId?.toString() ?? "?"}`,
          detail:   `Missed: ${missedHeartbeats?.toString() ?? "0"}`,
          ts:       Number(timestamp ?? 0n) * 1000 || Date.now(),
          blockNumber: log.blockNumber ?? undefined,
        });
      });
    },
  });

  useWatchContractEvent({
    address: STREAM_ADDR, abi: STREAM_EVENTS_ABI,
    eventName: "StreamCompleted", chainId: ARC_MAINNET_ID,
    onLogs(logs) {
      logs.forEach(log => {
        const { streamId } = log.args;
        push({
          id: `sc-${log.transactionHash}-${log.logIndex}`,
          kind: "completed", positive: true,
          label: `Stream #${streamId?.toString() ?? "?"} Completed`,
          detail: "All funds settled", ts: Date.now(),
          blockNumber: log.blockNumber ?? undefined,
        });
      });
    },
  });

  useWatchContractEvent({
    address: STREAM_ADDR, abi: STREAM_EVENTS_ABI,
    eventName: "StreamReclaimed", chainId: ARC_MAINNET_ID,
    onLogs(logs) {
      logs.forEach(log => {
        const { streamId, keeper } = log.args;
        push({
          id: `sr-${log.transactionHash}-${log.logIndex}`,
          kind: "reclaimed", positive: false,
          label: `Stream #${streamId?.toString() ?? "?"} Reclaimed`,
          detail: `Keeper: ${keeper ? shortAddr(keeper) : "?"}`,
          ts: Date.now(), blockNumber: log.blockNumber ?? undefined,
        });
      });
    },
  });

  useWatchContractEvent({
    address: TASK_ADDR, abi: TASK_EVENTS_ABI,
    eventName: "TaskCreated", chainId: ARC_MAINNET_ID,
    onLogs(logs) {
      logs.forEach(log => {
        const { taskId, agent } = log.args;
        push({
          id: `tc-${log.transactionHash}-${log.logIndex}`,
          kind: "task", positive: true,
          label: `Task #${taskId?.toString() ?? "?"} Created`,
          detail: `Agent ${agent ? shortAddr(agent) : "?"}`,
          ts: Date.now(), blockNumber: log.blockNumber ?? undefined,
        });
      });
    },
  });

  useWatchContractEvent({
    address: STREAM_ADDR, abi: STREAM_EVENTS_ABI,
    eventName: "StreamActivated", chainId: ARC_MAINNET_ID,
    onLogs(logs) {
      logs.forEach(log => {
        push({
          id: `sa-${log.transactionHash}-${log.logIndex}`,
          kind: "task", positive: true,
          label: `Stream #${log.args.streamId?.toString() ?? "?"} Activated`,
          detail: "Agent accepted stream", ts: Date.now(),
          blockNumber: log.blockNumber ?? undefined,
        });
      });
    },
  });

  useWatchContractEvent({
    address: STREAM_ADDR, abi: STREAM_EVENTS_ABI,
    eventName: "StreamProposed", chainId: ARC_MAINNET_ID,
    onLogs(logs) {
      logs.forEach(log => {
        const { streamId, agent } = log.args;
        push({
          id: `sp-${log.transactionHash}-${log.logIndex}`,
          kind: "task", positive: true,
          label: `Stream #${streamId?.toString() ?? "?"} Proposed`,
          detail: agent ? `Agent ${shortAddr(agent)}` : "New stream", ts: Date.now(),
          blockNumber: log.blockNumber ?? undefined,
        });
      });
    },
  });

  // ── Render ────────────────────────────────────────────────────────────────────

  const displayEvents = useMemo(() => {
    const dup = (st: FeedEvent) => events.some(e => e.label === st.label && Math.abs(e.ts - st.ts) < 2_000);
    const merged = [...events, ...stateEvents.filter(st => !dup(st))].sort((x, y) => y.ts - x.ts);
    return merged.length > 0 ? merged : seedEvents;
  }, [events, stateEvents, seedEvents]);

  const statusText =
    scan.phase === "recent"   ? "Scanning recent blocks…"
    : scan.phase === "retrying" ? "RPC is busy. Retrying shortly; loaded events stay visible."
    : scan.phase === "backfill" ? `Loaded the last ${scan.daysLoaded !== null ? Math.max(1, Math.round(scan.daysLoaded)) : "few"} days. Loading older history…`
    : null;

  if (displayEvents.length === 0) {
    return (
      <div className="text-sm text-center py-6" style={{ color: T.subtle }}>
        <Activity size={18} className="mx-auto mb-2 opacity-40" style={{ color: T.accent }} />
        <p className="font-medium" style={{ color: T.muted }}>
          {scan.phase === "recent" ? "Scanning recent blocks…"
            : scan.phase === "retrying" ? "RPC is busy, retrying…"
            : "Watching for live on-chain events…"}
        </p>
        <p className="text-xs mt-0.5">
          {scan.phase === "recent" ? "Newest blocks first, ready in seconds"
            : scan.phase === "retrying" ? "Nothing is lost: the scan resumes where it stopped"
            : "Events appear here as they are confirmed on Arc Mainnet"}
        </p>
      </div>
    );
  }

  return (
    <div>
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
              <div className="text-xs truncate"               style={{ color: T.subtle }}>{ev.detail}</div>
            </div>
            <div className="text-xs shrink-0 tabular-nums" style={{ color: T.subtle }}>
              {new Date(ev.ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
});
