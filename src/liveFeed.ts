// One shared poller for NEW on-chain events. It replaces six useWatchContractEvent watchers: Arc's RPC does not
// support eth_newFilter, so each watcher kept retrying the filter and then fell back to eth_getLogs, which
// produced hundreds of requests a minute. This does one block-number read and (only when blocks arrived) one
// eth_getLogs for all contracts together, every LIVE_POLL_MS, and nothing while the tab is hidden.
import type { FeedEvent } from "./ActivityFeed";
import type { usePublicClient } from "wagmi";
import { blockTimeOf, getPoolLogs, resolveBlockTimes, toFeedEvent, toRaws } from "./feedScan";

export const LIVE_POLL_MS = 15_000;
/** A longer gap is the scanner's job (it reads history); live only ever reads the newest blocks. */
export const MAX_LIVE_RANGE = 2_000n;

type LiveClient = Pick<NonNullable<ReturnType<typeof usePublicClient>>, "getBlockNumber" | "getLogs" | "getBlock">;
export interface LiveState { last: bigint | null }

/** One tick. The first tick only remembers the head (the scanner covers everything before it). */
export async function pollLiveOnce(client: LiveClient, state: LiveState, nowMs: () => number = Date.now): Promise<FeedEvent[]> {
  const head = await client.getBlockNumber();
  if (state.last === null) { state.last = head; return []; }
  if (head <= state.last) return [];
  const from = head - state.last > MAX_LIVE_RANGE ? head - MAX_LIVE_RANGE + 1n : state.last + 1n;
  const raws = toRaws(await getPoolLogs(client, from, head));
  state.last = head; // only after a successful read, so a failed tick is retried over the same range
  if (raws.length === 0) return [];
  await resolveBlockTimes(client, raws.map(r => r.block));
  const ts = nowMs();
  return raws.flatMap(r => { const e = toFeedEvent(r, b => blockTimeOf(b, head, ts)); return e ? [e] : []; });
}

type Sub = (events: FeedEvent[]) => void;
const subs = new Set<Sub>();
const state: LiveState = { last: null };
let timer: ReturnType<typeof setTimeout> | undefined;
let activeClient: LiveClient | undefined;
let running = false;

async function tick() {
  timer = undefined;
  if (!activeClient || subs.size === 0) { running = false; return; }
  if (typeof document === "undefined" || !document.hidden) {
    try {
      const events = await pollLiveOnce(activeClient, state);
      if (events.length > 0) subs.forEach(fn => fn(events));
    } catch { /* the next tick tries again */ }
  }
  if (subs.size > 0) timer = setTimeout(() => void tick(), LIVE_POLL_MS);
  else running = false;
}

function onVisible() {
  if (typeof document !== "undefined" && !document.hidden && running && !timer) void tick();
}

/** Subscribes to new events. All subscribers share one poller; it stops when the last one leaves. */
export function subscribeLive(client: LiveClient, fn: Sub): () => void {
  subs.add(fn);
  activeClient = client;
  if (!running) {
    running = true;
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisible);
    void tick();
  }
  return () => {
    subs.delete(fn);
    if (subs.size === 0) {
      if (timer) clearTimeout(timer);
      timer = undefined; running = false; state.last = null; activeClient = undefined;
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisible);
    }
  };
}
