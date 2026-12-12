#!/usr/bin/env bun
/**
 * PulseRank owner operations for PulseStreamV2: treasury change (2-day timelock) and ownership handover
 * (two-step), with a read-only status view that needs no key.
 *
 *   bun run owner-ops status
 *   bun run owner-ops propose-treasury 0xNewTreasury --yes
 *   bun run owner-ops commit-treasury --yes             (only after the timelock has passed)
 *   bun run owner-ops transfer-ownership 0xNewOwner --yes   (step 1, run by the current owner)
 *   bun run owner-ops accept-ownership --yes                (step 2, run by the NEW owner's key)
 *
 * NOTE: this script signs with a raw private key. The live PulseRank contracts are owned by a Circle developer-controlled
 * wallet, so use scripts/owner-ops-circle.ts for them. This one is for an owner key you hold yourself.
 *
 * Write commands print what they would do and stop unless --yes is given. Each one is simulated first.
 *
 * Environment (read from .env by bun, never printed):
 *   OWNER_PRIVATE_KEY   the key of the wallet that is allowed to run the command. Never VITE_-prefixed, never committed.
 *   VITE_ALCHEMY_ARC_MAINNET_URL   optional primary RPC (falls back to the public Arc RPC)
 *
 * WARNING: these are Arc Mainnet transactions. They use real funds and cannot be undone. Review every
 * address, test the same flow on a fork first, and prefer a multisig as the owner.
 */
import {
  createPublicClient, createWalletClient, defineChain, encodeFunctionData, fallback, http, isAddress, parseAbi, type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import contractsJson from "../src/contracts.json";
import { formatSecs } from "../src/core/heartbeat";

const STREAM = contractsJson.contracts.PulseStreamV2.address as `0x${string}`;
const PUBLIC_RPC = "https://rpc.mainnet.arc.io";
const ZERO = "0x0000000000000000000000000000000000000000";

const arc = defineChain({
  id: 5042, name: "Arc", nativeCurrency: { name: "USD Coin", symbol: "USDC", decimals: 18 },
  rpcUrls: { default: { http: [PUBLIC_RPC] } },
});
const abi = parseAbi([
  "function owner() view returns (address)",
  "function pendingOwner() view returns (address)",
  "function treasury() view returns (address)",
  "function pendingTreasury() view returns (address)",
  "function pendingTreasuryEffectiveAt() view returns (uint256)",
  "function disputeContract() view returns (address)",
  "function getModeConfig(uint8) view returns (uint256 heartbeatInterval, uint256 gracePeriod)",
  "function proposeTreasury(address)",
  "function commitTreasury()",
  "function transferOwnership(address)",
  "function acceptOwnership()",
]);

const args = process.argv.slice(2);
const cmd = args[0];
const positional = args.slice(1).filter(a => !a.startsWith("--"));
const confirmed = args.includes("--yes");

const alchemy = (process.env.VITE_ALCHEMY_ARC_MAINNET_URL ?? "").trim().replace(/^["']|["']$/g, "");
const transport = alchemy.startsWith("https://")
  ? fallback([http(alchemy, { timeout: 8_000, retryCount: 1 }), http(PUBLIC_RPC, { timeout: 15_000, retryCount: 3 })], { rank: false })
  : http(PUBLIC_RPC, { timeout: 15_000, retryCount: 3 });
const pub = createPublicClient({ chain: arc, transport });
type ReadFn = "owner" | "pendingOwner" | "treasury" | "pendingTreasury" | "pendingTreasuryEffectiveAt" | "disputeContract" | "getModeConfig";
const read = <T>(fn: ReadFn, a: readonly [] | readonly [number] = []) =>
  pub.readContract({ address: STREAM, abi, functionName: fn, args: a }) as Promise<T>;

async function status() {
  const [owner, pendingOwner, treasury, pendingTreasury, effectiveAt, dispute] = await Promise.all([
    read<string>("owner"), read<string>("pendingOwner"), read<string>("treasury"),
    read<string>("pendingTreasury"), read<bigint>("pendingTreasuryEffectiveAt"), read<string>("disputeContract"),
  ]);
  const block = await pub.getBlock();
  console.log(`PulseStreamV2     ${STREAM}`);
  console.log(`Owner             ${owner}${pendingOwner !== ZERO ? `  (handover pending to ${pendingOwner}, waiting for accept-ownership)` : ""}`);
  console.log(`Treasury          ${treasury === ZERO ? "not set (the 5% timeout penalty goes back to the funder)" : treasury}`);
  if (pendingTreasury !== ZERO) {
    const wait = Number(effectiveAt) - Number(block.timestamp);
    console.log(`Pending treasury  ${pendingTreasury}  ${wait > 0 ? `can be committed in ${formatSecs(wait)}` : "timelock passed, ready for commit-treasury"}`);
  }
  console.log(`Dispute contract  ${dispute === ZERO ? "not enabled" : dispute}`);
  for (const m of [1, 2, 3]) {
    const [i, g] = await read<readonly [bigint, bigint]>("getModeConfig", [m]);
    console.log(`Mode ${m}            ping every ${formatSecs(Number(i))}, grace ${formatSecs(Number(g))}`);
  }
}

type WriteFn = "proposeTreasury" | "commitTreasury" | "transferOwnership" | "acceptOwnership";
async function write(label: string, fn: WriteFn, a: readonly [] | readonly [`0x${string}`]) {
  const rawKey = (process.env.OWNER_PRIVATE_KEY ?? "").trim();
  const key = (rawKey.startsWith("0x") ? rawKey : `0x${rawKey}`) as Hex;
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) { console.error("Set OWNER_PRIVATE_KEY in .env (the wallet allowed to run this command)."); process.exit(1); }
  const account = privateKeyToAccount(key);
  const data = encodeFunctionData({ abi, functionName: fn, args: a });
  console.log(`Command: ${label}\nContract: ${STREAM}\nSigner:  ${account.address}`);
  try {
    await pub.call({ account: account.address, to: STREAM, data });
  } catch (e) {
    console.error(`Simulation failed, nothing sent: ${(e as Error).message.split("\n")[0]}`);
    process.exit(1);
  }
  console.log("Simulation OK.");
  if (!confirmed) { console.log("Dry run only. Add --yes to send this transaction on Arc Mainnet."); return; }
  const wallet = createWalletClient({ account, chain: arc, transport });
  const hash = await wallet.sendTransaction({ to: STREAM, data });
  console.log(`Sent ${hash}, waiting for the receipt...`);
  const rcpt = await pub.waitForTransactionReceipt({ hash, timeout: 90_000 });
  console.log(rcpt.status === "success" ? "Confirmed." : "REVERTED on-chain.");
  if (rcpt.status !== "success") process.exit(1);
}

function needAddress(): `0x${string}` {
  const a = positional[0];
  if (!a || !isAddress(a) || a === ZERO) { console.error("Give a valid, non-zero address."); process.exit(1); }
  return a;
}

switch (cmd) {
  case "status": await status(); break;
  case "propose-treasury": await write("proposeTreasury (starts the 2-day timelock)", "proposeTreasury", [needAddress()]); break;
  case "commit-treasury": await write("commitTreasury", "commitTreasury", []); break;
  case "transfer-ownership": await write("transferOwnership (step 1 of 2)", "transferOwnership", [needAddress()]); break;
  case "accept-ownership": await write("acceptOwnership (step 2 of 2)", "acceptOwnership", []); break;
  default:
    console.log("Usage: bun run owner-ops <status | propose-treasury ADDR | commit-treasury | transfer-ownership ADDR | accept-ownership> [--yes]");
    process.exit(cmd ? 1 : 0);
}
