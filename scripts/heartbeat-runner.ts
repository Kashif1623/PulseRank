#!/usr/bin/env bun
/**
 * PulseRank heartbeat runner.
 *
 * Keeps an agent's streams alive on Arc Mainnet: it sends sendHeartbeat() as soon as each stream's
 * interval has passed, never early, and (optionally) accepts proposed streams and settles + claims
 * finished ones.
 *
 *   bun run runner                         # run forever with the key in .env
 *   bun run runner --once                  # one pass, good for cron
 *   bun run runner --dry-run               # show what it would do, send nothing
 *   bun run runner --agent 0x...           # read-only status of any agent (no key needed)
 *   bun run runner --auto-accept --auto-settle
 *
 * Environment (read from .env by bun, never printed):
 *   AGENT_PRIVATE_KEY            the agent wallet key. Use a DEDICATED wallet holding only a little USDC for gas.
 *   VITE_ALCHEMY_ARC_MAINNET_URL optional, used as the primary RPC (falls back to the public Arc RPC)
 *   RUNNER_ALERT_WEBHOOK         optional, a Discord/Slack/Telegram-compatible URL that receives {"content": "..."}
 */
import {
  createPublicClient, createWalletClient, defineChain, encodeFunctionData, fallback, formatUnits, http, parseAbi, isAddress,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import contractsJson from "../src/contracts.json";
import { DEFAULT_MODE_TIMING, formatSecs, heartbeatStatus, type HeartbeatTiming } from "../src/core/heartbeat";

const STREAM = contractsJson.contracts.PulseStreamV2.address as `0x${string}`;
const SCORE = contractsJson.contracts.PulseScoreV2.address as `0x${string}`;
const PUBLIC_RPC = "https://rpc.mainnet.arc.io";
const SAFETY_SECS = 2;          // wait this long past the earliest allowed time so a heartbeat is never "too early"
const LOW_GAS_USDC = 0.02;      // warn below this much native USDC (gas)

const arc = defineChain({
  id: 5042, name: "Arc", nativeCurrency: { name: "USD Coin", symbol: "USDC", decimals: 18 },
  rpcUrls: { default: { http: [PUBLIC_RPC] } },
});

const abi = parseAbi([
  "function agentStreams(address, uint256) view returns (uint256)",
  "function getStream(uint256) view returns ((address funder, address agent, uint256 totalAmount, uint256 durationSecs, uint256 ratePerSecX18, uint256 startTime, uint256 lastHeartbeat, uint256 earnedAmount, uint256 pausedAt, uint256 pausedDuration, uint256 missedHeartbeats, uint256 lastMissCheckpoint, uint256 taskId, uint8 mode, uint8 status))",
  "function getModeConfig(uint8) view returns (uint256 heartbeatInterval, uint256 gracePeriod)",
  "function pendingPayouts(address) view returns (uint256)",
  "function sendHeartbeat(uint256)",
  "function acceptStream(uint256)",
  "function settleStream(uint256)",
  "function claimPayout()",
]);
const scoreAbi = parseAbi(["function getStats(address) view returns (uint256 score, string tier, uint256 success, uint256 failed, uint256 against, uint256 won)"]);

// ── CLI / env ────────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
const flag = (n: string) => args.includes(`--${n}`);
const opt = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const readOnlyAgent = opt("agent");
const dryRun = flag("dry-run") || !!readOnlyAgent;
const once = flag("once");
const autoAccept = flag("auto-accept");
const autoSettle = flag("auto-settle");
const pollSecs = Math.max(5, Number(opt("poll") ?? 15));

const log = (msg: string) => console.log(`[${new Date().toISOString().replace("T", " ").slice(0, 19)}Z] ${msg}`);

const rawKey = (process.env.AGENT_PRIVATE_KEY ?? "").trim();
const key = (rawKey.startsWith("0x") ? rawKey : `0x${rawKey}`) as Hex;
const account = !readOnlyAgent && /^0x[0-9a-fA-F]{64}$/.test(key) ? privateKeyToAccount(key) : undefined;
if (!account && !readOnlyAgent) {
  console.error("Set AGENT_PRIVATE_KEY in .env (a dedicated agent wallet), or pass --agent 0x... for a read-only status.");
  process.exit(1);
}
const agent = (readOnlyAgent ?? account!.address) as `0x${string}`;
if (!isAddress(agent)) { console.error("Invalid agent address."); process.exit(1); }

const alchemy = (process.env.VITE_ALCHEMY_ARC_MAINNET_URL ?? "").trim().replace(/^["']|["']$/g, "");
const transport = alchemy.startsWith("https://")
  ? fallback([http(alchemy, { timeout: 8_000, retryCount: 1 }), http(PUBLIC_RPC, { timeout: 15_000, retryCount: 3 })], { rank: false })
  : http(PUBLIC_RPC, { timeout: 15_000, retryCount: 3 });
const pub = createPublicClient({ chain: arc, transport });
const wallet = account ? createWalletClient({ account, chain: arc, transport }) : undefined;

// ── Alerts (rate limited) ────────────────────────────────────────────────────
const lastAlert = new Map<string, number>();
async function alert(kind: string, text: string) {
  log(`ALERT ${text}`);
  const url = (process.env.RUNNER_ALERT_WEBHOOK ?? "").trim();
  if (!url || Date.now() - (lastAlert.get(kind) ?? 0) < 10 * 60_000) return;
  lastAlert.set(kind, Date.now());
  try { await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ content: `PulseRank runner: ${text}` }) }); } catch { /* alert is best effort */ }
}

