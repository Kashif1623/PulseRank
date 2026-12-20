#!/usr/bin/env bun
/**
 * scripts/deploy-v3-circle.ts
 *
 * Deploys and wires the PulseRank V3 suite on Arc Mainnet, signed by your existing Circle developer-controlled
 * wallet (the project's deployer). No raw private key. It never touches the live v2.3 contracts.
 *
 * RUN IT YOURSELF, OUTSIDE ARC STUDIO. Arc Studio does not send mainnet transactions.
 * Mainnet transactions use real funds and cannot be undone. Get an independent audit first, and prefer a
 * multisig as the final owner.
 *
 *   forge build
 *   bun run scripts/deploy-v3-circle.ts plan                       # dry run: prints everything, sends nothing
 *   bun run scripts/deploy-v3-circle.ts deploy --confirm           # phase 1: deploy, wire, propose module slots
 *   bun run scripts/deploy-v3-circle.ts finalize --confirm         # phase 2, after the admin delay: commit slots
 *   bun run scripts/deploy-v3-circle.ts verify                     # read-only checks of the whole suite
 *   bun run scripts/deploy-v3-circle.ts handover --final-owner 0xMultisig --confirm   # start 2-step ownership transfer
 *
 * Options: --admin-delay <sec> (default 172800 = 2 days), --payout-delay <sec> (default 172800), --state <file>.
 * Rehearsal on a testnet or local chain with a throwaway key (never on mainnet):
 *   LOCAL_TEST_PRIVATE_KEY=0x... bun run scripts/deploy-v3-circle.ts deploy --confirm --local-test --rpc <url> \
 *       --admin-delay 60 --payout-delay 60 --allow-short-delay --state /tmp/v3-test.json
 *
 * Credentials (mainnet): CIRCLE_API_KEY and CIRCLE_ENTITY_SECRET from the environment or ./.env; CIRCLE_WALLET_ID optional.
 * The script saves progress to contracts/deployments/v3-arc-mainnet.json after every step and resumes from it,
 * so a failed run can be continued without deploying anything twice.
 *
 * Defaults at launch: penalty 0, agent bond 0 (policy 1). Change them later only through the timelocked policy.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { dirname, resolve } from "path";
import { createInterface } from "readline/promises";
import {
  createPublicClient, encodeFunctionData, formatEther, http, isAddress, keccak256, parseAbi, toBytes, type Hex,
} from "viem";
import {
  ARC_CHAIN_IDS, CircleSender, LocalSender, MAINNET_CHAIN_ID, assertTestChain, MAINNET_RPC, ROOT, chainFor, linkedBytecode, loadArtifact, project,
  type Sender,
} from "./circle-common";

// ── arguments ────────────────────────────────────────────────────────────────

const argv = process.argv.slice(2);
const command = argv[0] ?? "plan";
const flag = (name: string) => argv.includes(`--${name}`);
const opt = (name: string): string | undefined => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };

const LOCAL = flag("local-test");
const RPC = LOCAL ? (opt("rpc") ?? "") : MAINNET_RPC;
if (LOCAL && !RPC) throw new Error("--local-test needs --rpc <url>.");
const CONFIRM = flag("confirm");
const ADMIN_DELAY = BigInt(opt("admin-delay") ?? "172800");
const PAYOUT_DELAY = BigInt(opt("payout-delay") ?? "172800");
const ALLOW_SHORT = flag("allow-short-delay");
const STATE_PATH = resolve(opt("state") ?? resolve(ROOT, "contracts/deployments", LOCAL ? "v3-local-test.json" : "v3-arc-mainnet.json"));

if (!["plan", "deploy", "finalize", "verify", "handover"].includes(command)) {
  throw new Error(`Unknown command "${command}". Use plan, deploy, finalize, verify or handover.`);
}
if (ALLOW_SHORT && !LOCAL) throw new Error("--allow-short-delay is only for --local-test rehearsals.");
if (!ALLOW_SHORT && (ADMIN_DELAY < 86_400n || PAYOUT_DELAY < 86_400n)) {
  throw new Error("Refusing admin or payout delays under 1 day. Production delays protect users from instant rule changes.");
}

// ── suite definition ─────────────────────────────────────────────────────────

// A rehearsal on another chain (for example Base Sepolia) must name that chain's USDC explicitly.
const USDC_OVERRIDE = opt("usdc");
if (USDC_OVERRIDE !== undefined) {
  if (!LOCAL) throw new Error("--usdc is only for --local-test rehearsals on other chains; mainnet uses the project's Arc USDC.");
  if (!isAddress(USDC_OVERRIDE)) throw new Error("--usdc must be a 0x address.");
}
const USDC = (USDC_OVERRIDE ?? project.usdc) as Hex;
/** Existing PulseScoreV2, used as the starting reputation for agents that already have a score. Zero on rehearsals. */
const SCORE_V2: Hex = LOCAL ? "0x0000000000000000000000000000000000000000" : (project.contracts.PulseScoreV2.address as Hex);

