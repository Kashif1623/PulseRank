/**
 * Persistent on-chain event scanner for the Activity Feed + Protocol Activity chart.
 *
 * - Scans PulseStreamV2 / PulseTaskV2 logs from each contract's deployment block
 *   (never block 0), using adaptive range sizes.
 * - Persists a scan cursor so later page loads only fetch the new blocks.
 * - Resolves real block timestamps so candles land in the correct time bucket.
 * - Caches events in localStorage ('pulserank_feed_events_v1') as an instant fallback.
 */

import type { usePublicClient } from "wagmi";
import contractsJson from "./contracts.json";
import type { FeedEvent } from "./ActivityFeed";

export const STREAM_ADDR = contractsJson.contracts.PulseStreamV2.address as `0x${string}`;
export const TASK_ADDR   = contractsJson.contracts.PulseTaskV2.address   as `0x${string}`;

// Deployment blocks of the current contracts, read from their deploy receipts.
export const STREAM_DEPLOY_BLOCK = 29_504_956n;
export const TASK_DEPLOY_BLOCK   = 29_209_925n;

/**
 * Previously deployed PulseStreamV2 contracts. Their history stays in the feed and chart
 * after a redeploy. `bun run deploy:patch` appends the outgoing stream here.
 */
export const LEGACY_STREAMS: { address: `0x${string}`; fromBlock: bigint }[] = [
  { address: "0x6f617A19Bc676BffAb6ba857062c43d52f669613", fromBlock: 29_210_038n },
  // legacy-streams:append
];

export const STREAM_EVENTS_ABI = [
  {
    name: "StreamProposed", type: "event",
    inputs: [
      { name: "streamId",     type: "uint256", indexed: true  },
      { name: "funder",       type: "address", indexed: true  },
      { name: "agent",        type: "address", indexed: true  },
      { name: "totalAmount",  type: "uint256", indexed: false },
      { name: "durationSecs", type: "uint256", indexed: false },
      { name: "mode",         type: "uint8",   indexed: false },
      { name: "taskId",       type: "uint256", indexed: false },
    ],
  },
  {
    name: "StreamActivated", type: "event",
    inputs: [
      { name: "streamId",  type: "uint256", indexed: true  },
      { name: "startTime", type: "uint256", indexed: false },
    ],
  },
  {
    name: "HeartbeatSent", type: "event",
    inputs: [
      { name: "streamId",         type: "uint256", indexed: true  },
      { name: "timestamp",        type: "uint256", indexed: false },
      { name: "newEarned",        type: "uint256", indexed: false },
      { name: "missedHeartbeats", type: "uint256", indexed: false },
    ],
  },
  {
    name: "StreamCompleted", type: "event",
    inputs: [
      { name: "streamId", type: "uint256", indexed: true  },
      { name: "earned",   type: "uint256", indexed: false },
      { name: "refund",   type: "uint256", indexed: false },
    ],
  },
  {
    name: "StreamReclaimed", type: "event",
    inputs: [
      { name: "streamId", type: "uint256", indexed: true  },
      { name: "keeper",   type: "address", indexed: true  },
      { name: "earned",   type: "uint256", indexed: false },
      { name: "bounty",   type: "uint256", indexed: false },
      { name: "refund",   type: "uint256", indexed: false },
    ],
  },
] as const;

export const TASK_EVENTS_ABI = [
  {
    name: "TaskCreated", type: "event",
    inputs: [
      { name: "taskId",   type: "uint256", indexed: true  },
      { name: "funder",   type: "address", indexed: true  },
      { name: "agent",    type: "address", indexed: true  },
      { name: "streamId", type: "uint256", indexed: false },
    ],
  },
] as const;

// ── Cache ────────────────────────────────────────────────────────────────────

export const LS_EVENTS_KEY = "pulserank_feed_events_v1";
const LS_CURSOR_KEY = "pulserank_feed_scan_v3";
const MAX_EVENTS = 200;

export function shortAddr(a: string) { return `${a.slice(0, 6)}…${a.slice(-4)}`; }

/** Only events backed by a tx hash are persisted; optimistic UI events are not. */
function isChainEvent(e: FeedEvent) { return e.id.includes("-0x"); }

