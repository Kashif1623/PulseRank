/**
 * Persistent on-chain event scanner for the Activity Feed + Protocol Activity chart.
 *
 * - Reads PulseStreamV2 / PulseTaskV2 (and legacy stream) logs with ONE eth_getLogs per block range for all
 *   contracts together, never from block 0.
 * - Starts from a bundled snapshot of the history (src/feedSnapshot.json, made by `bun run feed:snapshot`), so a
 *   new visitor only reads the blocks after the snapshot instead of the whole chain history.
 * - Remembers what was read (coverage) so later visits only fetch new blocks.
 * - Resolves real block timestamps so candles land in the correct time bucket.
 * - Caches events in localStorage ('pulserank_feed_events_v1') as an instant fallback.
 */

import type { usePublicClient } from "wagmi";
import contractsJson from "./contracts.json";
import type { FeedEvent } from "./ActivityFeed";
import snapshotJson from "./feedSnapshot.json";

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
const MAX_EVENTS = 300;

export function shortAddr(a: string) { return `${a.slice(0, 6)}…${a.slice(-4)}`; }

/** Only events backed by a tx hash are persisted; optimistic UI events are not. */
function isChainEvent(e: FeedEvent) { return e.id.includes("-0x"); }

/**
 * Newest first, strictly by block number then log index. Events without a block (state-derived or optimistic
 * ones) come after chain events and are ordered by time among themselves.
 */
export function compareFeedEvents(a: FeedEvent, b: FeedEvent): number {
  const ab = a.blockNumber, bb = b.blockNumber;
  if (ab !== undefined && bb !== undefined) {
    if (ab !== bb) return ab > bb ? -1 : 1;
    return (b.logIndex ?? 0) - (a.logIndex ?? 0);
  }
  if (ab !== undefined) return -1;
  if (bb !== undefined) return 1;
  return b.ts - a.ts;
}

/** `a` wins on duplicate ids. Newest first (see compareFeedEvents), capped. */
export function mergeEvents(a: FeedEvent[], b: FeedEvent[]): FeedEvent[] {
  const seen = new Set<string>();
  const out: FeedEvent[] = [];
  for (const e of [...a, ...b]) {
    if (seen.has(e.id)) continue;
    seen.add(e.id);
    out.push(e);
  }
  out.sort(compareFeedEvents);
  return out.slice(0, MAX_EVENTS);
}

/**
 * Bump FEED_SCHEMA_VERSION when the stored event or cursor format changes. A different stored version
 * clears the old cache once so stale data can never be read with the new code. A cache from before this
 * key existed is kept and stamped as the current version.
 */