const ECON = {
  verifierMinBond: 5_000_000n, verifierUnbonding: 7n * 86_400n, evidenceWindow: 7n * 86_400n,
  challengeWindow: 86_400n, silenceSlash: 1_000_000n, equivocationSlash: 2_000_000n, appealWindow: 14n * 86_400n,
  policyMinDuration: 1n, policyMaxDuration: 365n * 86_400n,
};

const SLOT_SCORE = keccak256(toBytes("SCORE"));
const SLOT_TASK = keccak256(toBytes("TASK"));

interface State {
  network: string; chainId: number; createdAt: string; deployer: string;
  params: Record<string, string>;
  addresses: Record<string, string>;
  txs: Record<string, string>;
  wired: Record<string, string>;
  proposedAt?: string; finalizedAt?: string; handoverStartedAt?: string; finalOwner?: string;
}

function loadState(deployer: string, chainId: number): State {
  if (existsSync(STATE_PATH)) return JSON.parse(readFileSync(STATE_PATH, "utf8")) as State;
  return {
    network: LOCAL ? `rehearsal-chain-${chainId}` : "Arc Mainnet", chainId, createdAt: new Date().toISOString(), deployer,
    params: { usdc: USDC, scoreV2: SCORE_V2, adminDelay: ADMIN_DELAY.toString(), payoutDelay: PAYOUT_DELAY.toString() },
    addresses: {}, txs: {}, wired: {},
  };
}
function saveState(s: State) {
  mkdirSync(dirname(STATE_PATH), { recursive: true });
  writeFileSync(STATE_PATH, JSON.stringify(s, null, 2));
}

type Step = { name: string; artifact: string; args: (a: Record<string, Hex>, owner: Hex) => unknown[]; needsLib?: boolean };
const STEPS: Step[] = [
  { name: "PulseStreamLogic", artifact: "PulseStreamLogic", args: () => [] },
  { name: "PulseRegistryV3", artifact: "PulseRegistryV3", args: (_a, o) => [o, PAYOUT_DELAY] },
  { name: "PulseVerifierRegistry", artifact: "PulseVerifierRegistry",
    args: (_a, o) => [o, USDC, ECON.verifierMinBond, ECON.verifierUnbonding, o, ECON.evidenceWindow] },
  { name: "PulseTaskV3", artifact: "PulseTaskV3",
    args: (a, o) => [o, a.PulseRegistryV3, a.PulseVerifierRegistry, ECON.challengeWindow, ADMIN_DELAY,
      ECON.silenceSlash, ECON.equivocationSlash, o, ECON.appealWindow, ECON.evidenceWindow] },
  { name: "PulseScoreV3", artifact: "PulseScoreV3", args: (a, o) => [o, a.PulseRegistryV3, SCORE_V2, ADMIN_DELAY, o] },
  { name: "PulsePolicy", artifact: "PulsePolicy", args: (_a, o) => [o, ADMIN_DELAY, ECON.policyMinDuration, ECON.policyMaxDuration] },
  { name: "PulseModuleRegistry", artifact: "PulseModuleRegistry", args: (_a, o) => [o, ADMIN_DELAY] },
  { name: "PulseStreamV3", artifact: "PulseStreamV3", needsLib: true,
    args: (a, o) => [o, USDC, a.PulseRegistryV3, a.PulsePolicy, a.PulseModuleRegistry, ADMIN_DELAY, o] },
  { name: "PulseOnboardingRouter", artifact: "PulseOnboardingRouter", args: (a) => [a.PulseRegistryV3, a.PulseStreamV3] },
];

const OWNED = ["PulseRegistryV3", "PulseVerifierRegistry", "PulseTaskV3", "PulseScoreV3", "PulsePolicy", "PulseModuleRegistry", "PulseStreamV3"];

