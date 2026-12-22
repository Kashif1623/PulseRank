#!/usr/bin/env bun
/**
 * scripts/v3-smoke.ts
 *
 * Live smoke test of a deployed V3 suite on a TESTNET or local chain (never mainnet). It uses two throwaway keys:
 *   FUNDER_PRIVATE_KEY  funds the stream
 *   AGENT_PRIVATE_KEY   registers the agent, accepts the stream and settles
 * and checks the R6 behaviour end to end:
 *   1. a funder-only proposal records NO heartbeat
 *   2. the agent's accept records an INITIAL heartbeat (HeartbeatSent with the initial marker) and no score point
 *   3. the agent status view shows the running stream as Alive
 *   4. a 60 second stream cannot time out after it ends, and anyone can settle it
 *   5. payouts add up to the funded amount and both parties can claim
 *
 *   bun run scripts/v3-smoke.ts --rpc <url> --state contracts/deployments/<state>.json
 *
 * The funder needs at least 0.20 USDC and some gas on the chain; the agent needs gas. Takes about 90 seconds.
 * Refuses Arc Mainnet. Prints only public addresses and transaction hashes.
 */
import { readFileSync } from "fs";
import { resolve } from "path";
import {
  createPublicClient, createWalletClient, decodeEventLog, http, keccak256, parseAbi, stringToHex, toBytes, type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { ARC_CHAIN_IDS, assertTestChain, chainFor, loadArtifact, ROOT } from "./circle-common";

const argv = process.argv.slice(2);
const opt = (n: string): string | undefined => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : undefined; };
const need = (n: string): string => { const v = process.env[n]; if (!v) throw new Error(`Set ${n} in the environment (a throwaway testnet key).`); return v; };

const RPC = opt("rpc"); const STATE = opt("state");
if (!RPC || !STATE) throw new Error("Usage: bun run scripts/v3-smoke.ts --rpc <url> --state <state.json>");

