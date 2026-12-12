#!/usr/bin/env bun
/**
 * scripts/owner-ops-circle.ts
 *
 * Owner operations for PulseStreamV2 (treasury change with a 2-day timelock, two-step ownership handover),
 * signed by your Circle developer-controlled wallet, which is the contract's owner. No raw private key.
 * This replaces scripts/owner-ops.ts for the live contract: that script needs a raw key, and the owner here is a
 * Circle wallet, so its key is never in your hands.
 *
 * RUN IT YOURSELF, OUTSIDE ARC STUDIO. Arc Studio does not send mainnet transactions. Mainnet transactions use
 * real funds and cannot be undone.
 *
 *   bun run scripts/owner-ops-circle.ts status                                  # read-only, no credentials
 *   bun run scripts/owner-ops-circle.ts propose-treasury 0xTreasury [--confirm]
 *   bun run scripts/owner-ops-circle.ts commit-treasury [--confirm]             # only after the 2-day timelock
 *   bun run scripts/owner-ops-circle.ts transfer-ownership 0xNewOwner [--confirm]   # step 1, by the current owner
 *   bun run scripts/owner-ops-circle.ts accept-ownership [--confirm]            # step 2, only if the Circle wallet is the NEW owner
 *
 * Without --confirm every command is a dry run: it prints what it would do, runs an eth_call simulation, and stops.
 * With --confirm it asks you to type EXECUTE. Credentials: CIRCLE_API_KEY and CIRCLE_ENTITY_SECRET (./.env or the
 * environment); CIRCLE_WALLET_ID is optional.
 *
 * Important about the treasury: the contract rejects the zero address, so once a treasury is set it can only be
 * replaced by another address, never turned off. From then on, 5% of the unearned part of every timeout reclaim
 * goes to it, including streams that are already running. Leave it unset to keep 100% refunds.
 *
 * Rehearsal on a testnet with a throwaway key (never mainnet):
 *   LOCAL_TEST_PRIVATE_KEY=0x... bun run scripts/owner-ops-circle.ts propose-treasury 0x... --confirm \
 *       --local-test --rpc <url> --contract <stream address>
 */
import { createInterface } from "readline/promises";
import {
  createPublicClient, encodeFunctionData, http, isAddress, parseAbi, type Hex,
} from "viem";
import {
  CircleSender, LocalSender, MAINNET_CHAIN_ID, MAINNET_RPC, chainFor, project, type Sender,
} from "./circle-common";

const argv = process.argv.slice(2);
const command = argv[0] ?? "status";
const flag = (n: string) => argv.includes(`--${n}`);
const opt = (n: string): string | undefined => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : undefined; };
const positional = argv.slice(1).filter((a, i, all) => !a.startsWith("--") && !(i > 0 && all[i - 1].startsWith("--") && ["rpc", "contract"].includes(all[i - 1].slice(2))));

const LOCAL = flag("local-test");
const RPC = LOCAL ? (opt("rpc") ?? "") : MAINNET_RPC;
if (LOCAL && !RPC) throw new Error("--local-test needs --rpc <url>.");
const CONFIRM = flag("confirm");
const STREAM = (opt("contract") ?? project.contracts.PulseStreamV2.address) as Hex;
const ZERO = "0x0000000000000000000000000000000000000000";

if (!["status", "propose-treasury", "commit-treasury", "transfer-ownership", "accept-ownership"].includes(command)) {
  throw new Error(`Unknown command "${command}".`);
}
if (!isAddress(STREAM)) throw new Error("Invalid --contract address.");

const abi = parseAbi([
  "function owner() view returns (address)",
  "function pendingOwner() view returns (address)",
  "function treasury() view returns (address)",
  "function pendingTreasury() view returns (address)",
  "function pendingTreasuryEffectiveAt() view returns (uint256)",
  "function proposeTreasury(address)",
  "function commitTreasury()",
  "function transferOwnership(address)",
  "function acceptOwnership()",
]);