const writeAbi = parseAbi([
  "function bootstrapWriters(address[] writers)",
  "function bootstrapStream(address stream)",
  "function bootstrapSlasher(address slasher)",
  "function bootstrapRouter(address router)",
  "function proposeModule(bytes32 slot, address module)",
  "function commitModule(bytes32 slot)",
  "function transferOwnership(address newOwner)",
]);
const readAbi = parseAbi([
  "function owner() view returns (address)",
  "function pendingOwner() view returns (address)",
  "function registry() view returns (address)",
  "function policy() view returns (address)",
  "function modules() view returns (address)",
  "function router() view returns (address)",
  "function stream() view returns (address)",
  "function slasher() view returns (address)",
  "function writers(address) view returns (bool)",
  "function currentPolicyId() view returns (uint256)",
  "function pendingModules(bytes32) view returns (address module, uint256 effectiveAt)",
  "function currentModule(bytes32) view returns (address module, uint256 version)",
  "function scoreV2() view returns (address)",
]);
const policyAbi = parseAbi([
  "function getPolicy(uint256) view returns ((uint16 penaltyBps, uint16 keeperBountyBps, uint256 keeperFixedFee, uint256 bondMinAmount, uint16 bondBps, uint256 minStreamAmount, uint64 minDuration, uint64 maxDuration))",
]);
const erc20Abi = parseAbi(["function balanceOf(address) view returns (uint256)"]);

// ── helpers ──────────────────────────────────────────────────────────────────

async function confirmTyped(phrase: string): Promise<boolean> {
  if (!CONFIRM) { console.log("\nDry run only: nothing was sent. Re-run with --confirm to execute."); return false; }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(`${LOCAL ? "Rehearsal" : "Mainnet transactions are irreversible"}. Type ${phrase} to continue: `);
  rl.close();
  if (answer.trim() !== phrase) { console.log("Cancelled. Nothing was sent."); return false; }
  return true;
}

