// The V3 side of the feed: the selected test network's newest events, refreshed about once a minute while the tab is visible.
import { useEffect, useState } from "react";
import { loadV3Feed, V3_FEED_TTL_MS, type V3FeedResult } from "./feedLoad";

export interface V3FeedState extends V3FeedResult { loading: boolean }

export function useV3Feed(chainId: number, enabled: boolean): V3FeedState {
  const [state, setState] = useState<{ chainId: number; result: V3FeedResult } | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const run = () => {
      if (typeof document !== "undefined" && document.hidden) return;
      void loadV3Feed(chainId).then((result) => { if (alive) setState({ chainId, result }); }).catch(() => { if (alive) setState({ chainId, result: { events: [], unavailable: true } }); });
    };
    run();
    const t = setInterval(run, V3_FEED_TTL_MS);
    return () => { alive = false; clearInterval(t); };
  }, [chainId, enabled]);
  // A different network never shows the previous one's events while it loads.
  const current = state && state.chainId === chainId ? state.result : null;
  return { events: current?.events ?? [], unavailable: current?.unavailable ?? false, loading: enabled && current === null };
}