/** `a` wins on duplicate ids. Newest first, capped. */
export function mergeEvents(a: FeedEvent[], b: FeedEvent[]): FeedEvent[] {
  const seen = new Set<string>();
  const out: FeedEvent[] = [];
  for (const e of [...a, ...b]) {
    if (seen.has(e.id)) continue;
    seen.add(e.id);
    out.push(e);
  }
  out.sort((x, y) => y.ts - x.ts);
  return out.slice(0, MAX_EVENTS);
}

/**
 * Bump FEED_SCHEMA_VERSION when the stored event or cursor format changes. A different stored version
 * clears the old cache once so stale data can never be read with the new code. A cache from before this
 * key existed is kept and stamped as the current version.
 */
const LS_SCHEMA_KEY = "pulserank_feed_schema";
const FEED_SCHEMA_VERSION = "1";
function ensureSchema() {
  try {
    const stored = localStorage.getItem(LS_SCHEMA_KEY);
    if (stored === FEED_SCHEMA_VERSION) return;
    if (stored !== null) {
      localStorage.removeItem(LS_EVENTS_KEY);
      localStorage.removeItem(LS_CURSOR_KEY);
    }
    localStorage.setItem(LS_SCHEMA_KEY, FEED_SCHEMA_VERSION);
  } catch { /* storage unavailable */ }
}

export function loadCachedEvents(): FeedEvent[] {
  ensureSchema();
  try {
    const raw = localStorage.getItem(LS_EVENTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as (Omit<FeedEvent, "blockNumber"> & { blockNumber?: string })[];
    return parsed
      .map(e => ({ ...e, blockNumber: e.blockNumber !== undefined ? BigInt(e.blockNumber) : undefined }))
      .filter(isChainEvent);
  } catch { return []; }
}

/** Always unions with what is already stored, so a save can never drop scanned events. */
export function saveCachedEvents(evs: FeedEvent[]) {
  try {
    const merged = mergeEvents(evs.filter(isChainEvent), loadCachedEvents());
    const plain = merged.map(e => ({ ...e, blockNumber: e.blockNumber?.toString() }));
    localStorage.setItem(LS_EVENTS_KEY, JSON.stringify(plain));
  } catch { /* quota / private mode */ }
}

// ── Coverage (which block ranges were fully read) ─────────────────────────────

/**
 * Per contract, one contiguous block range [from, to] that has been read completely. The recent window is
 * scanned newest-first, so the chart fills from "now" backwards and every batch is saved immediately: a
 * reload, tab kill or app switch resumes where it stopped instead of starting over.
 */
type Coverage = Record<string, { from: string; to: string }>;
const LS_COVER_KEY  = "pulserank_feed_cover_v1";
const LS_CURSOR_OLD = "pulserank_feed_scan_v3"; // old forward cursor: last block read, always from the deploy block

function loadCoverage(floors: Record<string, bigint>): Coverage {
  ensureSchema();
  try {
    const raw = localStorage.getItem(LS_COVER_KEY);
    if (raw) return JSON.parse(raw) as Coverage;
    // Migrate the old cursor: it only advanced after a complete scan from the deploy block.
    const old = localStorage.getItem(LS_CURSOR_OLD);
    if (!old) return {};
    const cursor = JSON.parse(old) as Record<string, string>;
    const out: Coverage = {};
    for (const [addr, to] of Object.entries(cursor)) {
      const floor = floors[addr];
      if (floor !== undefined) out[addr] = { from: floor.toString(), to };
    }
    return out;
  } catch { return {}; }
}
function saveCoverage(c: Coverage) {
  try { localStorage.setItem(LS_COVER_KEY, JSON.stringify(c)); } catch { /* ignore */ }
}

// ── Scanning ─────────────────────────────────────────────────────────────────

/** The public Arc RPC rejects ranges over 10,000 blocks, so stay below that everywhere. */
const SPAN         = 9_000n;
const MIN_SPAN     = 500n;
/** Roughly 7 days at about 2 blocks per second: what the chart needs first. */
const RECENT_BLOCKS = 1_300_000n;
/** Older history is filled in the background, this many ranges per page visit. */
const BACKFILL_CHUNKS = 40;
const PARALLEL = 3;
/** Rough block rate, only used to date an event when its block time cannot be read. */
const BLOCKS_PER_SEC = 2.2;

export type ScanPhase = "recent" | "backfill" | "done" | "retrying";
export interface ScanProgress {
  phase: ScanPhase;
  /** Oldest block read so far for the main stream contract (null before the first batch). */
  coveredFrom: bigint | null;
  latest: bigint | null;
  /** Approximate days of history loaded for the main stream contract. */
  daysLoaded: number | null;
}

type ScanClient = NonNullable<ReturnType<typeof usePublicClient>>;
type Listener = (events: FeedEvent[], progress: ScanProgress) => void;

const listeners = new Set<Listener>();
let lastProgress: ScanProgress = { phase: "recent", coveredFrom: null, latest: null, daysLoaded: null };
/** Subscribe to scan batches. Called with only the newly found events of each batch. */
export function subscribeScan(fn: Listener): () => void {
  listeners.add(fn);
  fn([], lastProgress);
  return () => { listeners.delete(fn); };
}
function emit(events: FeedEvent[], progress: Partial<ScanProgress>) {
  lastProgress = { ...lastProgress, ...progress };
  listeners.forEach(l => l(events, lastProgress));
}

/** Waits (up to a limit) while the tab is in the background so a hidden page does not burn requests. */
async function whileVisible() {
  const start = Date.now();
  while (typeof document !== "undefined" && document.hidden && Date.now() - start < 5 * 60_000) {
    await new Promise(r => setTimeout(r, 1_000));
  }
}

/**
 * One range with retries. After repeated failures the range is halved on the side AWAY from the walking
 * direction, so whatever is read stays adjacent to what was already covered. Returns the range actually read,
 * or null if even the minimum range keeps failing.
 */
async function fetchWithBackoff<L>(
  fetchRange: (from: bigint, to: bigint) => Promise<L[]>,
  from: bigint, to: bigint, dir: "down" | "up",
): Promise<{ logs: L[]; from: bigint; to: bigint } | null> {
  let lo = from, hi = to;
  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      return { logs: await fetchRange(lo, hi), from: lo, to: hi };
    } catch {
      await new Promise(r => setTimeout(r, 500 * attempt));
      const span = hi - lo + 1n;
      if (attempt % 2 === 0 && span > MIN_SPAN) {
        if (dir === "down") lo = hi - span / 2n + 1n; // keep the newer half, the older half is read next time
        else hi = lo + span / 2n - 1n;                // keep the older half, the newer half is read next time
      }
    }
  }
  return null;
}

