#!/usr/bin/env bun
/**
 * scripts/seed-demo-agent.ts
 *
 * Creates ONE clearly named public demo agent on a TESTNET (never mainnet) so the Agent Passport has something real
 * to show: it registers the agent with a pulserank-agent/v1 profile, a different wallet funds a full-duration stream,
 * the agent accepts it (first heartbeat), a third wallet settles it, both claim, and the funder labels the work.
 *
 *   FUNDER_PRIVATE_KEY=... DEMO_AGENT_PRIVATE_KEY=... KEEPER_PRIVATE_KEY=... \
 *   bun run scripts/seed-demo-agent.ts --rpc <url> --state <v3 state.json> --passport contracts/deployments/passport-<slug>.json \
 *       [--name pulserank-demo-research] [--display-name "PulseRank Demo Research"] [--amount 1000000] [--agent-id N] [--category 2]
 *
 * Three different wallets: the funder (the client), the demo agent, and a keeper. The funder needs the USDC; the
 * agent and the keeper need only gas. Takes about two minutes. Prints public addresses and transaction hashes only.
 */
import { readFileSync } from "fs";
import { resolve } from "path";
import { createPublicClient, createWalletClient, http, keccak256, parseAbi, parseEventLogs, stringToHex, toBytes, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { assertTestChain, chainFor, loadArtifact, ROOT } from "./circle-common";

const argv = process.argv.slice(2);
const opt = (n: string): string | undefined => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : undefined; };
const need = (n: string): Hex => { const v = process.env[n]; if (!v) throw new Error(`Set ${n} in the environment (a throwaway testnet key).`); return v as Hex; };
const RPC = opt("rpc"), STATE = opt("state"), PASSPORT = opt("passport");
if (!RPC || !STATE || !PASSPORT) throw new Error("Usage: bun run scripts/seed-demo-agent.ts --rpc <url> --state <state.json> --passport <passport-*.json>");