const LS_SCHEMA_KEY = "pulserank_feed_schema";
const FEED_SCHEMA_VERSION = "2";
function ensureSchema() {
  try {
    const stored = localStorage.getItem(LS_SCHEMA_KEY);
    if (stored === FEED_SCHEMA_VERSION) return;
    if (stored !== null) {
      localStorage.removeItem(LS_EVENTS_KEY);
      localStorage.removeItem(LS_CURSOR_KEY);
      localStorage.removeItem("pulserank_feed_cover_v1");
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

// ── The watched contracts, read together ─────────────────────────────────────

/** Current stream, task contract and every legacy stream, in one pool read by a single request per range. */
export function poolAddresses(): `0x${string}`[] {
  const seen = new Set<string>();
  const out: `0x${string}`[] = [];
  for (const a of [STREAM_ADDR, TASK_ADDR, ...LEGACY_STREAMS.map(l => l.address)]) {
    const k = a.toLowerCase();
    if (!seen.has(k)) { seen.add(k); out.push(a); }
  }
  return out;
}
/** Identifies the pool. Coverage and the snapshot only count while this is unchanged. */
export function poolSignature(): string { return poolAddresses().map(a => a.toLowerCase()).sort().join(","); }
export const POOL_FLOOR: bigint = [STREAM_DEPLOY_BLOCK, TASK_DEPLOY_BLOCK, ...LEGACY_STREAMS.map(l => l.fromBlock)]
  .reduce((m, b) => (b < m ? b : m));
const POOL_EVENTS_ABI = [...STREAM_EVENTS_ABI, ...TASK_EVENTS_ABI] as const;

// ── Coverage: the one block range that has been read completely ──────────────

export interface Range { from: bigint; to: bigint }
const LS_COVER_KEY = "pulserank_feed_cover_v2";

export function loadCoverage(): Range | null {
  ensureSchema();
  try {
    const raw = localStorage.getItem(LS_COVER_KEY);
    if (!raw) return null;
    const c = JSON.parse(raw) as { from: string; to: string; set: string };
    if (c.set !== poolSignature()) return null; // the contract list changed: start again from the snapshot
    return { from: BigInt(c.from), to: BigInt(c.to) };
  } catch { return null; }
}
function saveCoverage(r: Range) {
  try { localStorage.setItem(LS_COVER_KEY, JSON.stringify({ from: r.from.toString(), to: r.to.toString(), set: poolSignature() })); }
  catch { /* ignore */ }
}

// ── Snapshot: history up to a block, shipped with the app ────────────────────

export interface FeedSnapshot {
  version: 1;
  generatedAt: string;
  addresses: string[];
  fromBlock: string;
  toBlock: string;
  events: (Omit<FeedEvent, "blockNumber"> & { blockNumber: string })[];
}

/** Returns the snapshot only if it is well formed and was made for exactly the current contract list. */
export function validateSnapshot(raw: unknown): FeedSnapshot | null {
  try {
    const s = raw as FeedSnapshot;
    if (!s || s.version !== 1 || !Array.isArray(s.events) || !Array.isArray(s.addresses)) return null;
    if (s.addresses.map(a => a.toLowerCase()).sort().join(",") !== poolSignature()) return null;
    if (BigInt(s.fromBlock) > BigInt(s.toBlock)) return null;
    for (const e of s.events) {
      if (typeof e.id !== "string" || !e.id.includes("-0x") || typeof e.blockNumber !== "string") return null;
    }
    return s;
  } catch { return null; }
}

/**
 * First visit (nothing read yet): put the snapshot's events in the cache and mark its block range as read.
 * Returns the coverage in force afterwards (null when there is no usable snapshot and nothing was read before).
 */
export function seedFromSnapshot(raw: unknown = snapshotJson): Range | null {
  const existing = loadCoverage();
  if (existing) return existing;
  const snap = validateSnapshot(raw);
  if (!snap) return null;
  const events: FeedEvent[] = snap.events.map(e => ({ ...e, blockNumber: BigInt(e.blockNumber) }));
  saveCachedEvents(events);
  const cov = { from: BigInt(snap.fromBlock), to: BigInt(snap.toBlock) };
  saveCoverage(cov);
  return cov;
}

// ── Turning logs into feed events ────────────────────────────────────────────

export type Raw = { name: string; args: Record<string, unknown>; tx: string; idx: number; block: bigint };
function big(v: unknown): string { return typeof v === "bigint" ? v.toString() : "?"; }

export function toFeedEvent(r: Raw, tsOf: (b: bigint) => number): FeedEvent | null {
  const ts = tsOf(r.block);
  const base = { blockNumber: r.block, logIndex: r.idx, ts };
  const sid = big(r.args.streamId);
  switch (r.name) {
    case "HeartbeatSent":
      return { ...base, id: `hb-${r.tx}-${r.idx}`, kind: "heartbeat", positive: true,
        label: `Heartbeat OK — Stream #${sid}`, detail: `Missed: ${big(r.args.missedHeartbeats)}`,
        ts: typeof r.args.timestamp === "bigint" ? Number(r.args.timestamp) * 1000 : ts };
    case "StreamActivated":
      return { ...base, id: `sa-${r.tx}-${r.idx}`, kind: "task", positive: true, label: `Stream #${sid} Activated`, detail: "Agent accepted stream" };
    case "StreamProposed":
      return { ...base, id: `sp-${r.tx}-${r.idx}`, kind: "task", positive: true, label: `Stream #${sid} Proposed`,
        detail: typeof r.args.agent === "string" ? `Agent ${shortAddr(r.args.agent)}` : "New stream" };
    case "StreamCompleted":
      return { ...base, id: `sc-${r.tx}-${r.idx}`, kind: "completed", positive: true, label: `Stream #${sid} Completed`, detail: "All funds settled" };
    case "StreamReclaimed":
      return { ...base, id: `sr-${r.tx}-${r.idx}`, kind: "reclaimed", positive: false, label: `Stream #${sid} Reclaimed`,
        detail: typeof r.args.keeper === "string" ? `Keeper: ${shortAddr(r.args.keeper)}` : "Reclaimed" };
    case "TaskCreated":
      return { ...base, id: `tc-${r.tx}-${r.idx}`, kind: "task", positive: true, label: `Task #${big(r.args.taskId)} Created`,
        detail: typeof r.args.agent === "string" ? `Agent ${shortAddr(r.args.agent)}` : "New task" };
    default: return null;
  }
}

export type DecodedLog = {
  eventName: string; args: unknown; blockNumber: bigint | null; transactionHash: string | null; logIndex: number | null;
};
export function toRaws(logs: DecodedLog[]): Raw[] {
  return logs.flatMap(l =>
    l.blockNumber === null || l.transactionHash === null || l.logIndex === null
      ? []
      : [{ name: l.eventName, args: (l.args ?? {}) as Record<string, unknown>, tx: l.transactionHash, idx: l.logIndex, block: l.blockNumber }]);
}

type ScanClient = NonNullable<ReturnType<typeof usePublicClient>>;
const blockTimeCache = new Map<bigint, number>();
/** Real block times for the events' blocks (a handful of requests: only blocks that hold an event). */
export async function resolveBlockTimes(client: Pick<ScanClient, "getBlock">, blocks: bigint[]) {
  const need = [...new Set(blocks)].filter(b => !blockTimeCache.has(b));
  for (let i = 0; i < need.length; i += 6) {
    await Promise.all(need.slice(i, i + 6).map(async b => {
      try {
        const blk = await client.getBlock({ blockNumber: b });
        blockTimeCache.set(b, Number(blk.timestamp) * 1000);
      } catch { /* the estimate is used instead */ }
    }));
  }
}
export const blockTimeOf = (b: bigint, latest: bigint, latestTs: number): number =>
  blockTimeCache.get(b) ?? latestTs - Number(latest - b) / BLOCKS_PER_SEC * 1000;

/** The shared one-request-per-range read used by the scanner, the live poller and the snapshot script. */
export function getPoolLogs(client: Pick<ScanClient, "getLogs">, from: bigint, to: bigint): Promise<DecodedLog[]> {
  return client.getLogs({ address: poolAddresses(), events: POOL_EVENTS_ABI as never, fromBlock: from, toBlock: to });
}

// ── Scanning ─────────────────────────────────────────────────────────────────

/** The public Arc RPC rejects ranges over 10,000 blocks, so stay below that everywhere. */
export const SPAN = 9_000n;
const MIN_SPAN = 500n;
/** About 2 blocks per second (measured on Arc Mainnet). Used only to date an event whose block time is unknown. */
export const BLOCKS_PER_SEC = 2.0;
/** About 7 days: when a visit is far behind, the newest part of this window is read first. */
const RECENT_BLOCKS = 1_200_000n;
/** Older history (when there is no snapshot) is filled in the background, this many ranges per visit. */
const BACKFILL_CHUNKS = 40;
const PARALLEL = 3;

export type ScanPhase = "recent" | "backfill" | "done" | "retrying";
export interface ScanProgress {
  phase: ScanPhase;
  /** Oldest block read so far (null before anything is read). */
  coveredFrom: bigint | null;
  latest: bigint | null;
  /** Approximate days of history loaded. */
  daysLoaded: number | null;
  /** True once everything back to the first deployment has been read. */
  complete: boolean;
}

type Listener = (events: FeedEvent[], progress: ScanProgress) => void;
const listeners = new Set<Listener>();
let lastProgress: ScanProgress = { phase: "recent", coveredFrom: null, latest: null, daysLoaded: null, complete: false };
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

/** The RPC said "slow down" (429, "rate limit exceeded", JSON-RPC -32005), as opposed to a range it cannot serve. */
export function isRateLimited(e: unknown): boolean {
  const text = (v: unknown): string => (typeof v === "string" || typeof v === "number" ? String(v) : "");
  const parts: string[] = [];
  for (let x: unknown = e, d = 0; x && d < 5; d++) {
    const o = x as { message?: unknown; shortMessage?: unknown; status?: unknown; code?: unknown; cause?: unknown };
    parts.push(text(o.message), text(o.shortMessage), text(o.status), text(o.code));
    x = o.cause;
  }
  return /rate.?limit|too many requests|\b429\b|-32005/i.test(parts.join(" "));
}

/**
 * One range with retries. A rate limit is waited out with the SAME range (splitting it would only mean more
 * requests, which is what made the limit worse). Any other failure halves the range on the side AWAY from the
 * walking direction, so whatever is read stays adjacent to what was already covered.
 */
async function fetchWithBackoff<L>(
  fetchRange: (from: bigint, to: bigint) => Promise<L[]>,
  from: bigint, to: bigint, dir: "down" | "up", pauseMs = 500,
): Promise<{ logs: L[]; from: bigint; to: bigint } | null> {
  let lo = from, hi = to;
  for (let attempt = 1; attempt <= 6; attempt++) {
    try {
      return { logs: await fetchRange(lo, hi), from: lo, to: hi };
    } catch (e) {
      const limited = isRateLimited(e);
      await new Promise(r => setTimeout(r, pauseMs * attempt * (limited ? 3 : 1)));
      const span = hi - lo + 1n;
      if (!limited && attempt % 2 === 0 && span > MIN_SPAN) {
        if (dir === "down") lo = hi - span / 2n + 1n;
        else hi = lo + span / 2n - 1n;
      }
    }
  }
  return null;
}

export interface ScanOptions {
  /** Read all history back to the first deployment (used by the snapshot script). */
  fullHistory?: boolean;
  /** Called with every batch of events (the snapshot script collects them here). */
  onBatch?: (events: FeedEvent[]) => void;
  /** Wait between retries in ms (tests use 0). */
  retryPauseMs?: number;
  /** Wait after every round of requests in ms, to stay under an RPC's rate limit (the snapshot script uses it). */
  roundPauseMs?: number;
  /** Ranges read at the same time (default 3; the snapshot script uses 1 so the public RPC never has to say no). */
  parallel?: number;
  /** Test hook: the snapshot to start from. Leave out to use the one shipped with the app; null means none. */
  snapshot?: unknown;
}

/** Walks the pool from `start` towards `limit`; "down" is newest first. Returns false if the RPC keeps failing. */
async function walk(
  client: ScanClient, cov: { r: Range | null }, latest: bigint, latestTs: number,
  dir: "down" | "up", start: bigint, limit: bigint, maxChunks: number, opts: ScanOptions,
): Promise<boolean> {
  let cursor = start;
  let chunks = 0;
  const fetchRange = (from: bigint, to: bigint) => getPoolLogs(client, from, to);
  const more = () => (dir === "down" ? cursor >= limit : cursor <= limit);
  while (chunks < maxChunks && more()) {
    await whileVisible();
    const ranges: Range[] = [];
    let c = cursor;
    for (let k = 0; k < (opts.parallel ?? PARALLEL) && (dir === "down" ? c >= limit : c <= limit); k++) {
      if (dir === "down") {
        const from = c - SPAN + 1n > limit ? c - SPAN + 1n : limit;
        ranges.push({ from, to: c }); c = from - 1n;
      } else {
        const to = c + SPAN - 1n < limit ? c + SPAN - 1n : limit;
        ranges.push({ from: c, to }); c = to + 1n;
      }
    }
    const results = await Promise.all(ranges.map(r => fetchWithBackoff(fetchRange, r.from, r.to, dir, opts.retryPauseMs ?? 500)));

    // Keep only the contiguous successful prefix (in walking order); a shortened range ends the prefix.
    const ok: { from: bigint; to: bigint; logs: DecodedLog[] }[] = [];
    for (let k = 0; k < results.length; k++) {
      const res = results[k];
      if (!res) break;
      ok.push({ from: res.from, to: res.to, logs: res.logs });
      if (res.from !== ranges[k].from || res.to !== ranges[k].to) break;
    }
    if (ok.length === 0) return false; // the RPC keeps failing: stop here, nothing is skipped

    const raws = ok.flatMap(o => toRaws(o.logs));
    await resolveBlockTimes(client, raws.map(r => r.block));
    const events = raws.flatMap(r => { const e = toFeedEvent(r, b => blockTimeOf(b, latest, latestTs)); return e ? [e] : []; });
    saveCachedEvents(events);
    opts.onBatch?.(events);
    if (opts.roundPauseMs) await new Promise(r => setTimeout(r, opts.roundPauseMs));

    const lo = ok.reduce((m, o) => (o.from < m ? o.from : m), ok[0].from);
    const hi = ok.reduce((m, o) => (o.to > m ? o.to : m), ok[0].to);
    const prev = cov.r;
    cov.r = prev ? { from: lo < prev.from ? lo : prev.from, to: hi > prev.to ? hi : prev.to } : { from: lo, to: hi };
    saveCoverage(cov.r);

    cursor = dir === "down" ? lo - 1n : hi + 1n;
    chunks += ok.length;
    emit(events, { coveredFrom: cov.r.from, latest, daysLoaded: Number(latest - cov.r.from) / BLOCKS_PER_SEC / 86_400, complete: cov.r.from <= POOL_FLOOR });
  }
  return true;
}

async function doScan(client: ScanClient, opts: ScanOptions): Promise<void> {
  emit([], { phase: "recent" });
  const latest = await client.getBlockNumber();
  let latestTs = Date.now();
  try { latestTs = Number((await client.getBlock({ blockNumber: latest })).timestamp) * 1000; } catch { /* use now */ }

  const cov = { r: seedFromSnapshot("snapshot" in opts ? opts.snapshot : undefined) };
  // What is already known (the shipped history snapshot and earlier visits) goes to the screen at once: a first
  // visit used to show an empty feed until the newest blocks were read, which on a busy RPC can take a while.
  if (cov.r) emit(loadCachedEvents(), { coveredFrom: cov.r.from, latest, daysLoaded: Number(latest - cov.r.from) / BLOCKS_PER_SEC / 86_400, complete: cov.r.from <= POOL_FLOOR });

  // 1. Blocks after what was read before (newest data first), or the recent window on a very first visit.
  const windowStart = opts.fullHistory || latest - RECENT_BLOCKS < POOL_FLOOR ? POOL_FLOOR : latest - RECENT_BLOCKS;
  let ok = true;
  if (!cov.r) {
    ok = await walk(client, cov, latest, latestTs, "down", latest, windowStart, Infinity, opts);
  } else if (cov.r.to < latest) {
    ok = await walk(client, cov, latest, latestTs, "up", cov.r.to + 1n, latest, Infinity, opts);
  }
  if (!ok) { emit([], { phase: "retrying" }); return; }

  // 2. Older history, a limited number of ranges per visit (all of it for the snapshot script).
  const from = cov.r ? cov.r.from : latest;
  if (from > POOL_FLOOR) {
    emit([], { phase: "backfill" });
    const target = opts.fullHistory ? Infinity : BACKFILL_CHUNKS;
    ok = await walk(client, cov, latest, latestTs, "down", from - 1n, POOL_FLOOR, target, opts);
    if (!ok) { emit([], { phase: "retrying" }); return; }
  }
  // The pass is over: nothing is "loading" any more. `complete` says whether the whole history is covered.
  emit([], { phase: "done", complete: !!cov.r && cov.r.from <= POOL_FLOOR });
}

let inflight: Promise<void> | null = null;
/** Shared across every ActivityFeed instance so tabs never double-scan. Results arrive through subscribeScan. */
export function runFeedScan(client: ScanClient, opts: ScanOptions = {}): Promise<void> {
  if (!inflight) {
    inflight = doScan(client, opts).catch(() => { emit([], { phase: "retrying" }); }).finally(() => { inflight = null; });
  }
  return inflight;
}
