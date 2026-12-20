/**
 * Shared helpers for the Circle-signed mainnet scripts (deploy-v3-circle.ts, owner-ops-circle.ts).
 *
 * A `Sender` signs and sends two kinds of transactions: deploying a contract and calling a function.
 *  - CircleSender signs with your Circle developer-controlled wallet (no raw private key). Mainnet only.
 *  - LocalSender signs with a throwaway private key on a TESTNET or local chain. It exists so the exact same
 *    scripts can be rehearsed end to end before touching mainnet, and it refuses to run on Arc Mainnet.
 *
 * Arc Studio does not send mainnet transactions. Run these scripts yourself, on your own machine.
 */
import { existsSync, readFileSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import {
  createPublicClient, createWalletClient, defineChain, http, isAddress, type Abi, type Hex, type PublicClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { initiateDeveloperControlledWalletsClient } from "@circle-fin/developer-controlled-wallets";
import { initiateSmartContractPlatformClient } from "@circle-fin/smart-contract-platform";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const MAINNET_RPC = "https://rpc.mainnet.arc.io";
export const MAINNET_CHAIN_ID = 5042;
/** The Circle developer-controlled wallet that deployed and owns the live PulseRank contracts. */
export const DEFAULT_WALLET_ID = "95db8cf1-cfed-5301-92ab-f562aa2d284b";

export const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

// ── environment ──────────────────────────────────────────────────────────────

function readDotEnv(): Record<string, string> {
  const path = resolve(ROOT, ".env");
  if (!existsSync(path)) return {};
  const out: Record<string, string> = {};
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
  return out;
}
const dotEnv = readDotEnv();
export function optionalEnv(key: string): string | undefined { return process.env[key] ?? dotEnv[key]; }
export function needEnv(key: string): string {
  const v = optionalEnv(key);
  if (!v) throw new Error(`Missing ${key}. Set it in your environment or in ./.env.`);
  return v;
}

// ── project facts ────────────────────────────────────────────────────────────

export interface ProjectContracts {
  usdc: string;
  deployer: string;
  contracts: Record<string, { address: string }>;
}
export const project = JSON.parse(readFileSync(resolve(ROOT, "src/contracts.json"), "utf8")) as ProjectContracts;

/** Arc mainnet and Arc testnet: the native gas asset is USDC (18 decimals natively, 6 as the ERC-20). */
export const ARC_CHAIN_IDS: readonly number[] = [MAINNET_CHAIN_ID, 5042002];

/**
 * Chains where throwaway-key tooling (--local-test, the smoke test) may run: local dev chains and well-known
 * testnets only. Every other chain, including Base mainnet (8453) and Arc mainnet, is refused with no override.
 * To support another testnet, add its verified chain id to this list in code.
 */
export const TEST_CHAIN_IDS: readonly number[] = [31337, 1337, 5042002, 84532, 11155111, 421614, 11155420];

export function assertTestChain(chainId: number): void {
  if (chainId === MAINNET_CHAIN_ID) throw new Error("Refusing Arc Mainnet: throwaway-key tooling is for testnets only.");
  if (TEST_CHAIN_IDS.includes(chainId)) return;
  throw new Error(
    `Refusing chain ${chainId}: it is not a known testnet or local chain (${TEST_CHAIN_IDS.join(", ")}). `
    + "Throwaway keys must never touch a production chain such as Base mainnet (8453).",
  );
}

export function chainFor(id: number, rpc: string) {
  const arc = ARC_CHAIN_IDS.includes(id);
  return defineChain({
    id, name: id === MAINNET_CHAIN_ID ? "Arc" : arc ? `Arc-${id}` : `chain-${id}`,
    // Other EVM chains (for example Base) pay gas in ETH, never in USDC.
    nativeCurrency: arc ? { name: "USD Coin", symbol: "USDC", decimals: 18 } : { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [rpc] } },
  });
}

// ── forge artifacts ──────────────────────────────────────────────────────────

interface LinkRef { start: number; length: number }
interface Artifact {
  abi: Abi;
  bytecode: { object: string; linkReferences?: Record<string, Record<string, LinkRef[]>> };
}
export function loadArtifact(name: string): Artifact {
  const path = resolve(ROOT, `contracts/out/${name}.sol/${name}.json`);
  if (!existsSync(path)) throw new Error(`Missing artifact for ${name}. Run \`forge build\` first.`);
  return JSON.parse(readFileSync(path, "utf8")) as Artifact;
}

/** Fills the library placeholders of a forge artifact with deployed library addresses. */
export function linkedBytecode(artifact: Artifact, libraries: Record<string, Hex>): Hex {
  let obj = artifact.bytecode.object.replace(/^0x/, "");
  const refs = artifact.bytecode.linkReferences ?? {};
  for (const file of Object.keys(refs)) {
    for (const lib of Object.keys(refs[file])) {
      const addr = libraries[lib];
      if (!addr) throw new Error(`Bytecode needs library ${lib}, but no address was provided.`);
      for (const { start, length } of refs[file][lib]) {
        obj = obj.slice(0, start * 2) + addr.replace(/^0x/, "").toLowerCase() + obj.slice((start + length) * 2);
      }
    }
  }
  if (obj.includes("__$")) throw new Error("Bytecode still contains unlinked library placeholders.");
  if (obj.length < 200) throw new Error("Bytecode looks empty. Run `forge build`.");
  return `0x${obj}`;
}

// ── senders ──────────────────────────────────────────────────────────────────

export interface Sender {
  label: string;
  /** Address that signs and becomes msg.sender / the constructor's deployer. */
  address: Hex;
  deploy(name: string, abi: Abi, bytecode: Hex, args: unknown[]): Promise<{ address: Hex; txHash: Hex | "" }>;
  /** Sends a transaction calling `to` with `data`. Resolves when it is confirmed. */
  exec(label: string, to: Hex, data: Hex): Promise<Hex | "">;
}

const POLL_MS = 2_000;
const MAX_POLLS = 150;

export class CircleSender implements Sender {
  label: string;
  private constructor(public address: Hex, private walletId: string) { this.label = `Circle wallet ${walletId}`; }

  /** Looks the wallet up and refuses to continue unless it is the wallet recorded as this project's deployer. */
  static async create(expectedAddress: string): Promise<CircleSender> {
    const walletId = optionalEnv("CIRCLE_WALLET_ID") ?? DEFAULT_WALLET_ID;
    const wallets = initiateDeveloperControlledWalletsClient({
      apiKey: needEnv("CIRCLE_API_KEY"), entitySecret: needEnv("CIRCLE_ENTITY_SECRET"),
    });
    const wallet = (await wallets.getWallet({ id: walletId })).data?.wallet;
    if (!wallet) throw new Error(`Circle wallet ${walletId} not found for these credentials.`);
    if (wallet.address.toLowerCase() !== expectedAddress.toLowerCase()) {
      throw new Error(`Wallet ${walletId} is ${wallet.address}, but this project's deployer is ${expectedAddress}. Aborting.`);
    }
    return new CircleSender(wallet.address as Hex, walletId);
  }

  async deploy(name: string, abi: Abi, bytecode: Hex, args: unknown[]) {
    const scp = initiateSmartContractPlatformClient({
      apiKey: needEnv("CIRCLE_API_KEY"), entitySecret: needEnv("CIRCLE_ENTITY_SECRET"),
    });
    const res = await scp.deployContract({
      name, blockchain: "ARC", walletId: this.walletId,
      abiJson: JSON.stringify(abi), bytecode,
      constructorParameters: args.map(a => (typeof a === "bigint" ? a.toString() : a)) as never,
      fee: { type: "level", config: { feeLevel: "MEDIUM" } },
    });
    const contractId = res.data?.contractId;
    if (!contractId) throw new Error(`Circle did not return a contract id for ${name}.`);
    for (let i = 0; i < MAX_POLLS; i++) {
      await sleep(POLL_MS);
      const c = (await scp.getContract({ id: contractId })).data?.contract;
      if (!c) throw new Error("Contract not found while polling.");
      process.stdout.write(`\r    ${name}: ${c.status ?? "UNKNOWN"} (${i + 1}/${MAX_POLLS})   `);
      if (c.status === "FAILED") {
        throw new Error(`Deployment of ${name} failed: ${c.deploymentErrorReason ?? "unknown"} ${c.deploymentErrorDetails ?? ""}`.trim());
      }
      if (c.status === "COMPLETE") {
        console.log("");
        if (!c.contractAddress || !isAddress(c.contractAddress)) throw new Error(`No address returned for ${name}.`);
        return { address: c.contractAddress, txHash: (c.txHash ?? "") as Hex | "" };
      }
    }
    throw new Error(`Timed out waiting for ${name}. Check Circle Console before retrying; do NOT deploy it twice.`);
  }

  async exec(label: string, to: Hex, data: Hex) {
    const wallets = initiateDeveloperControlledWalletsClient({
      apiKey: needEnv("CIRCLE_API_KEY"), entitySecret: needEnv("CIRCLE_ENTITY_SECRET"),
    });
    const r = await wallets.createContractExecutionTransaction({
      walletId: this.walletId, contractAddress: to, callData: data,
      fee: { type: "level", config: { feeLevel: "MEDIUM" } },
    });
    const id = r.data?.id;
    if (!id) throw new Error(`No transaction id returned for ${label}: ${JSON.stringify(r.data)}`);
    for (let i = 0; i < MAX_POLLS; i++) {
      await sleep(POLL_MS);
      const tx = (await wallets.getTransaction({ id })).data?.transaction;
      const state = tx?.state ?? "UNKNOWN";
      process.stdout.write(`\r    ${label}: ${state} (${i + 1}/${MAX_POLLS})   `);
      if (state === "FAILED" || state === "CANCELLED" || state === "DENIED") throw new Error(`${label} ${state}: ${id}`);
      if (state === "COMPLETE" || state === "CONFIRMED") { console.log(""); return (tx?.txHash ?? "") as Hex | ""; }
    }
    throw new Error(`Timed out waiting for ${label} (${id}). Check Circle Console before retrying.`);
  }
}

export class LocalSender implements Sender {
  label: string;
  address: Hex;
  private pub: PublicClient;
  private wallet: ReturnType<typeof createWalletClient>;
  private account: ReturnType<typeof privateKeyToAccount>;
  private chain: ReturnType<typeof chainFor>;

  private constructor(rpc: string, chainId: number, pk: Hex) {
    this.chain = chainFor(chainId, rpc);
    this.account = privateKeyToAccount(pk);
    this.address = this.account.address;
    this.pub = createPublicClient({ chain: this.chain, transport: http(rpc) });
    this.wallet = createWalletClient({ account: this.account, chain: this.chain, transport: http(rpc) });
    this.label = `local test key ${this.address} on chain ${chainId}`;
  }

  /** Throwaway key on a testnet or local chain only. Refuses Arc Mainnet. */
  static async create(rpc: string): Promise<LocalSender> {
    const pk = needEnv("LOCAL_TEST_PRIVATE_KEY") as Hex;
    const probe = createPublicClient({ transport: http(rpc) });
    const chainId = await probe.getChainId();
    assertTestChain(chainId);
    return new LocalSender(rpc, chainId, pk);
  }

  async deploy(name: string, abi: Abi, bytecode: Hex, args: unknown[]) {
    const hash = await this.wallet.deployContract({ abi, bytecode, args, account: this.account, chain: this.chain });
    const rcpt = await this.pub.waitForTransactionReceipt({ hash });
    if (rcpt.status !== "success" || !rcpt.contractAddress) throw new Error(`Deployment of ${name} reverted.`);
    console.log(`    ${name}: ${rcpt.contractAddress}`);
    return { address: rcpt.contractAddress, txHash: hash };
  }

  async exec(label: string, to: Hex, data: Hex) {
    const hash = await this.wallet.sendTransaction({ to, data, account: this.account, chain: this.chain });
    const rcpt = await this.pub.waitForTransactionReceipt({ hash });
    if (rcpt.status !== "success") throw new Error(`${label} reverted.`);
    console.log(`    ${label}: ${hash.slice(0, 12)}…`);
    return hash;
  }
}
