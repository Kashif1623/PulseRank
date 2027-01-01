// Reads the newest V3 stream events of one test network from its explorer (the same helper the passport uses), a few pages at
// most, and keeps the answer for a minute. A failed read gives whatever was read and a flag; the feed shows that flag as one
// small line and never breaks.
import { fetchAddressLogs, type LogPage } from "../passport/explorerLogs";
import { v3Deployment } from "./deployments";
import { decodeV3Logs, type V3FeedEvent } from "./feedEvents";

export const V3_FEED_PAGES = 3;
export const V3_FEED_TTL_MS = 60_000;
export const V3_FEED_ERROR_TTL_MS = 30_000;

export interface V3FeedResult { events: V3FeedEvent[]; unavailable: boolean }
export interface V3FeedDeps { fetchImpl?: typeof fetch; now?: () => number; pages?: number; read?: typeof fetchAddressLogs }

const cache = new Map<number, { at: number; ttl: number; value: V3FeedResult }>();
const inflight = new Map<number, Promise<V3FeedResult>>();
export function clearV3FeedCache(): void { cache.clear(); inflight.clear(); }

export function loadV3Feed(chainId: number, deps: V3FeedDeps = {}): Promise<V3FeedResult> {
  const d = v3Deployment(chainId);
  if (!d) return Promise.resolve({ events: [], unavailable: true });
  const now = deps.now ?? Date.now;
  const hit = cache.get(chainId);
  if (hit && now() - hit.at < hit.ttl) return Promise.resolve(hit.value);
  const pending = inflight.get(chainId);
  if (pending) return pending;
  const run = (async (): Promise<V3FeedResult> => {
    let page: LogPage;
    try {
      page = await (deps.read ?? fetchAddressLogs)({ chainId, address: d.stream, maxPages: deps.pages ?? V3_FEED_PAGES, fetchImpl: deps.fetchImpl });
    } catch {
      page = { logs: [], complete: false, unavailable: "read failed" };
    }
    // Pages are newest first, so a short read still has the newest events. Only "unavailable" means a read went wrong.
    const value: V3FeedResult = { events: decodeV3Logs(page.logs, { chainId, network: d.name, usdcDecimals: d.usdcDecimals }), unavailable: page.unavailable !== undefined };
    cache.set(chainId, { at: now(), ttl: value.unavailable ? V3_FEED_ERROR_TTL_MS : V3_FEED_TTL_MS, value });
    return value;
  })().finally(() => { inflight.delete(chainId); });
  inflight.set(chainId, run);
  return run;
}