async function main() {
  const probe = createPublicClient({ transport: http(RPC) });
  const chainId = await probe.getChainId();
  if (!LOCAL && chainId !== MAINNET_CHAIN_ID) throw new Error(`RPC reports chain ${chainId}, expected ${MAINNET_CHAIN_ID}.`);
  if (LOCAL && chainId === MAINNET_CHAIN_ID) throw new Error("--local-test refuses to run on Arc Mainnet.");
  const pub = createPublicClient({ chain: chainFor(chainId, RPC), transport: http(RPC) });
  const code = (await pub.getCode({ address: STREAM })) ?? "0x";
  if (code === "0x") throw new Error(`No contract code at ${STREAM}.`);

  const read = async <T>(fn: "owner" | "pendingOwner" | "treasury" | "pendingTreasury" | "pendingTreasuryEffectiveAt"): Promise<T> => {
    // Both the V2 (address) and V3 (struct) pendingTreasury getters return the address as the first word.
    if (fn === "pendingTreasury") {
      const data = encodeFunctionData({ abi, functionName: "pendingTreasury" });
      const res = await pub.call({ to: STREAM, data });
      return (`0x${(res.data ?? "0x").slice(26, 66)}`) as T;
    }
    return (await pub.readContract({ address: STREAM, abi, functionName: fn })) as T;
  };

  const [owner, pendingOwner, treasury, pendingTreasury, effectiveAt, block] = await Promise.all([
    read<string>("owner"), read<string>("pendingOwner"), read<string>("treasury"),
    read<string>("pendingTreasury"), read<bigint>("pendingTreasuryEffectiveAt"), pub.getBlock(),
  ]);
  console.log(`\nPulseStream            ${STREAM}  (${LOCAL ? "REHEARSAL chain " + chainId : "Arc Mainnet"})`);
  console.log(`  owner                ${owner}`);
  console.log(`  pending owner        ${pendingOwner === ZERO ? "none" : pendingOwner}`);
  console.log(`  treasury             ${treasury === ZERO ? "not set (5% penalty, if any, goes back to the funder)" : treasury}`);
  if (pendingTreasury !== ZERO && effectiveAt !== 0n) {
    const left = effectiveAt > block.timestamp ? effectiveAt - block.timestamp : 0n;
    console.log(`  pending treasury     ${pendingTreasury}  ${left === 0n ? "READY to commit" : `commit possible in ${left} s`}`);
  } else console.log("  pending treasury     none");
  if (command === "status") return;

  // ── build the action ───────────────────────────────────────────────────────
  const target = positional[0];
  let data: Hex; let needsOwner = true; let summary = "";
  if (command === "propose-treasury") {
    if (!target || !isAddress(target)) throw new Error("Give the treasury address: propose-treasury 0x…");
    if (target === ZERO) throw new Error("The zero address is rejected by the contract.");
    if (target.toLowerCase() === STREAM.toLowerCase()) throw new Error("The treasury cannot be the stream contract itself.");
    const tcode = (await pub.getCode({ address: target })) ?? "0x";
    console.log(`\n  treasury candidate ${target} is ${tcode === "0x" ? "a plain wallet" : "a contract (check that it can receive USDC)"}`);
    console.log("  Once set, the treasury can be replaced but never unset. 5% of the unearned part of every timeout reclaim");
    console.log("  will go to it, including streams that are already running. The funder gets 95% instead of 100%.");
    data = encodeFunctionData({ abi, functionName: "proposeTreasury", args: [target] });
    summary = `proposeTreasury(${target}) (starts the timelock)`;
  } else if (command === "commit-treasury") {
    if (pendingTreasury === ZERO) throw new Error("No treasury proposal is pending.");
    if (block.timestamp < effectiveAt) throw new Error(`The timelock is not over: ${effectiveAt - block.timestamp} s left.`);
    data = encodeFunctionData({ abi, functionName: "commitTreasury" });
    summary = `commitTreasury() (sets ${pendingTreasury} as the treasury)`;
  } else if (command === "transfer-ownership") {
    if (!target || !isAddress(target)) throw new Error("Give the new owner: transfer-ownership 0x…");
    if (target === ZERO) throw new Error("The zero address is not allowed.");
    const tcode = (await pub.getCode({ address: target })) ?? "0x";
    console.log(`\n  new owner ${target} is ${tcode === "0x" ? "a plain wallet (not a multisig)" : "a contract (multisig)"}`);
    console.log("  Two-step: the new owner must then call acceptOwnership(). Until it does, nothing changes.");
    data = encodeFunctionData({ abi, functionName: "transferOwnership", args: [target] });
    summary = `transferOwnership(${target})`;
  } else {
    needsOwner = false;
    data = encodeFunctionData({ abi, functionName: "acceptOwnership" });
    summary = "acceptOwnership()";
  }

  // ── signer, checks, simulation ─────────────────────────────────────────────
  const signerAddress: Hex = LOCAL ? (await LocalSender.create(RPC)).address : (project.deployer as Hex);
  if (needsOwner && owner.toLowerCase() !== signerAddress.toLowerCase()) {
    throw new Error(`This command must be signed by the owner ${owner}, but the signer is ${signerAddress}.`);
  }
  if (!needsOwner && pendingOwner.toLowerCase() !== signerAddress.toLowerCase()) {
    throw new Error(`Only the pending owner (${pendingOwner}) can accept. The signer is ${signerAddress}.`);
  }
  try {
    await pub.call({ account: signerAddress, to: STREAM, data });
  } catch (e) {
    throw new Error(`Simulation failed, nothing was sent: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`);
  }
  console.log(`\n  action     : ${summary}`);
  console.log(`  signed by  : ${signerAddress}`);
  console.log("  simulation : OK (the call would succeed right now)");

  if (!CONFIRM) { console.log("\nDry run only: nothing was sent. Re-run with --confirm to execute."); return; }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(`\n${LOCAL ? "Rehearsal" : "Mainnet transactions are irreversible"}. Type EXECUTE to send: `);
  rl.close();
  if (answer.trim() !== "EXECUTE") { console.log("Cancelled. Nothing was sent."); return; }

  const sender: Sender = LOCAL ? await LocalSender.create(RPC) : await CircleSender.create(project.deployer);
  const hash = await sender.exec(command, STREAM, data);
  console.log(`\n✅  Sent${hash ? ` (tx ${hash})` : ""}. State now:`);
  const [o2, po2, t2, pt2] = await Promise.all([read<string>("owner"), read<string>("pendingOwner"), read<string>("treasury"), read<string>("pendingTreasury")]);
  console.log(`  owner ${o2}  pending owner ${po2}\n  treasury ${t2}  pending treasury ${pt2}`);
}

main().catch((e: unknown) => {
  console.error("\n❌ ", e instanceof Error ? e.message : String(e));
  process.exit(1);
});
