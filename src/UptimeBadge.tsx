import { useEffect, useState } from "react";
import { useReadContract } from "wagmi";
import { Activity } from "lucide-react";
import contractsJson from "./contracts.json";
import { DEFAULT_MODE_TIMING, expectedHeartbeats, formatSecs, heartbeatStatus, type HeartbeatRisk } from "./core/heartbeat";
import { loadCachedEvents } from "./feedScan";

const STREAM = contractsJson.contracts.PulseStreamV2.address as `0x${string}`;
const MODE_CONFIG_ABI = [{
  name: "getModeConfig", type: "function", stateMutability: "view",
  inputs: [{ name: "mode", type: "uint8" }],
  outputs: [{ name: "heartbeatInterval", type: "uint256" }, { name: "gracePeriod", type: "uint256" }],
}] as const;

const LOOK: Record<HeartbeatRisk, { fg: string; bg: string; border: string; label: string }> = {
  ok:       { fg: "#15803d", bg: "rgba(34,197,94,0.08)",  border: "rgba(34,197,94,0.20)",  label: "Alive" },
  warn:     { fg: "#b45309", bg: "rgba(245,158,11,0.10)", border: "rgba(245,158,11,0.28)", label: "Heartbeat due soon" },
  critical: { fg: "#dc2626", bg: "rgba(239,68,68,0.08)",  border: "rgba(239,68,68,0.28)",  label: "At risk" },
  timedout: { fg: "#991b1b", bg: "rgba(239,68,68,0.14)",  border: "rgba(239,68,68,0.40)",  label: "Timed out" },
};

/**
 * Live heartbeat telemetry for a running stream: last ping, when the next one is allowed and how long
 * until anyone can end the stream. Uses the heartbeat windows read from the chain (the owner can change them).
 */
export function UptimeBadge({ lastHeartbeat, mode }: { lastHeartbeat: bigint; mode: number }) {
  const { data } = useReadContract({
    address: STREAM, abi: MODE_CONFIG_ABI, functionName: "getModeConfig", args: [mode],
    chainId: 5042, query: { staleTime: 60_000 },
  });
  const timing = data
    ? { interval: Number(data[0]), grace: Number(data[1]) }
    : (DEFAULT_MODE_TIMING[mode] ?? DEFAULT_MODE_TIMING[2]);

  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const id = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(id);
  }, []);

  const last = Number(lastHeartbeat);
  const st = heartbeatStatus(now, last, timing);
  const look = LOOK[st.risk];
  const detail = st.risk === "timedout"
    ? "anyone can end this stream now"
    : st.canSendNow
      ? `heartbeat can be sent now · ends in ${formatSecs(st.secsToDeadline)} without one`
      : `next heartbeat in ${formatSecs(st.secsToDue)} · timeout in ${formatSecs(st.secsToDeadline)}`;

  return (
    <div className="flex items-start gap-1.5 text-xs rounded-lg px-2.5 py-1.5"
         style={{ background: look.bg, color: look.fg, border: `1px solid ${look.border}` }}>
      <Activity size={11} className="mt-0.5 shrink-0" />
      <span>
        <span className="font-semibold">{look.label}</span>
        {" · last ping "}{formatSecs(now - last)}{" ago · "}{detail}
      </span>
    </div>
  );
}

/**
 * Extra numbers for a running stream: heartbeats seen versus expected so far, and how much is still
 * unearned (what returns to the funder if the stream ended now). Heartbeats come from the event log
 * the app has scanned, so the count can lag a little.
 */
export function StreamTelemetry({ streamId, mode, startTime, pausedDuration, durationSecs, totalAmount, earnedAmount }: {
  streamId: number; mode: number; startTime: bigint; pausedDuration: bigint; durationSecs: bigint;
  totalAmount: bigint; earnedAmount: bigint;
}) {
  const { data } = useReadContract({
    address: STREAM, abi: MODE_CONFIG_ABI, functionName: "getModeConfig", args: [mode],
    chainId: 5042, query: { staleTime: 60_000 },
  });
  const interval = data ? Number(data[0]) : (DEFAULT_MODE_TIMING[mode] ?? DEFAULT_MODE_TIMING[2]).interval;
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const id = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 5000);
    return () => clearInterval(id);
  }, []);

  const active = Math.max(0, Math.min(Number(durationSecs), now - Number(startTime) - Number(pausedDuration)));
  const expected = expectedHeartbeats(active, interval);
  const seen = new Set(
    loadCachedEvents()
      .filter(e => e.kind === "heartbeat" && new RegExp(`Stream #${streamId}\\b`).test(e.label))
      .map(e => e.id),
  ).size;
  const unearned = totalAmount > earnedAmount ? totalAmount - earnedAmount : 0n;
  return (
    <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs" style={{ color: "#475569" }}>
      <span>Heartbeats: <b>{seen}</b> seen of about <b>{expected}</b> expected so far</span>
      <span>Unearned: <b>{(Number(unearned) / 1e6).toFixed(2)} USDC</b> (back to the funder if it ended now)</span>
    </div>
  );
}