const MARKER = keccak256(toBytes("pulserank.heartbeat.initial"));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const results: [string, boolean, string][] = [];
const check = (label: string, ok: boolean, detail = "") => { results.push([label, ok, detail]); console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? ": " + detail : ""}`); };

async function main() {
  const probe = createPublicClient({ transport: http(RPC) });
  const chainId = await probe.getChainId();
  assertTestChain(chainId); // throwaway keys never touch a production chain
  const chain = chainFor(chainId, RPC!);
  const pub = createPublicClient({ chain, transport: http(RPC) });
  const funder = privateKeyToAccount(need("FUNDER_PRIVATE_KEY") as Hex);
  const agent = privateKeyToAccount(need("AGENT_PRIVATE_KEY") as Hex);
  if (funder.address === agent.address) throw new Error("Use two different keys: a self-funded stream would skip the accept step.");
  const fw = createWalletClient({ account: funder, chain, transport: http(RPC) });
  const aw = createWalletClient({ account: agent, chain, transport: http(RPC) });

  const state = JSON.parse(readFileSync(resolve(ROOT, STATE!), "utf8")) as { chainId: number; params: { usdc: Hex }; addresses: Record<string, Hex> };
  if (state.chainId !== chainId) throw new Error(`State is for chain ${state.chainId}, the RPC is chain ${chainId}.`);
  const A = state.addresses;
  const usdc = state.params.usdc;
  const streamAbi = loadArtifact("PulseStreamV3").abi;
  const registryAbi = loadArtifact("PulseRegistryV3").abi;
  const scoreAbi = parseAbi(["function scoreOf(uint256) view returns (uint256)"]);
  const viewsAbi = parseAbi([
    "function agentOverview(uint256,uint256) view returns ((uint8 liveness,uint256 lastHeartbeatAt,uint256 nextDeadline,uint256 runningStreams,uint256 pausedStreams,uint256 awaitingSettlement,uint256 taskStreams,uint256 totalStreams,uint256 scanned,uint256 nextEnd))",
  ]);
  const erc20 = parseAbi(["function approve(address,uint256) returns (bool)", "function balanceOf(address) view returns (uint256)"]);
  const hbEvent = parseAbi(["event HeartbeatSent(uint256 indexed streamId, uint256 timestamp, uint256 earnedAmount, bytes32 statusHash)"]);

  console.log(`V3 smoke test on chain ${chainId}\n  funder ${funder.address}\n  agent  ${agent.address}`);
  const send = async (w: typeof fw, to: Hex, abi: unknown, fn: string, args: unknown[]) => {
    const hash = await w.writeContract({ address: to, abi: abi as never, functionName: fn, args: args, chain, account: w.account });
    return pub.waitForTransactionReceipt({ hash });
  };
  const proposedEvent = parseAbi(["event StreamProposed(uint256 indexed streamId, address indexed funder, uint256 indexed agentId, uint256 totalAmount, uint64 durationSecs, uint8 mode, uint16 livenessBps, uint256 agentBond)"]);
  const hbLogs = (r: Awaited<ReturnType<typeof pub.waitForTransactionReceipt>>) =>
    r.logs.filter((l) => l.address.toLowerCase() === A.PulseStreamV3.toLowerCase()).flatMap((l) => {
      try { const d = decodeEventLog({ abi: hbEvent, data: l.data, topics: l.topics }); return [d.args]; } catch { return []; }
    });

  // 1. agent identity (re-use when this key already registered one)
  const name = stringToHex(`smoke${Date.now() % 1_000_000}`, { size: 32 });
  const regArgs = [name, "ipfs://smoke", `0x${"00".repeat(32)}`, 0n, "0x0000000000000000000000000000000000000000"];
  // Simulate first: it returns the agentId the registration will get.
  const sim = await pub.simulateContract({ address: A.PulseRegistryV3, abi: registryAbi, functionName: "registerAgent", args: regArgs, account: agent });
  const agentId = sim.result as bigint;
  const reg = await send(aw, A.PulseRegistryV3, registryAbi, "registerAgent", regArgs);
  check("agent registered", agentId > 0n, `agentId ${agentId}, tx ${reg.transactionHash}`);

  // 2. a 60 second stream of 0.20 USDC, Strict mode (mode 1)
  const total = BigInt(opt("amount") ?? "200000"); // USDC base units (6 decimals); the protocol minimum is 200000
  await send(fw, usdc, erc20, "approve", [A.PulseStreamV3, total]);
  const propose = await send(fw, A.PulseStreamV3, streamAbi, "proposeStream", [{ agentId, totalAmount: total, durationSecs: 60n, mode: 1, livenessBps: 10_000, agentBond: 0n }]);
  // Read the id from THIS transaction's StreamProposed event (a shared counter could point at someone else's stream).
  const proposed = propose.logs.filter((l) => l.address.toLowerCase() === A.PulseStreamV3.toLowerCase()).flatMap((l) => {
    try { const d = decodeEventLog({ abi: proposedEvent, data: l.data, topics: l.topics }); return [d.args]; } catch { return []; }
  });
  if (propose.status !== "success" || proposed.length !== 1) throw new Error("The proposal did not emit exactly one StreamProposed event.");
  if (proposed[0].funder.toLowerCase() !== funder.address.toLowerCase()) throw new Error("StreamProposed names a different funder.");
  const streamId = proposed[0].streamId;
  check("funder-only proposal records no heartbeat", hbLogs(propose).length === 0, `stream ${streamId}`);

  // 3. the agent accepts: that transaction is the first heartbeat
  const accept = await send(aw, A.PulseStreamV3, streamAbi, "acceptStream", [streamId]);
  const hb = hbLogs(accept);
  check("accept records one initial heartbeat", hb.length === 1 && hb[0].statusHash === MARKER, `${hb.length} event(s)`);
  const score = (await pub.readContract({ address: A.PulseScoreV3, abi: scoreAbi, functionName: "scoreOf", args: [agentId] }));
  check("initial heartbeat earns no score point", score === 400n, `score ${score}`);

  // 4. live status from the chain
  const views = (await pub.readContract({ address: A.PulseStreamV3, abi: streamAbi, functionName: "streamViews" })) as Hex;
  const ov = (await pub.readContract({ address: views, abi: viewsAbi, functionName: "agentOverview", args: [agentId, 20n] })) as { liveness: number; runningStreams: bigint; lastHeartbeatAt: bigint };
  check("status view: agent is Alive with 1 running stream", ov.liveness === 1 && ov.runningStreams === 1n, `liveness ${ov.liveness}, running ${ov.runningStreams}`);

  // 5. wait for the end, then anyone can settle; a finished stream is not timed out
  console.log("  waiting 65 s for the 60 second stream to end ...");
  await sleep(65_000);
  const timedOut = (await pub.readContract({ address: A.PulseStreamV3, abi: streamAbi, functionName: "isTimedOut", args: [streamId] })) as boolean;
  check("finished stream is not timed out", timedOut === false);
  // R6: anyone may settle a finished stream. Prove it from a third wallet that is neither funder nor agent.
  const keeperKey = process.env.KEEPER_PRIVATE_KEY as Hex | undefined;
  if (keeperKey) {
    const keeper = privateKeyToAccount(keeperKey);
    if (keeper.address === funder.address || keeper.address === agent.address) throw new Error("KEEPER_PRIVATE_KEY must be a third wallet.");
    const kw = createWalletClient({ account: keeper, chain, transport: http(RPC) });
    await send(kw, A.PulseStreamV3, streamAbi, "settleStream", [streamId]);
    const st = (await pub.readContract({ address: A.PulseStreamV3, abi: streamAbi, functionName: "getStream", args: [streamId] })) as { status: number };
    check("a third wallet settled the finished stream", st.status === 3, `status ${st.status} (3 = Completed)`);
  } else {
    console.log("WARN  KEEPER_PRIVATE_KEY not set: settling as the funder, so public settlement is NOT proven by this run.");
    await send(fw, A.PulseStreamV3, streamAbi, "settleStream", [streamId]);
  }
  const pa = (await pub.readContract({ address: A.PulseStreamV3, abi: streamAbi, functionName: "pendingPayouts", args: [agent.address] })) as bigint;
  const pf = (await pub.readContract({ address: A.PulseStreamV3, abi: streamAbi, functionName: "pendingPayouts", args: [funder.address] })) as bigint;
  check("payouts add up to the funded amount", pa + pf === total, `agent ${pa} + funder ${pf} = ${pa + pf}`);
  const scoreAfter = (await pub.readContract({ address: A.PulseScoreV3, abi: scoreAbi, functionName: "scoreOf", args: [agentId] }));
  check("no score loss after the stream ended", scoreAfter === 400n, `score ${scoreAfter}`);

  // 6. both claim; the wallets' USDC grows by exactly their payouts
  const before = [(await pub.readContract({ address: usdc, abi: erc20, functionName: "balanceOf", args: [agent.address] })), (await pub.readContract({ address: usdc, abi: erc20, functionName: "balanceOf", args: [funder.address] }))];
  if (pa > 0n) await send(aw, A.PulseStreamV3, streamAbi, "claimPayout", []);
  if (pf > 0n) await send(fw, A.PulseStreamV3, streamAbi, "claimPayout", []);
  const after = [(await pub.readContract({ address: usdc, abi: erc20, functionName: "balanceOf", args: [agent.address] })), (await pub.readContract({ address: usdc, abi: erc20, functionName: "balanceOf", args: [funder.address] }))];
  const dA = after[0] - before[0], dF = after[1] - before[1];
  // On Arc, gas is paid in USDC, so a wallet gains its payout minus the claim's gas; elsewhere the gain is exact.
  const claimsOk = ARC_CHAIN_IDS.includes(chainId) ? dA > 0n && dA <= pa && dF <= pf : dA === pa && dF === pf;
  check("claims paid out the payouts", claimsOk, `agent +${dA} of ${pa}, funder +${dF} of ${pf}`);
  const failed = results.filter((r) => !r[1]).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  if (failed) process.exitCode = 1;
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
