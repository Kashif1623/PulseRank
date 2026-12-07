/**
 * Live status for the Leaderboard: for each agent wallet, its running stream (if any), how close it is to
 * a timeout, its on-time heartbeat streak, and whether its heartbeat rhythm looks automated.
 * Reads the newest streams once and shares the result across every row.
 */
import { useMemo } from "react";
import { useReadContract, useReadContracts } from "wagmi";
import { loadCachedEvents } from "./feedScan";
import { CURRENT_STREAM, parseStream, type ParsedStream } from "./streamVersions";
import type { FeedEvent } from "./ActivityFeed";
import {
  DEFAULT_MODE_TIMING, heartbeatStatus, looksAutomated, onTimeStreak, type HeartbeatRisk,
} from "./core/heartbeat";

const ARC = 5042;
const STREAM = CURRENT_STREAM;
const SCAN = 60;

const NEXT_ABI = [{ name: "nextStreamId", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] }] as const;
const GET_ABI = [{
  name: "getStream", type: "function", stateMutability: "view",
  inputs: [{ name: "streamId", type: "uint256" }],
  outputs: [{
    type: "tuple", components: [
      { name: "funder", type: "address" }, { name: "agent", type: "address" },
      { name: "totalAmount", type: "uint256" }, { name: "durationSecs", type: "uint256" },
      { name: "ratePerSecX18", type: "uint256" }, { name: "startTime", type: "uint256" },
      { name: "lastHeartbeat", type: "uint256" }, { name: "earnedAmount", type: "uint256" },
      { name: "pausedAt", type: "uint256" }, { name: "pausedDuration", type: "uint256" },
      { name: "missedHeartbeats", type: "uint256" }, { name: "lastMissCheckpoint", type: "uint256" },
      { name: "taskId", type: "uint256" }, { name: "mode", type: "uint8" }, { name: "status", type: "uint8" },
    ],
  }],
}] as const;
const MODE_ABI = [{
  name: "getModeConfig", type: "function", stateMutability: "view",
  inputs: [{ name: "mode", type: "uint8" }],
  outputs: [{ name: "heartbeatInterval", type: "uint256" }, { name: "gracePeriod", type: "uint256" }],
}] as const;

export interface AgentLive {
  /** idle = no running stream. */
  state: "idle" | HeartbeatRisk;
  activeStreamId: number | null;
  lastHeartbeat: number;
  streak: number;
  automated: boolean;
}

export function useAgentLive(feedEvents: FeedEvent[]): { forOwner: (owner: string) => AgentLive } {
  const { data: next } = useReadContract({
    address: STREAM, abi: NEXT_ABI, functionName: "nextStreamId", chainId: ARC, query: { refetchInterval: 20_000 },
  });
  const total = next ? Number(next) - 1 : 0;
  const ids = useMemo(() => {
    const first = Math.max(1, total - SCAN + 1);
    return Array.from({ length: Math.max(0, total - first + 1) }, (_, i) => first + i);
  }, [total]);

  const { data: raw } = useReadContracts({
    contracts: ids.map(id => ({ address: STREAM, abi: GET_ABI, functionName: "getStream", args: [BigInt(id)], chainId: ARC })),
    query: { enabled: ids.length > 0, refetchInterval: 15_000 },
  });
  const { data: modeRaw } = useReadContracts({
    contracts: [1, 2, 3].map(m => ({ address: STREAM, abi: MODE_ABI, functionName: "getModeConfig", args: [m], chainId: ARC })),
    query: { staleTime: 60_000 },
  });

  const streams = useMemo(() => {
    const out: ParsedStream[] = [];
    (raw ?? []).forEach((r, i) => {
      const p = r.status === "success" ? parseStream(ids[i], r.result) : null;
      if (p) out.push(p);
    });
    return out;
  }, [raw, ids]);

  const heartbeatsByStream = useMemo(() => {
    const m = new Map<number, number[]>();
    for (const e of [...feedEvents, ...loadCachedEvents()]) {
      if (e.kind !== "heartbeat") continue;
      const sid = /Stream #(\d+)/.exec(e.label)?.[1];
      if (!sid) continue;
      const list = m.get(Number(sid)) ?? [];
      const sec = Math.floor(e.ts / 1000);
      if (!list.includes(sec)) list.push(sec);
      m.set(Number(sid), list);
    }
    return m;
  }, [feedEvents]);

  const timingFor = (mode: number) => {
    const r = modeRaw?.[mode - 1];
    if (r?.status === "success" && Array.isArray(r.result)) {
      return { interval: Number(r.result[0]), grace: Number(r.result[1]) };
    }
    return DEFAULT_MODE_TIMING[mode] ?? DEFAULT_MODE_TIMING[2];
  };

  const forOwner = (owner: string): AgentLive => {
    const o = owner.toLowerCase();
    const mine = streams.filter(s => s.agent === o);
    // Prefer the running stream; otherwise report the idle state.
    const active = mine.filter(s => s.status === 1).sort((a, b) => b.id - a.id)[0];
    if (!active) return { state: "idle", activeStreamId: null, lastHeartbeat: 0, streak: 0, automated: false };
    const t = timingFor(active.mode);
    const hb = heartbeatsByStream.get(active.id) ?? [];
    const now = Math.floor(Date.now() / 1000);
    return {
      state: heartbeatStatus(now, active.lastHeartbeat, t).risk,
      activeStreamId: active.id,
      lastHeartbeat: active.lastHeartbeat,
      streak: onTimeStreak(hb, active.startTime, t),
      automated: looksAutomated(hb, t),
    };
  };
  return { forOwner };
}
