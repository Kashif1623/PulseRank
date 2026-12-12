#!/usr/bin/env bun
/**
 * PulseRank Sentinel (keeper + monitor) for PulseStreamV2 on Arc Mainnet.
 *
 * - Monitor: reads the newest streams, classifies every running stream (ok / warn / critical / timed out),
 *   alerts when a stream becomes "at risk", and can write a public JSON status file.
 * - Keeper: when a stream is past interval + grace + rescue delay, it simulates and sends cancelTimedOutStream().
 *   The contract pays the caller nothing in v2.3, so the keeper pays gas. The rescue delay exists because the
 *   contract still accepts a late heartbeat until someone actually ends the stream.
 *
 *   bun run sentinel --once --dry-run        # one read-only pass
 *   bun run sentinel                          # run forever (needs SENTINEL_PRIVATE_KEY to reclaim, otherwise monitor only)
 *   bun run sentinel --watch 0xAgent          # only streams of one agent
 *   bun run sentinel --rescue-delay 120 --scan 300 --poll 30 --status-file public/status.json
 *
 * Environment (read from .env by bun, never printed):
 *   SENTINEL_PRIVATE_KEY   key of a dedicated keeper wallet that holds a little USDC for gas. Optional: without it, monitor only.
 *   SENTINEL_ALERT_WEBHOOK optional Discord/Slack-style URL that receives {"content": "..."} (falls back to RUNNER_ALERT_WEBHOOK)
 *   VITE_ALCHEMY_ARC_MAINNET_URL optional primary RPC (falls back to the public Arc RPC)
 */
import { writeFileSync } from "node:fs";
import {
  createPublicClient, createWalletClient, defineChain, encodeFunctionData, fallback, formatUnits, http, isAddress, parseAbi, type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import contractsJson from "../src/contracts.json";
import { DEFAULT_MODE_TIMING, formatSecs, heartbeatStatus, type HeartbeatTiming } from "../src/core/heartbeat";

const STREAM = contractsJson.contracts.PulseStreamV2.address as `0x${string}`;
const PUBLIC_RPC = "https://rpc.mainnet.arc.io";
const LOW_GAS_USDC = 0.02;

const arc = defineChain({
  id: 5042, name: "Arc", nativeCurrency: { name: "USD Coin", symbol: "USDC", decimals: 18 },
  rpcUrls: { default: { http: [PUBLIC_RPC] } },
});
const abi = parseAbi([
  "function nextStreamId() view returns (uint256)",
  "function getModeConfig(uint8) view returns (uint256 heartbeatInterval, uint256 gracePeriod)",
  "function isTimedOut(uint256) view returns (bool)",
  "function cancelTimedOutStream(uint256)",
  "function getStream(uint256) view returns ((address funder, address agent, uint256 totalAmount, uint256 durationSecs, uint256 ratePerSecX18, uint256 startTime, uint256 lastHeartbeat, uint256 earnedAmount, uint256 pausedAt, uint256 pausedDuration, uint256 missedHeartbeats, uint256 lastMissCheckpoint, uint256 taskId, uint8 mode, uint8 status))",
]);

// ── Options ──────────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
const flag = (n: string) => args.includes(`--${n}`);
const opt = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const once = flag("once");
const dryRunFlag = flag("dry-run");
const scan = Math.max(1, Number(opt("scan") ?? 200));
const pollSecs = Math.max(10, Number(opt("poll") ?? 30));
const rescueDelay = Math.max(0, Number(opt("rescue-delay") ?? 60));
const statusFile = opt("status-file");
const watch = opt("watch")?.toLowerCase();
if (watch && !isAddress(watch)) { console.error("--watch needs a valid agent address."); process.exit(1); }

const log = (m: string) => console.log(`[${new Date().toISOString().replace("T", " ").slice(0, 19)}Z] ${m}`);

const rawKey = (process.env.SENTINEL_PRIVATE_KEY ?? "").trim();
const key = (rawKey.startsWith("0x") ? rawKey : `0x${rawKey}`) as Hex;
const account = /^0x[0-9a-fA-F]{64}$/.test(key) ? privateKeyToAccount(key) : undefined;
const dryRun = dryRunFlag || !account;

const alchemy = (process.env.VITE_ALCHEMY_ARC_MAINNET_URL ?? "").trim().replace(/^["']|["']$/g, "");
const transport = alchemy.startsWith("https://")
  ? fallback([http(alchemy, { timeout: 8_000, retryCount: 1 }), http(PUBLIC_RPC, { timeout: 15_000, retryCount: 3 })], { rank: false })
  : http(PUBLIC_RPC, { timeout: 15_000, retryCount: 3 });
const pub = createPublicClient({ chain: arc, transport });
const wallet = account ? createWalletClient({ account, chain: arc, transport }) : undefined;

const lastAlert = new Map<string, number>();
async function alert(kind: string, text: string) {
  log(`ALERT ${text}`);
  const url = (process.env.SENTINEL_ALERT_WEBHOOK ?? process.env.RUNNER_ALERT_WEBHOOK ?? "").trim();
  if (!url || Date.now() - (lastAlert.get(kind) ?? 0) < 10 * 60_000) return;
  lastAlert.set(kind, Date.now());
  try { await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ content: `PulseRank Sentinel: ${text}` }) }); } catch { /* best effort */ }
}