type Raw = {
  name:  string;
  args:  Record<string, unknown>;
  tx:    string;
  idx:   number;
  block: bigint;
};

function big(v: unknown): string { return typeof v === "bigint" ? v.toString() : "?"; }

function toFeedEvent(r: Raw, tsOf: (b: bigint) => number): FeedEvent | null {
  const ts = tsOf(r.block);
  const base = { blockNumber: r.block, ts };
  const sid = big(r.args.streamId);
  switch (r.name) {
    case "HeartbeatSent":
      return {
        ...base, id: `hb-${r.tx}-${r.idx}`, kind: "heartbeat", positive: true,
        label: `Heartbeat OK — Stream #${sid}`,
        detail: `Missed: ${big(r.args.missedHeartbeats)}`,
        ts: typeof r.args.timestamp === "bigint" ? Number(r.args.timestamp) * 1000 : ts,
      };
    case "StreamActivated":
      return { ...base, id: `sa-${r.tx}-${r.idx}`, kind: "task", positive: true,
        label: `Stream #${sid} Activated`, detail: "Agent accepted stream" };
    case "StreamProposed":
      return { ...base, id: `sp-${r.tx}-${r.idx}`, kind: "task", positive: true,
        label: `Stream #${sid} Proposed`,
        detail: typeof r.args.agent === "string" ? `Agent ${shortAddr(r.args.agent)}` : "New stream" };
    case "StreamCompleted":
      return { ...base, id: `sc-${r.tx}-${r.idx}`, kind: "completed", positive: true,
        label: `Stream #${sid} Completed`, detail: "All funds settled" };
    case "StreamReclaimed":
      return { ...base, id: `sr-${r.tx}-${r.idx}`, kind: "reclaimed", positive: false,
        label: `Stream #${sid} Reclaimed`,
        detail: typeof r.args.keeper === "string" ? `Keeper: ${shortAddr(r.args.keeper)}` : "Reclaimed" };
    case "TaskCreated":
      return { ...base, id: `tc-${r.tx}-${r.idx}`, kind: "task", positive: true,
        label: `Task #${big(r.args.taskId)} Created`,
        detail: typeof r.args.agent === "string" ? `Agent ${shortAddr(r.args.agent)}` : "New task" };
    default:
      return null;
  }
}