async function main() {
  const probe = createPublicClient({ transport: http(RPC) });
  const chainId = await probe.getChainId();
  if (!LOCAL && chainId !== MAINNET_CHAIN_ID) throw new Error(`RPC reports chain ${chainId}, expected ${MAINNET_CHAIN_ID}.`);
  if (LOCAL) assertTestChain(chainId);
  const pub = createPublicClient({ chain: chainFor(chainId, RPC), transport: http(RPC) });

  const deployerExpected = project.deployer;
  if (!isAddress(deployerExpected)) throw new Error("src/contracts.json has no valid deployer address.");

  // Read-only commands never need credentials.
  let sender: Sender | undefined;
  const needSender = async (): Promise<Sender> => {
    sender ??= LOCAL ? await LocalSender.create(RPC) : await CircleSender.create(deployerExpected);
    return sender;
  };
  const owner: Hex = LOCAL ? (await needSender()).address : (deployerExpected);
  const state = loadState(owner, chainId);
  if (state.chainId !== chainId) throw new Error(`State file ${STATE_PATH} belongs to chain ${state.chainId}. Use another --state.`);

  const addr = (n: string) => state.addresses[n] as Hex | undefined;
  const hasCode = async (a?: string) => !!a && ((await pub.getCode({ address: a as Hex })) ?? "0x") !== "0x";

  // ── plan / printing ────────────────────────────────────────────────────────
  const planLines = () => {
    console.log(`\nPulseRank V3 ${command} (${LOCAL ? "REHEARSAL on chain " + chainId : "Arc Mainnet, chain 5042"})`);
    console.log("───────────────────────────────────────────────────────────");
    console.log(`  signer / initial owner : ${owner}`);
    console.log(`  USDC                   : ${USDC}`);
    console.log(`  score baseline (V2)    : ${SCORE_V2}`);
    console.log(`  admin delay            : ${ADMIN_DELAY} s    payout delay: ${PAYOUT_DELAY} s`);
    console.log(`  launch economics       : penalty 0%, agent bond 0 (policy 1; changeable later only by the timelocked policy)`);
    console.log(`  state file             : ${STATE_PATH}`);
    for (const s of STEPS) console.log(`  ${state.addresses[s.name] ? "done " : "todo "} ${s.name}${state.addresses[s.name] ? "  " + state.addresses[s.name] : ""}`);
    for (const w of ["score.bootstrapWriters", "task.bootstrapStream", "verifiers.bootstrapSlasher", "stream.bootstrapRouter", "modules.proposeSCORE", "modules.proposeTASK"]) {
      console.log(`  ${state.wired[w] ? "done " : "todo "} ${w}`);
    }
    console.log("  The live v2.3 contracts are not touched.\n");
  };

  // ── verify ─────────────────────────────────────────────────────────────────
  async function verify(): Promise<boolean> {
    const checks: [string, boolean, string][] = [];
    const add = (label: string, pass: boolean, detail: string) => checks.push([label, pass, detail]);
    for (const s of STEPS) add(`code at ${s.name}`, await hasCode(addr(s.name)), addr(s.name) ?? "missing");
    const rd = async <T>(n: string, fn: string, args: unknown[] = []): Promise<T | undefined> => {
      const a = addr(n); if (!a) return undefined;
      try { return (await pub.readContract({ address: a, abi: readAbi, functionName: fn as never, args: args })); } catch { return undefined; }
    };
    for (const n of OWNED) {
      const o = await rd<string>(n, "owner"), po = await rd<string>(n, "pendingOwner");
      const ok = !!o && (o.toLowerCase() === (state.finalOwner ?? owner).toLowerCase() || o.toLowerCase() === owner.toLowerCase()
        || (!!po && po.toLowerCase() === state.finalOwner?.toLowerCase()));
      add(`${n} owner`, ok, `${o} (pending ${po})`);
    }
    const eq = (a?: string, b?: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
    add("stream.registry", eq(await rd("PulseStreamV3", "registry"), addr("PulseRegistryV3")), "registry link");
    add("stream.policy", eq(await rd("PulseStreamV3", "policy"), addr("PulsePolicy")), "policy link");
    add("stream.modules", eq(await rd("PulseStreamV3", "modules"), addr("PulseModuleRegistry")), "module registry link");
    add("stream.router", eq(await rd("PulseStreamV3", "router"), addr("PulseOnboardingRouter")), "router bootstrap");
    add("task.stream", eq(await rd("PulseTaskV3", "stream"), addr("PulseStreamV3")), "task bootstrap");
    add("verifiers.slasher", eq(await rd("PulseVerifierRegistry", "slasher"), addr("PulseTaskV3")), "slasher bootstrap");
    add("score.writers[stream]", (await rd<boolean>("PulseScoreV3", "writers", [addr("PulseStreamV3")])) === true, "score writer");
    add("score baseline", eq(await rd("PulseScoreV3", "scoreV2"), SCORE_V2), `V2 ${SCORE_V2}`);
    const policyAddr = addr("PulsePolicy");
    if (policyAddr && (await hasCode(policyAddr))) {
      const p = (await pub.readContract({ address: policyAddr, abi: policyAbi, functionName: "getPolicy", args: [1n] })) as {
        penaltyBps: number; keeperFixedFee: bigint; bondMinAmount: bigint; bondBps: number; minStreamAmount: bigint; minDuration: bigint;
      };
      add("policy 1 penalty 0", p.penaltyBps === 0 && p.keeperFixedFee === 0n, `penaltyBps ${p.penaltyBps}, fixedFee ${p.keeperFixedFee}`);
      add("policy 1 bond 0", p.bondMinAmount === 0n && p.bondBps === 0, `bondMin ${p.bondMinAmount}, bondBps ${p.bondBps}`);
      add("policy 1 min amount 0.20 USDC", p.minStreamAmount === 200_000n, `${p.minStreamAmount}`);
      // R6: very short streams (for example 60 s) must be allowed, because they now record an initial heartbeat.
      add("policy 1 allows 60 s streams", p.minDuration <= 60n, `minDuration ${p.minDuration} s`);
    }
    // The token must really have 6 decimals (Arc USDC and Circle USDC on Base both do).
    try {
      const dec = await pub.readContract({ address: USDC, abi: parseAbi(["function decimals() view returns (uint8)"]), functionName: "decimals" });
      add("USDC has 6 decimals", Number(dec) === 6, `decimals ${dec} at ${USDC}`);
    } catch { add("USDC has 6 decimals", false, `no decimals() at ${USDC}`); }
    // R6: the read-only companion must be linked to the core and report the initial-heartbeat marker.
    const streamAddr = addr("PulseStreamV3");
    const sv = streamAddr
      ? await pub.readContract({ address: streamAddr, abi: parseAbi(["function streamViews() view returns (address)"]), functionName: "streamViews" }).catch(() => undefined)
      : undefined;
    if (sv) {
      const viewsAbi = parseAbi([
        "function core() view returns (address)", "function initialHeartbeatMarker() pure returns (bytes32)",
        "function agentStreamCount(uint256) view returns (uint256)",
      ]);
      const marker = keccak256(toBytes("pulserank.heartbeat.initial"));
      try {
        const [c, m] = await Promise.all([
          pub.readContract({ address: sv, abi: viewsAbi, functionName: "core" }),
          pub.readContract({ address: sv, abi: viewsAbi, functionName: "initialHeartbeatMarker" }),
        ]);
        await pub.readContract({ address: sv, abi: viewsAbi, functionName: "agentStreamCount", args: [0n] });
        add("R6 views linked to core", eq(c, addr("PulseStreamV3")), `core ${c}`);
        add("R6 initial heartbeat marker", (m as string).toLowerCase() === marker.toLowerCase(), `${m}`);
      } catch { add("R6 views", false, "agent status views are not callable"); }
    } else add("R6 views", false, "stream has no streamViews()");
    const modAddr = addr("PulseModuleRegistry");
    if (modAddr && (await hasCode(modAddr))) {
      for (const [label, slot, target] of [["SCORE", SLOT_SCORE, addr("PulseScoreV3")], ["TASK", SLOT_TASK, addr("PulseTaskV3")]] as const) {
        const [cm] = (await pub.readContract({ address: modAddr, abi: readAbi, functionName: "currentModule", args: [slot] })) as [string, bigint];
        const [pm] = (await pub.readContract({ address: modAddr, abi: readAbi, functionName: "pendingModules", args: [slot] })) as [string, bigint];
        add(`module ${label}`, eq(cm, target) || eq(pm, target), `current ${cm}, pending ${pm}`);
      }
    }
    console.log("\nOn-chain checks");
    let ok = true;
    for (const [label, pass, detail] of checks) { ok &&= pass; console.log(`${pass ? "PASS" : "FAIL"}  ${label}: ${detail}`); }
    return ok;
  }

  // ── commands ───────────────────────────────────────────────────────────────
  if (command === "plan") { planLines(); return; }
  if (command === "verify") { planLines(); if (!(await verify())) process.exitCode = 1; return; }

  planLines();
  const bal = await pub.readContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [owner] }).catch(() => 0n);
  if (ARC_CHAIN_IDS.includes(chainId)) {
    console.log(`  signer USDC (also gas on Arc): ${(Number(bal) / 1e6).toFixed(6)}`);
    if (bal === 0n && CONFIRM) throw new Error("The signer has no USDC for gas.");
  } else {
    // Other EVM chains (for example Base) pay gas in ETH, which is a different asset from USDC.
    const eth = await pub.getBalance({ address: owner });
    console.log(`  signer gas balance (native ETH): ${formatEther(eth)}    USDC: ${(Number(bal) / 1e6).toFixed(6)}`);
    if (eth === 0n && CONFIRM) throw new Error("The signer has no native ETH for gas on this chain.");
  }

  if (command === "deploy") {
    if (!(await confirmTyped("DEPLOY V3"))) return;
    const snd = await needSender();
    if (snd.address.toLowerCase() !== owner.toLowerCase()) throw new Error("Signer is not the expected owner. Aborting.");
    const done: Record<string, Hex> = {};
    for (const [k, v] of Object.entries(state.addresses)) done[k] = v as Hex;

    for (const s of STEPS) {
      if (done[s.name] && (await hasCode(done[s.name]))) { console.log(`  skip ${s.name} (already deployed)`); continue; }
      const art = loadArtifact(s.artifact);
      const bytecode = s.needsLib ? linkedBytecode(art, { PulseStreamLogic: done.PulseStreamLogic }) : linkedBytecode(art, {});
      console.log(`  deploying ${s.name}…`);
      const res = await snd.deploy(s.name, art.abi, bytecode, s.args(done, owner));
      if (!(await hasCode(res.address))) throw new Error(`No code at ${res.address} for ${s.name}. Stop and investigate.`);
      done[s.name] = res.address; state.addresses[s.name] = res.address; state.txs[s.name] = res.txHash; saveState(state);
    }

    const wire: [string, Hex, Hex][] = [
      ["score.bootstrapWriters", done.PulseScoreV3, encodeFunctionData({ abi: writeAbi, functionName: "bootstrapWriters", args: [[done.PulseStreamV3]] })],
      ["task.bootstrapStream", done.PulseTaskV3, encodeFunctionData({ abi: writeAbi, functionName: "bootstrapStream", args: [done.PulseStreamV3] })],
      ["verifiers.bootstrapSlasher", done.PulseVerifierRegistry, encodeFunctionData({ abi: writeAbi, functionName: "bootstrapSlasher", args: [done.PulseTaskV3] })],
      ["stream.bootstrapRouter", done.PulseStreamV3, encodeFunctionData({ abi: writeAbi, functionName: "bootstrapRouter", args: [done.PulseOnboardingRouter] })],
      ["modules.proposeSCORE", done.PulseModuleRegistry, encodeFunctionData({ abi: writeAbi, functionName: "proposeModule", args: [SLOT_SCORE, done.PulseScoreV3] })],
      ["modules.proposeTASK", done.PulseModuleRegistry, encodeFunctionData({ abi: writeAbi, functionName: "proposeModule", args: [SLOT_TASK, done.PulseTaskV3] })],
    ];
    for (const [label, to, data] of wire) {
      if (state.wired[label]) { console.log(`  skip ${label} (already sent)`); continue; }
      state.wired[label] = await snd.exec(label, to, data) || "sent"; saveState(state);
    }
    state.proposedAt = new Date().toISOString(); saveState(state);
    const ok = await verify();
    if (!ok) throw new Error("On-chain wiring does not match. Do NOT use these contracts. Investigate first.");
    console.log(`\nPhase 1 done. Wait ${ADMIN_DELAY} seconds, then run:  bun run scripts/deploy-v3-circle.ts finalize --confirm`);
    return;
  }

  if (command === "finalize") {
    if (!addr("PulseModuleRegistry")) throw new Error("Nothing deployed yet. Run deploy first.");
    const modAddr = addr("PulseModuleRegistry")!;
    const block = await pub.getBlock();
    for (const [label, slot] of [["SCORE", SLOT_SCORE], ["TASK", SLOT_TASK]] as const) {
      const [, at] = (await pub.readContract({ address: modAddr, abi: readAbi, functionName: "pendingModules", args: [slot] })) as [string, bigint];
      if (at !== 0n && block.timestamp < at) throw new Error(`Module ${label} is not ready until timestamp ${at} (now ${block.timestamp}). Wait and retry.`);
    }
    if (!(await confirmTyped("FINALIZE V3"))) return;
    const snd = await needSender();
    for (const [label, slot] of [["SCORE", SLOT_SCORE], ["TASK", SLOT_TASK]] as const) {
      const [cm] = (await pub.readContract({ address: modAddr, abi: readAbi, functionName: "currentModule", args: [slot] })) as [string, bigint];
      if (cm !== "0x0000000000000000000000000000000000000000") { console.log(`  skip ${label} (already committed)`); continue; }
      await snd.exec(`modules.commit${label}`, modAddr, encodeFunctionData({ abi: writeAbi, functionName: "commitModule", args: [slot] }));
    }
    state.finalizedAt = new Date().toISOString(); saveState(state);
    if (!(await verify())) throw new Error("Verification failed after finalize.");
    console.log("\nModule slots committed. Next: hand ownership to your multisig (handover --final-owner 0x… --confirm).");
    return;
  }

  if (command === "handover") {
    const finalOwner = opt("final-owner");
    if (!finalOwner || !isAddress(finalOwner)) throw new Error("--final-owner <address> is required.");
    if (finalOwner.toLowerCase() === owner.toLowerCase()) throw new Error("Final owner equals the current owner.");
    const code = (await pub.getCode({ address: finalOwner })) ?? "0x";
    console.log(`  final owner ${finalOwner} ${code === "0x" ? "is a plain wallet (no contract code)" : "is a contract (multisig)"}`);
    if (!(await confirmTyped("HANDOVER V3"))) return;
    const snd = await needSender();
    for (const n of OWNED) {
      const a = addr(n); if (!a) throw new Error(`${n} is not deployed.`);
      const pending = (await pub.readContract({ address: a, abi: readAbi, functionName: "pendingOwner" })) as string;
      if (pending.toLowerCase() === finalOwner.toLowerCase()) { console.log(`  skip ${n} (already pending)`); continue; }
      await snd.exec(`${n}.transferOwnership`, a, encodeFunctionData({ abi: writeAbi, functionName: "transferOwnership", args: [finalOwner] }));
    }
    state.finalOwner = finalOwner; state.handoverStartedAt = new Date().toISOString(); saveState(state);
    console.log(`\nOwnership transfer started for ${OWNED.length} contracts. The new owner must call acceptOwnership() on each one.`);
    await verify();
  }
}

main().catch((e: unknown) => {
  console.error("\n❌ ", e instanceof Error ? e.message : String(e));
  process.exit(1);
});