const timingCache = new Map<number, HeartbeatTiming>();
async function timingFor(mode: number): Promise<HeartbeatTiming> {
  const hit = timingCache.get(mode);
  if (hit) return hit;
  try {
    const [interval, grace] = await pub.readContract({ address: STREAM, abi, functionName: "getModeConfig", args: [mode] });
    const t = { interval: Number(interval), grace: Number(grace) };
    timingCache.set(mode, t);
    return t;
  } catch { return DEFAULT_MODE_TIMING[mode] ?? DEFAULT_MODE_TIMING[2]; }
}

interface Row { id: number; agent: string; funder: string; state: string; lastHeartbeat: number; secsToDeadline: number; reclaimed?: string }

async function reclaim(id: bigint): Promise<string | undefined> {
  const data = encodeFunctionData({ abi, functionName: "cancelTimedOutStream", args: [id] });
  try {
    await pub.call({ account: account?.address, to: STREAM, data }); // a revert is thrown here and nothing is sent
    if (dryRun || !wallet) { log(`  [dry-run] would reclaim stream #${id}`); return "dry-run"; }
    const hash = await wallet.sendTransaction({ to: STREAM, data });
    log(`  reclaim #${id} sent: ${hash}`);
    const rcpt = await pub.waitForTransactionReceipt({ hash, timeout: 90_000 });
    if (rcpt.status !== "success") throw new Error("reverted on-chain");
    log(`  reclaim #${id} confirmed in block ${rcpt.blockNumber}`);
    return hash;
  } catch (e) {
    const msg = ((e as { shortMessage?: string }).shortMessage ?? (e as Error).message ?? "").split("\n")[0].slice(0, 160);
    log(`  reclaim #${id} not sent: ${msg}`); // usually: the agent sent a rescue heartbeat first, or someone else reclaimed
    return undefined;
  }
}

async function tick(): Promise<number> {
  const next = Number(await pub.readContract({ address: STREAM, abi, functionName: "nextStreamId" }));
  const first = Math.max(1, next - scan);
  const now = Number((await pub.getBlock()).timestamp);
  const rows: Row[] = [];
  let wake = pollSecs;

  for (let id = next - 1; id >= first; id--) {
    const s = await pub.readContract({ address: STREAM, abi, functionName: "getStream", args: [BigInt(id)] });
    if (Number(s.status) !== 1) continue; // only running streams need watching
    if (watch && s.agent.toLowerCase() !== watch) continue;
    const t = await timingFor(Number(s.mode));
    const last = Number(s.lastHeartbeat);
    const h = heartbeatStatus(now, last, t);
    const row: Row = { id, agent: s.agent, funder: s.funder, state: h.risk, lastHeartbeat: last, secsToDeadline: h.secsToDeadline };

    if (h.risk === "critical") await alert(`risk-${id}`, `stream #${id} (agent ${s.agent}) is at risk: ${formatSecs(h.secsToDeadline)} until anyone can end it`);
    if (h.risk === "timedout") {
      const over = now - (last + t.interval + t.grace);
      if (over >= rescueDelay) {
        log(`stream #${id}: timed out ${formatSecs(over)} ago (rescue delay ${rescueDelay}s passed): reclaiming`);
        const timedOut = await pub.readContract({ address: STREAM, abi, functionName: "isTimedOut", args: [BigInt(id)] }).catch(() => true);
        if (timedOut) row.reclaimed = await reclaim(BigInt(id));
      } else {
        log(`stream #${id}: timed out ${formatSecs(over)} ago, waiting ${formatSecs(rescueDelay - over)} for a rescue heartbeat`);
        wake = Math.min(wake, Math.max(1, rescueDelay - over));
      }
    } else wake = Math.min(wake, Math.max(5, h.secsToDeadline));
    rows.push(row);
  }

  const by = (s: string) => rows.filter(r => r.state === s).length;
  log(`checked streams #${first}-#${next - 1}: ${rows.length} running (ok ${by("ok")}, warn ${by("warn")}, critical ${by("critical")}, timed out ${by("timedout")})`);
  if (account) {
    const gas = Number(formatUnits(await pub.getBalance({ address: account.address }), 18));
    if (gas < LOW_GAS_USDC) await alert("low-gas", `keeper wallet is low on gas (${gas.toFixed(4)} USDC)`);
  }
  if (statusFile) writeFileSync(statusFile, JSON.stringify({ updatedAt: new Date().toISOString(), chainId: 5042, stream: STREAM, running: rows }, null, 2));
  return wake;
}

log(`PulseRank Sentinel ${account ? `keeper ${account.address}` : "(monitor only, no SENTINEL_PRIVATE_KEY)"}${dryRun ? " [dry-run: nothing is sent]" : ""}`);
log(`stream contract ${STREAM} on Arc Mainnet (5042), rescue delay ${rescueDelay}s, RPC: ${alchemy.startsWith("https://") ? "Alchemy primary + Arc fallback" : "public Arc endpoint"}`);
for (;;) {
  let wait = pollSecs;
  try { wait = await tick(); } catch (e) { await alert("tick", `check failed: ${((e as Error).message ?? "").split("\n")[0].slice(0, 160)}`); }
  if (once) break;
  await new Promise(r => setTimeout(r, wait * 1000));
}
