#!/usr/bin/env bun
/**
 * scripts/deploy-records-circle.ts
 *
 * Deploys PulseCardRegistry and PulseReceiptRegistry (UUPS proxies, no funds, timelocked owner upgrades) on Arc,
 * signed by your Circle developer-controlled wallet. They are separate from the live v2.3 contracts and from V3.
 *
 * RUN IT YOURSELF, OUTSIDE ARC STUDIO. Arc Studio does not send mainnet transactions. Mainnet transactions use real
 * funds and cannot be undone. Get an independent audit first, and hand ownership to a multisig afterwards.
 *
 *   forge build
 *   bun run scripts/deploy-records-circle.ts plan                      # dry run, sends nothing
 *   bun run scripts/deploy-records-circle.ts deploy --confirm          # implementations, proxies, first schemas
 *   bun run scripts/deploy-records-circle.ts verify                    # read-only checks
 *   bun run scripts/deploy-records-circle.ts handover --final-owner 0xMultisig --confirm
 *
 * Options: --upgrade-delay <sec> (default 172800 = 2 days; the contracts refuse less), --state <file>.
 * Rehearsal on a testnet with a throwaway key (never on mainnet):
 *   LOCAL_TEST_PRIVATE_KEY=0x... bun run scripts/deploy-records-circle.ts deploy --confirm --local-test --rpc <url> --state /tmp/records.json
 * Progress is saved after every step, so a failed run resumes without deploying anything twice.
 *
 * After deployment, keep the two PROXY addresses; the app does not read them yet.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { dirname, resolve } from "path";
import { createInterface } from "readline/promises";
import { createPublicClient, encodeFunctionData, http, isAddress, keccak256, parseAbi, toBytes, type Hex } from "viem";
import { CircleSender, LocalSender, MAINNET_CHAIN_ID, MAINNET_RPC, ROOT, chainFor, loadArtifact, project, type Sender } from "./circle-common";

const argv = process.argv.slice(2);
const command = argv[0] ?? "plan";
const flag = (n: string) => argv.includes(`--${n}`);
const opt = (n: string): string | undefined => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : undefined; };
const LOCAL = flag("local-test");
const RPC = LOCAL ? (opt("rpc") ?? "") : MAINNET_RPC;
if (LOCAL && !RPC) throw new Error("--local-test needs --rpc <url>.");
const CONFIRM = flag("confirm");
const UPGRADE_DELAY = BigInt(opt("upgrade-delay") ?? "172800");
const STATE_PATH = resolve(opt("state") ?? resolve(ROOT, "contracts/deployments", LOCAL ? "records-local-test.json" : "records-arc-mainnet.json"));
if (!["plan", "deploy", "verify", "handover"].includes(command)) throw new Error(`Unknown command "${command}". Use plan, deploy, verify or handover.`);
if (UPGRADE_DELAY < 172_800n) throw new Error("The contracts refuse an upgrade delay under 2 days.");

const REGS = [
  { name: "PulseCardRegistry", schemaId: keccak256(toBytes("pulserank.agentcard.v1")), schemaUri: "https://www.pulserank.tech/#/a/ (Agent Card v1)" },
  { name: "PulseReceiptRegistry", schemaId: keccak256(toBytes("generic.sha256.v1")), schemaUri: "Opaque 32-byte receipt hash (for example sha256 of a canonical receipt)" },
] as const;

interface State {
  network: string; chainId: number; createdAt: string; deployer: string; params: Record<string, string>;
  addresses: Record<string, string>; txs: Record<string, string>; wired: Record<string, string>; handoverStartedAt?: string; finalOwner?: string;
}
function loadState(deployer: string, chainId: number): State {
  if (existsSync(STATE_PATH)) return JSON.parse(readFileSync(STATE_PATH, "utf8")) as State;
  return { network: LOCAL ? "local-test" : "Arc Mainnet", chainId, createdAt: new Date().toISOString(), deployer,
    params: { upgradeDelay: UPGRADE_DELAY.toString() }, addresses: {}, txs: {}, wired: {} };
}
function saveState(s: State) { mkdirSync(dirname(STATE_PATH), { recursive: true }); writeFileSync(STATE_PATH, JSON.stringify(s, null, 2)); }

const initAbi = parseAbi(["function initialize(address initialOwner, uint256 upgradeDelay_)"]);
const writeAbi = parseAbi(["function setSchema(bytes32 schemaId, bool active, string uri)", "function transferOwnership(address newOwner)"]);
const readAbi = parseAbi([
  "function owner() view returns (address)", "function pendingOwner() view returns (address)",
  "function upgradeDelay() view returns (uint256)", "function contractVersion() pure returns (uint256)",
  "function schemas(bytes32) view returns (bool active, string uri, uint64 addedAt)",
]);
const IMPL_SLOT = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc" as Hex;

async function main() {
  const chain = chainFor(LOCAL ? await createPublicClient({ transport: http(RPC) }).getChainId() : MAINNET_CHAIN_ID, RPC);
  const pub = createPublicClient({ chain, transport: http(RPC) });
  if ((await pub.getChainId()) !== chain.id) throw new Error("RPC reports a different chain than expected.");
  if (!LOCAL && chain.id !== MAINNET_CHAIN_ID) throw new Error("Not Arc Mainnet.");

  const sender: Sender | null = command === "deploy" || command === "handover" ? (CONFIRM ? (LOCAL ? await LocalSender.create(RPC) : await CircleSender.create(project.deployer)) : null) : null;
  const owner = (sender?.address ?? (LOCAL ? ("0x" + "00".repeat(20)) : project.deployer)) as Hex;
  const state = loadState(owner, chain.id);

  console.log(`\nNetwork          : ${state.network} (chain ${chain.id})`);
  console.log(`Signer / owner   : ${owner}`);
  console.log(`Upgrade delay    : ${UPGRADE_DELAY} s (${Number(UPGRADE_DELAY) / 86400} days)`);
  for (const r of REGS) console.log(`  ${r.name.padEnd(22)} ${state.addresses[r.name + "Proxy"] ?? "(not deployed)"}`);

  if (command === "plan" || (command === "deploy" && !CONFIRM)) {
    console.log("\nPlan: for each registry deploy the implementation, deploy an ERC1967 proxy that calls initialize(owner, delay)");
    console.log("atomically, then register the first schema. No funds are held by either contract.");
    console.log("Dry run only: nothing was sent. Re-run with --confirm to execute.\n");
    return;
  }

  if (command === "deploy") {
    if (!LOCAL) {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      const ans = await rl.question("These are MAINNET transactions with real funds. Type DEPLOY RECORDS to continue: ");
      rl.close();
      if (ans.trim() !== "DEPLOY RECORDS") throw new Error("Cancelled.");
    }
    const proxyArt = loadArtifact("ERC1967Proxy");
    for (const r of REGS) {
      const art = loadArtifact(r.name);
      if (!state.addresses[r.name + "Impl"]) {
        const d = await sender!.deploy(`${r.name} implementation`, art.abi, art.bytecode.object as Hex, []);
        state.addresses[r.name + "Impl"] = d.address; state.txs[r.name + "Impl"] = d.txHash; saveState(state);
      }
      if (!state.addresses[r.name + "Proxy"]) {
        const initData = encodeFunctionData({ abi: initAbi, functionName: "initialize", args: [owner, UPGRADE_DELAY] });
        const d = await sender!.deploy(`${r.name} proxy`, proxyArt.abi, proxyArt.bytecode.object as Hex, [state.addresses[r.name + "Impl"], initData]);
        state.addresses[r.name + "Proxy"] = d.address; state.txs[r.name + "Proxy"] = d.txHash; saveState(state);
      }
      if (!state.wired[r.name + ".schema"]) {
        const tx = await sender!.exec(`${r.name}.setSchema`, state.addresses[r.name + "Proxy"] as Hex,
          encodeFunctionData({ abi: writeAbi, functionName: "setSchema", args: [r.schemaId, true, r.schemaUri] }));
        state.wired[r.name + ".schema"] = tx || "done"; saveState(state);
      }
    }
    console.log("\nDeployed. Now run `verify` and keep the two PROXY addresses.");
  }

  if (command === "handover") {
    const finalOwner = opt("final-owner") as Hex | undefined;
    if (!finalOwner || !isAddress(finalOwner)) throw new Error("--final-owner 0x... is required.");
    if (finalOwner.toLowerCase() === owner.toLowerCase()) throw new Error("The final owner is already the signer.");
    const code = await pub.getCode({ address: finalOwner });
    console.log(code && code !== "0x" ? `Final owner ${finalOwner} is a contract (good for a multisig).` : `WARNING: ${finalOwner} is a plain wallet, not a contract.`);
    if (!CONFIRM) { console.log("Dry run only. Re-run with --confirm to start the two-step transfer.\n"); return; }
    if (!LOCAL) {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      const ans = await rl.question("Type HANDOVER RECORDS to continue: ");
      rl.close();
      if (ans.trim() !== "HANDOVER RECORDS") throw new Error("Cancelled.");
    }
    for (const r of REGS) {
      await sender!.exec(`${r.name}.transferOwnership`, state.addresses[r.name + "Proxy"] as Hex,
        encodeFunctionData({ abi: writeAbi, functionName: "transferOwnership", args: [finalOwner] }));
    }
    state.handoverStartedAt = new Date().toISOString(); state.finalOwner = finalOwner; saveState(state);
    console.log("Ownership transfer started. The new owner must call acceptOwnership() on each proxy.");
  }

  // verify (also after deploy and handover)
  let failed = 0;
  const check = (ok: boolean, label: string, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? ": " + detail : ""}`); if (!ok) failed++; };
  console.log("");
  for (const r of REGS) {
    const proxy = state.addresses[r.name + "Proxy"] as Hex | undefined;
    const impl = state.addresses[r.name + "Impl"] as Hex | undefined;
    if (!proxy || !impl) { check(false, `${r.name} deployed`); continue; }
    const read = <F extends "owner" | "pendingOwner" | "upgradeDelay" | "contractVersion">(fn: F) => pub.readContract({ address: proxy, abi: readAbi, functionName: fn });
    const [pc, ic] = await Promise.all([pub.getCode({ address: proxy }), pub.getCode({ address: impl })]);
    check(!!pc && pc !== "0x", `${r.name} proxy has code`, proxy);
    check(!!ic && ic !== "0x", `${r.name} implementation has code`, impl);
    const slot = await pub.getStorageAt({ address: proxy, slot: IMPL_SLOT });
    check(!!slot && `0x${slot.slice(-40)}`.toLowerCase() === impl.toLowerCase(), `${r.name} proxy points at the implementation`);
    const o = (await read("owner")) as string, po = (await read("pendingOwner")) as string;
    check(o.toLowerCase() === state.deployer.toLowerCase() || po.toLowerCase() === (state.finalOwner ?? "").toLowerCase() || o.toLowerCase() === (state.finalOwner ?? "").toLowerCase(),
      `${r.name} owner`, `${o} (pending ${po})`);
    check((await read("upgradeDelay")) === UPGRADE_DELAY, `${r.name} upgrade delay`, `${await read("upgradeDelay")} s`);
    check((await read("contractVersion")) === 1n, `${r.name} version 1`);
    const sch = await pub.readContract({ address: proxy, abi: readAbi, functionName: "schemas", args: [r.schemaId] });
    check(sch[0] === true, `${r.name} first schema active`);
  }
  if (failed) throw new Error(`${failed} check(s) failed.`);
  console.log("\nAll checks passed.\n");
}

main().catch(e => { console.error(`\n❌  ${e instanceof Error ? e.message : String(e)}\n`); process.exit(1); });