type DecodedLog = {
  eventName:       string;
  args:            unknown;
  blockNumber:     bigint | null;
  transactionHash: string | null;
  logIndex:        number | null;
};

function toRaws(logs: DecodedLog[]): Raw[] {
  return logs.flatMap(l =>
    l.blockNumber === null || l.transactionHash === null || l.logIndex === null
      ? []
      : [{
          name:  l.eventName,
          args:  (l.args ?? {}) as Record<string, unknown>,
          tx:    l.transactionHash,
          idx:   l.logIndex,
          block: l.blockNumber,
        }],
  );
}

const blockTimeCache = new Map<bigint, number>();
async function resolveBlockTimes(client: ScanClient, blocks: bigint[]) {
  const need = [...new Set(blocks)].filter(b => !blockTimeCache.has(b));
  for (let i = 0; i < need.length; i += 6) {
    await Promise.all(need.slice(i, i + 6).map(async b => {
      try {
        const blk = await client.getBlock({ blockNumber: b });
        blockTimeCache.set(b, Number(blk.timestamp) * 1000);
      } catch { /* the estimate below is used instead */ }
    }));
  }
}

type Target = { address: `0x${string}`; floor: bigint; abi: typeof STREAM_EVENTS_ABI | typeof TASK_EVENTS_ABI };

/**
 * Reads blocks for one contract. Direction "down" walks from `start` towards `limit` (newest first), "up"
 * walks the other way. After each batch of PARALLEL ranges, the contiguous successful part is converted to
 * events, saved to the cache, covered in the coverage record and emitted to the UI.
 */
async function walk(
  client: ScanClient, t: Target, cov: Coverage, latest: bigint, latestTs: number,
  dir: "down" | "up", start: bigint, limit: bigint, maxChunks: number, isMain: boolean,
): Promise<boolean> {
  const key = t.address.toLowerCase();
  let cursor = start;
  let chunks = 0;
  const fetchRange = (from: bigint, to: bigint) =>
    (client.getLogs({ address: t.address, events: t.abi as never, fromBlock: from, toBlock: to }) as unknown) as Promise<DecodedLog[]>;

  while (chunks < maxChunks && (dir === "down" ? cursor >= limit : cursor <= limit)) {
    await whileVisible();
    const ranges: { from: bigint; to: bigint }[] = [];
    let c = cursor;
    for (let k = 0; k < PARALLEL && (dir === "down" ? c >= limit : c <= limit); k++) {
      if (dir === "down") {
        const from = c - SPAN + 1n > limit ? c - SPAN + 1n : limit;
        ranges.push({ from, to: c }); c = from - 1n;
      } else {
        const to = c + SPAN - 1n < limit ? c + SPAN - 1n : limit;
        ranges.push({ from: c, to }); c = to + 1n;
      }
    }
    const results = await Promise.all(ranges.map(r => fetchWithBackoff(fetchRange, r.from, r.to, dir)));

    // Keep only the contiguous successful prefix (in walking order); a shortened range ends the prefix.
    const ok: { from: bigint; to: bigint; logs: DecodedLog[] }[] = [];
    for (let k = 0; k < results.length; k++) {
      const res = results[k];
      if (!res) break;
      ok.push({ from: res.from, to: res.to, logs: res.logs });
      const r = ranges[k];
      if (res.from !== r.from || res.to !== r.to) break;
    }
    if (ok.length === 0) return false; // the RPC keeps failing: stop here, nothing is skipped

    const raws = ok.flatMap(o => toRaws(o.logs));
    await resolveBlockTimes(client, raws.map(r => r.block));
    const tsOf = (b: bigint) => blockTimeCache.get(b) ?? latestTs - Number(latest - b) / BLOCKS_PER_SEC * 1000;
    const events = raws.flatMap(r => { const e = toFeedEvent(r, tsOf); return e ? [e] : []; });
    saveCachedEvents(events);

    const lo = ok.reduce((m, o) => (o.from < m ? o.from : m), ok[0].from);
    const hi = ok.reduce((m, o) => (o.to > m ? o.to : m), ok[0].to);
    const prev = cov[key];
    cov[key] = prev
      ? { from: (lo < BigInt(prev.from) ? lo : BigInt(prev.from)).toString(), to: (hi > BigInt(prev.to) ? hi : BigInt(prev.to)).toString() }
      : { from: lo.toString(), to: hi.toString() };
    saveCoverage(cov);

    cursor = dir === "down" ? lo - 1n : hi + 1n;
    chunks += ok.length;
    const coveredFrom = BigInt(cov[key].from);
    emit(events, isMain ? {
      coveredFrom, latest,
      daysLoaded: Number(latest - coveredFrom) / BLOCKS_PER_SEC / 86_400,
    } : {});
  }
  return true;
}

