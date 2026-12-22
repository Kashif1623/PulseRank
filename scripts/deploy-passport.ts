// Deploys the two Agent Passport helpers (PulseWorkTags and PulsePassportViews) next to an EXISTING PulseRank V3
// deployment. They hold no funds and change nothing in the V3 contracts. TESTNET / LOCAL ONLY: it signs with a
// throwaway key (LOCAL_TEST_PRIVATE_KEY) and refuses every chain that is not in the testnet allowlist.
//
//   bun run scripts/deploy-passport.ts --rpc <url>                 # dry run: reads the chain, sends nothing
//   bun run scripts/deploy-passport.ts --rpc <url> --confirm       # deploys after you type DEPLOY PASSPORT
//
// It writes contracts/deployments/passport-<network>.json, which turns that chain on in the passport page.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { createPublicClient, http, parseAbi, type Hex } from "viem";
import { LocalSender, ROOT, assertTestChain, chainFor, loadArtifact } from "./circle-common";

const argv = process.argv.slice(2);
const flag = (n: string) => argv.includes(`--${n}`);
const opt = (n: string): string | undefined => {
  const i = argv.indexOf(`--${n}`);
  return i >= 0 ? argv[i + 1] : undefined;
};

const RPC = opt("rpc");
const CONFIRM = flag("confirm");
if (!RPC) throw new Error("Pass --rpc <url> of a testnet or local chain.");

interface V3Record { network: string; chainId: number; contracts: Record<string, string> }

function findV3Record(chainId: number): { file: string; rec: V3Record } {
  const dir = resolve(ROOT, "contracts/deployments");
  for (const f of readdirSync(dir)) {
    if (!/^v3-.+\.json$/.test(f)) continue;
    const rec = JSON.parse(readFileSync(resolve(dir, f), "utf8")) as V3Record;
    if (rec.chainId === chainId) return { file: f, rec };
  }
  throw new Error(`No contracts/deployments/v3-*.json for chain ${chainId}. Deploy V3 there first.`);
}

const coreAbi = parseAbi([
  "function agentStreamCount(uint256) view returns (uint256)",
  "function scoreContract() view returns (address)",
  "function selfFunded(uint256) view returns (bool)",
  "function trancheEarned(uint256) view returns (uint256)",
  "function trancheRefunded(uint256) view returns (uint256)",
  "function unresolvedTrancheAmount(uint256) view returns (uint256)",
  "function registry() view returns (address)",
]);
const viewsAbi = parseAbi(["function core() view returns (address)", "function tags() view returns (address)"]);

async function main() {
  const probe = createPublicClient({ transport: http(RPC) });
  const chainId = await probe.getChainId();
  assertTestChain(chainId);
  const pub = createPublicClient({ chain: chainFor(chainId, RPC as string), transport: http(RPC) });
  const { file, rec } = findV3Record(chainId);
  const core = rec.contracts.PulseStreamV3 as Hex;
  const slug = file.replace(/^v3-/, "").replace(/\.json$/, "");
  const outFile = resolve(ROOT, `contracts/deployments/passport-${slug}.json`);

  console.log(`\nPulseRank Agent Passport helpers (${CONFIRM ? "deploy" : "dry run"}) on ${rec.network}, chain ${chainId}`);
  console.log("───────────────────────────────────────────────────────────");
  console.log(`  V3 record     : contracts/deployments/${file}`);
  console.log(`  stream core   : ${core}`);

  // Read-only preflight: the core must expose what the passport reader calls. A V3 build from before those
  // views existed would deploy fine and then revert on every read, so refuse it here.
  const code = await pub.getCode({ address: core });
  if (!code || code === "0x") throw new Error("There is no contract at the V3 stream address on this chain.");
  const probes: [string, () => Promise<unknown>][] = [
    ["agentStreamCount", () => pub.readContract({ address: core, abi: coreAbi, functionName: "agentStreamCount", args: [0n] })],
    ["scoreContract", () => pub.readContract({ address: core, abi: coreAbi, functionName: "scoreContract" })],
    ["selfFunded", () => pub.readContract({ address: core, abi: coreAbi, functionName: "selfFunded", args: [0n] })],
    ["trancheEarned", () => pub.readContract({ address: core, abi: coreAbi, functionName: "trancheEarned", args: [0n] })],
    ["unresolvedTrancheAmount", () => pub.readContract({ address: core, abi: coreAbi, functionName: "unresolvedTrancheAmount", args: [0n] })],
  ];
  for (const [name, call] of probes) {
    try { await call(); console.log(`  preflight     : core.${name}() ok`); }
    catch { throw new Error(`The V3 core on this chain has no ${name}(). It predates the passport views; redeploy V3 first.`); }
  }
  if (existsSync(outFile)) console.log(`  note          : ${outFile} exists and will be replaced`);

  const tagsArt = loadArtifact("PulseWorkTags");
  const viewsArt = loadArtifact("PulsePassportViews");
  console.log("  to deploy     : PulseWorkTags (no constructor), then PulsePassportViews(core, tags)");
  console.log("  no funds held, nothing in V3 changes, no owner.");

  if (!CONFIRM) { console.log("\nDry run only: nothing was sent. Re-run with --confirm to deploy."); return; }

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(`Testnet deployment on chain ${chainId}. Type DEPLOY PASSPORT to continue: `);
  rl.close();
  if (answer.trim() !== "DEPLOY PASSPORT") { console.log("Cancelled. Nothing was sent."); return; }

  const sender = await LocalSender.create(RPC as string);
  console.log(`  signer        : ${sender.address}`);
  const tags = await sender.deploy("PulseWorkTags", tagsArt.abi, tagsArt.bytecode.object as Hex, []);
  const views = await sender.deploy("PulsePassportViews", viewsArt.abi, viewsArt.bytecode.object as Hex, [core, tags.address]);

  // Verify what is on chain, not what we think we sent.
  const [vCore, vTags] = await Promise.all([
    pub.readContract({ address: views.address, abi: viewsAbi, functionName: "core" }),
    pub.readContract({ address: views.address, abi: viewsAbi, functionName: "tags" }),
  ]);
  if (vCore.toLowerCase() !== core.toLowerCase() || vTags.toLowerCase() !== tags.address.toLowerCase()) {
    throw new Error("PulsePassportViews is wired to the wrong core or tags. Do not use this deployment.");
  }
  const rcpt = await pub.getTransactionReceipt({ hash: views.txHash });
  writeFileSync(outFile, JSON.stringify({
    network: rec.network,
    chainId,
    deployedAt: new Date().toISOString().slice(0, 10),
    deployBlock: Number(rcpt.blockNumber),
    note: "Agent Passport helpers: client-attested work labels and the read-only passport reader. They hold no funds and change nothing in V3.",
    core,
    contracts: { PulseWorkTags: tags.address, PulsePassportViews: views.address },
    txs: { PulseWorkTags: tags.txHash, PulsePassportViews: views.txHash },
  }, null, 2) + "\n");
  console.log(`\n  wiring verified on chain. Wrote ${outFile}`);
}

main().catch((e: unknown) => { console.error("\nERROR:", e instanceof Error ? e.message : e); process.exit(1); });