const NAME = opt("name") ?? "pulserank-demo-research";            // the registry allows a-z, 0-9, ".", "_", "-" (3 to 31 characters)
const DISPLAY_NAME = opt("display-name") ?? "PulseRank Demo Research";   // the readable name written in the profile file
const AMOUNT = BigInt(opt("amount") ?? "1000000");        // 1.00 USDC (6 decimals): the smallest size that counts as verified work
const CATEGORY = Number(opt("category") ?? "2");          // 2 = Research
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  if (!/^[a-z0-9._-]{3,31}$/.test(NAME)) throw new Error("The registry only accepts a-z, 0-9, \".\", \"_\" and \"-\" (3 to 31 characters).");
  if (/^smoke\d+$/i.test(NAME)) throw new Error("That name would be hidden as a test agent.");
  const probe = createPublicClient({ transport: http(RPC) });
  const chainId = await probe.getChainId();
  assertTestChain(chainId);
  const chain = chainFor(chainId, RPC!);
  const pub = createPublicClient({ chain, transport: http(RPC) });
  const funder = privateKeyToAccount(need("FUNDER_PRIVATE_KEY"));
  const agent = privateKeyToAccount(need("DEMO_AGENT_PRIVATE_KEY"));
  const keeper = privateKeyToAccount(need("KEEPER_PRIVATE_KEY"));
  if (new Set([funder.address, agent.address, keeper.address]).size !== 3) throw new Error("Use three different wallets (funder, demo agent, keeper).");
  const w = (account: typeof funder) => createWalletClient({ account, chain, transport: http(RPC) });

  const state = JSON.parse(readFileSync(resolve(ROOT, STATE!), "utf8")) as { chainId: number; params: { usdc: Hex }; addresses: Record<string, Hex> };
  const passport = JSON.parse(readFileSync(resolve(ROOT, PASSPORT!), "utf8")) as { chainId: number; contracts: { PulseWorkTags: Hex } };
  if (state.chainId !== chainId || passport.chainId !== chainId) throw new Error(`Files are for another chain than the RPC (${chainId}).`);
  const A = state.addresses, usdc = state.params.usdc;
  const streamAbi = loadArtifact("PulseStreamV3").abi, registryAbi = loadArtifact("PulseRegistryV3").abi;
  const erc20 = parseAbi(["function approve(address,uint256) returns (bool)"]);
  const tagsAbi = parseAbi(["function tagStream(address core, uint256 streamId, uint8 category)"]);
  const send = async (account: typeof funder, to: Hex, abi: unknown, fn: string, args: unknown[]) => {
    const hash = await w(account).writeContract({ address: to, abi: abi as never, functionName: fn, args, chain, account });
    const r = await pub.waitForTransactionReceipt({ hash });
    if (r.status !== "success") throw new Error(`${fn} failed (${hash})`);
    return r;
  };

  // 1. the agent and its self-declared profile file (data: link, so there is nothing to host)
  const profile = JSON.stringify({
    schema: "pulserank-agent/v1", name: DISPLAY_NAME, version: "1.0.0",
    description: "Public demo agent for PulseRank Agent Passports. It exists on a test network to show how counted work, proofs and receipts look. It is not a production agent.",
    categories: ["Research"], tags: ["demo", "testnet", "passport"],
    endpoints: { website: "https://www.pulserank.tech", docs: "https://www.pulserank.tech" },
  });
  const profileURI = `data:application/json,${encodeURIComponent(profile)}`;
  const profileHash = keccak256(toBytes(profile));
  const regArgs = [stringToHex(NAME, { size: 32 }), profileURI, profileHash, 0n, "0x0000000000000000000000000000000000000000"];
  let agentId: bigint;
  if (opt("agent-id")) {
    // Resume after an interrupted run: use the agent this wallet already registered, and check it really is the owner.
    agentId = BigInt(opt("agent-id")!);
    const a = (await pub.readContract({ address: A.PulseRegistryV3, abi: registryAbi, functionName: "getAgent", args: [agentId] })) as { owner: string };
    if (a.owner.toLowerCase() !== agent.address.toLowerCase()) throw new Error(`Agent #${agentId} is not owned by the demo agent wallet.`);
    console.log(`resuming with agent #${agentId} on chain ${chainId}`);
  } else {
    const sim = await pub.simulateContract({ address: A.PulseRegistryV3, abi: registryAbi, functionName: "registerAgent", args: regArgs, account: agent });
    agentId = sim.result;
    const reg = await send(agent, A.PulseRegistryV3, registryAbi, "registerAgent", regArgs);
    console.log(`registered agent #${agentId} "${NAME}" on chain ${chainId}\n  owner ${agent.address}\n  tx ${reg.transactionHash}`);
  }

  // 1b. an interrupted run can leave this funder's proposals waiting (they lock USDC): cancel them and take the refund back
  if (argv.includes("--cancel-stuck") || argv.includes("--only-cancel")) {
    const next = (await pub.readContract({ address: A.PulseStreamV3, abi: streamAbi, functionName: "nextStreamId" })) as bigint;
    let cancelled = 0;
    for (let id = next - 1n; id >= 1n && id > next - 60n; id--) {
      const st = (await pub.readContract({ address: A.PulseStreamV3, abi: streamAbi, functionName: "getStream", args: [id] })) as { status: number; agentId: bigint; funder: string };
      if (st.status !== 0 || st.agentId !== agentId || st.funder.toLowerCase() !== funder.address.toLowerCase()) continue;   // only this funder's own waiting proposals for this agent
      const r = await send(funder, A.PulseStreamV3, streamAbi, "cancelProposal", [id]);
      console.log(`cancelled waiting proposal #${id} ${r.transactionHash}`);
      cancelled++;
    }
    if (cancelled > 0) await send(funder, A.PulseStreamV3, streamAbi, "claimPayout", []);
    console.log(`${cancelled} waiting proposal(s) cancelled${cancelled > 0 ? " and the refund claimed" : ""}`);
    if (argv.includes("--only-cancel")) return;
  }

  // 2. a client (a different wallet) funds a full-duration stream; the agent accepts; a third wallet settles
  await send(funder, usdc, erc20, "approve", [A.PulseStreamV3, AMOUNT]);
  const prop = await send(funder, A.PulseStreamV3, streamAbi, "proposeStream", [{ agentId, totalAmount: AMOUNT, durationSecs: 60n, mode: 1, livenessBps: 10_000, agentBond: 0n }]);
  // The event is decoded with the ABI of the compiled contract itself, so a wrong hand-written signature cannot make it miss.
  const ev = parseEventLogs({ abi: streamAbi, eventName: "StreamProposed", logs: prop.logs })
    .filter((l) => l.address.toLowerCase() === A.PulseStreamV3.toLowerCase())
    .map((l) => l.args as unknown as { streamId: bigint; funder: Hex; agentId: bigint });
  if (ev.length !== 1 || ev[0].funder.toLowerCase() !== funder.address.toLowerCase() || ev[0].agentId !== agentId) throw new Error("Did not find exactly one StreamProposed for this funder and agent.");
  const streamId = ev[0].streamId;
  const acc = await send(agent, A.PulseStreamV3, streamAbi, "acceptStream", [streamId]);
  console.log(`stream #${streamId}: ${AMOUNT} base units, funded by ${funder.address}\n  proposed ${prop.transactionHash}\n  accepted ${acc.transactionHash} (first heartbeat)`);
  console.log("  waiting 65 s for the 60 second stream to run its full duration ...");
  await sleep(65_000);
  const settle = await send(keeper, A.PulseStreamV3, streamAbi, "settleStream", [streamId]);
  console.log(`  settled by a third wallet ${settle.transactionHash}`);
  await send(agent, A.PulseStreamV3, streamAbi, "claimPayout", []);
  await send(funder, A.PulseStreamV3, streamAbi, "claimPayout", []).catch(() => undefined);   // the funder may have nothing to claim

  // 3. the client labels the work (only the funder can)
  const tag = await send(funder, passport.contracts.PulseWorkTags, tagsAbi, "tagStream", [A.PulseStreamV3, streamId, CATEGORY]);
  console.log(`client label ${CATEGORY} set ${tag.transactionHash}`);
  console.log(`\nDONE chain ${chainId} agent #${agentId} stream #${streamId}`);
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