async function doScan(client: ScanClient): Promise<void> {
  emit([], { phase: "recent" });
  const latest = await client.getBlockNumber();
  let latestTs = Date.now();
  try { latestTs = Number((await client.getBlock({ blockNumber: latest })).timestamp) * 1000; } catch { /* use now */ }

  const targets: Target[] = [
    { address: STREAM_ADDR, floor: STREAM_DEPLOY_BLOCK, abi: STREAM_EVENTS_ABI },
    { address: TASK_ADDR,   floor: TASK_DEPLOY_BLOCK,   abi: TASK_EVENTS_ABI },
    ...LEGACY_STREAMS.map(l => ({ address: l.address, floor: l.fromBlock, abi: STREAM_EVENTS_ABI })),
  ];
  const floors: Record<string, bigint> = {};
  for (const t of targets) floors[t.address.toLowerCase()] = t.floor;
  const cov = loadCoverage(floors);

  // 1. Recent window, newest first (new blocks since the last visit go first, then the recent days).
  let allOk = true;
  for (const [i, t] of targets.entries()) {
    const key = t.address.toLowerCase();
    const windowStart = latest - RECENT_BLOCKS > t.floor ? latest - RECENT_BLOCKS : t.floor;
    const c = cov[key];
    let ok = true;
    if (!c) {
      ok = await walk(client, t, cov, latest, latestTs, "down", latest, windowStart, Infinity, i === 0);
    } else {
      const to = BigInt(c.to);
      if (to < latest) ok = await walk(client, t, cov, latest, latestTs, "up", to + 1n, latest, Infinity, i === 0);
      const from = BigInt(cov[key].from);
      if (ok && from > windowStart) {
        ok = await walk(client, t, cov, latest, latestTs, "down", from - 1n, windowStart, Infinity, i === 0);
      }
    }
    if (!ok) { allOk = false; emit([], { phase: "retrying" }); }
  }
  if (!allOk) return;

  // 2. Older history, a limited number of ranges per visit, newest first.
  emit([], { phase: "backfill" });
  for (const [i, t] of targets.entries()) {
    const key = t.address.toLowerCase();
    const from = BigInt(cov[key]?.from ?? latest.toString());
    if (from > t.floor) {
      const ok = await walk(client, t, cov, latest, latestTs, "down", from - 1n, t.floor, BACKFILL_CHUNKS, i === 0);
      if (!ok) { emit([], { phase: "retrying" }); return; }
    }
  }
  const mainFrom = BigInt(cov[STREAM_ADDR.toLowerCase()]?.from ?? latest.toString());
  emit([], { phase: mainFrom <= STREAM_DEPLOY_BLOCK ? "done" : "backfill" });
}

let inflight: Promise<void> | null = null;
/** Shared across every ActivityFeed instance so tabs never double-scan. Results arrive through subscribeScan. */
export function runFeedScan(client: ScanClient): Promise<void> {
  if (!inflight) {
    inflight = doScan(client).catch(() => { emit([], { phase: "retrying" }); }).finally(() => { inflight = null; });
  }
  return inflight;
}