// ── Chain helpers ────────────────────────────────────────────────────────────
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

async function agentStreamIds(): Promise<bigint[]> {
  const ids: bigint[] = [];
  for (let i = 0n; i < 500n; i++) {
    try { ids.push(await pub.readContract({ address: STREAM, abi, functionName: "agentStreams", args: [agent, i] })); }
    catch { break; } // index out of range: no more streams
  }
  return ids;
}

async function send(fn: "sendHeartbeat" | "acceptStream" | "settleStream" | "claimPayout", id?: bigint): Promise<boolean> {
  try {
    const data = fn === "claimPayout"
      ? encodeFunctionData({ abi, functionName: "claimPayout" })
      : encodeFunctionData({ abi, functionName: fn, args: [id!] });
    await pub.call({ account: agent, to: STREAM, data }); // simulate first: a revert is thrown here, nothing is sent
    if (dryRun || !wallet) { log(`  [dry-run] would send ${fn}${id !== undefined ? `(${id})` : ""}`); return true; }
    const hash = await wallet.sendTransaction({ to: STREAM, data });
    log(`  ${fn}${id !== undefined ? `(${id})` : ""} sent: ${hash}`);
    const receipt = await pub.waitForTransactionReceipt({ hash, timeout: 90_000 });
    if (receipt.status !== "success") throw new Error("reverted on-chain");
    log(`  ${fn} confirmed in block ${receipt.blockNumber}`);
    return true;
  } catch (e) {
    const msg = ((e as { shortMessage?: string }).shortMessage ?? (e as Error).message ?? "").split("\n")[0].slice(0, 160);
    if (/HeartbeatTooEarly/i.test(msg)) { log(`  ${fn}(${id}) skipped: too early, will retry`); return false; }
    await alert(`${fn}-${id}`, `${fn}${id !== undefined ? `(${id})` : ""} failed: ${msg}`);
    return false;
  }
}

// ── One pass over all of the agent's streams. Returns seconds until the next useful wake-up. ──
async function tick(): Promise<number> {
  const block = await pub.getBlock();
  const now = Number(block.timestamp); // chain time, not the local clock
  const ids = await agentStreamIds();
  let wake = pollSecs;
  const counts = { proposed: 0, active: 0, paused: 0, finished: 0 };

  for (const id of ids) {
    const s = await pub.readContract({ address: STREAM, abi, functionName: "getStream", args: [id] });
    const status = Number(s.status);
    if (status === 0) counts.proposed++; else if (status === 1) counts.active++; else if (status === 2) counts.paused++; else counts.finished++;
    if (status === 0 && autoAccept) { log(`stream #${id} is proposed (${formatUnits(s.totalAmount, 6)} USDC): accepting`); await send("acceptStream", id); continue; }
    if (status === 0) { log(`stream #${id} is proposed: waiting for acceptance (use --auto-accept or accept in the app)`); continue; }
    if (status === 2) { log(`stream #${id} is paused by the funder`); continue; }
    if (status !== 1) continue; // finished streams need nothing from the runner

    const t = await timingFor(Number(s.mode));
    const start = Number(s.startTime), last = Number(s.lastHeartbeat);
    const end = start + Number(s.durationSecs) + Number(s.pausedDuration);

    if (now >= end) {
      if (autoSettle) { log(`stream #${id} finished: settling and claiming`); if (await send("settleStream", id)) await send("claimPayout"); }
      else log(`stream #${id} finished: settle and claim in the app, or run with --auto-settle`);
      continue;
    }

    const h = heartbeatStatus(now, last, t);
    if (h.risk === "timedout") await alert(`late-${id}`, `stream #${id} is past its timeout window; sending a rescue heartbeat now`);
    if (h.canSendNow && now >= last + t.interval + SAFETY_SECS) {
      log(`stream #${id}: heartbeat due (${h.risk}): sending`);
      if (await send("sendHeartbeat", id)) {
        const [score, tier] = await pub.readContract({ address: SCORE, abi: scoreAbi, functionName: "getStats", args: [agent] });
        log(`  score ${score}/1000 (${tier})`);
        wake = Math.min(wake, t.interval);
      }
    } else {
      const due = h.secsToDue + SAFETY_SECS;
      log(`stream #${id}: ${h.risk}, next heartbeat in ${formatSecs(due)}, timeout in ${formatSecs(h.secsToDeadline)}`);
      wake = Math.min(wake, due);
    }
  }

  const gas = Number(formatUnits(await pub.getBalance({ address: agent }), 18));
  if (gas < LOW_GAS_USDC) await alert("low-gas", `agent wallet is low on gas (${gas.toFixed(4)} USDC). Top it up so heartbeats keep landing.`);
  if (ids.length === 0) log("no streams assigned to this agent yet");
  else log(`${ids.length} stream(s): ${counts.active} active, ${counts.proposed} proposed, ${counts.paused} paused, ${counts.finished} finished`);
  return Math.max(1, wake);
}

// ── Main loop ────────────────────────────────────────────────────────────────
log(`PulseRank heartbeat runner for ${agent}${dryRun ? " (read-only / dry-run)" : ""}`);
log(`stream contract ${STREAM} on Arc Mainnet (5042), RPC: ${alchemy.startsWith("https://") ? "Alchemy primary + Arc fallback" : "public Arc endpoint"}`);
for (;;) {
  let wait = pollSecs;
  try { wait = await tick(); } catch (e) { await alert("tick", `check failed: ${((e as Error).message ?? "").split("\n")[0].slice(0, 160)}`); }
  if (once) break;
  await new Promise(r => setTimeout(r, wait * 1000));
}
