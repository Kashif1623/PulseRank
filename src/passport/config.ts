// Which chains can show a passport. A chain is enabled only when BOTH its V3 deployment record and its passport
// helper record exist in contracts/deployments. Dropping a new passport-<chain>.json there (written by
// scripts/deploy-passport.ts) turns the chain on with no code change. Mainnets are never listed here until a
// V3 deployment is added for them by their owner.
import { createPublicClient, defineChain, http, type Address, type PublicClient } from "viem";
import { requireChain } from "../onchain-facts";

interface V3Record {
  chainId: number;
  usdc?: string;
  contracts: Record<string, string>;
}
interface HelperRecord {
  chainId: number;
  /** Block the helper contracts were deployed in (informational). */
  deployBlock?: number;
  contracts: Record<string, string>;
}

const v3Files = import.meta.glob("../../contracts/deployments/v3-*.json", { eager: true, import: "default" }) as Record<string, V3Record>;
const helperFiles = import.meta.glob("../../contracts/deployments/passport-*.json", { eager: true, import: "default" }) as Record<string, HelperRecord>;

export interface PassportChain {
  chainId: number;
  name: string;
  isTestnet: boolean;
  core: Address;
  registry: Address;
  passportViews: Address;
  workTags: Address;
}

const addr = (v: string | undefined): Address | null => (v && /^0x[0-9a-fA-F]{40}$/.test(v) ? (v as Address) : null);

function build(): { enabled: PassportChain[]; pending: { chainId: number; name: string }[] } {
  const helpers = new Map<number, HelperRecord>();
  for (const h of Object.values(helperFiles)) helpers.set(h.chainId, h);
  const enabled: PassportChain[] = [];
  const pending: { chainId: number; name: string }[] = [];
  for (const v of Object.values(v3Files)) {
    const meta = requireChain(v.chainId);
    const core = addr(v.contracts.PulseStreamV3);
    const registry = addr(v.contracts.PulseRegistryV3);
    if (!core || !registry) continue;
    const h = helpers.get(v.chainId);
    const views = addr(h?.contracts.PulsePassportViews);
    const tags = addr(h?.contracts.PulseWorkTags);
    if (views && tags) {
      enabled.push({ chainId: v.chainId, name: meta.name, isTestnet: meta.isTestnet, core, registry, passportViews: views, workTags: tags });
    } else {
      pending.push({ chainId: v.chainId, name: meta.name });
    }
  }
  enabled.sort((a, b) => a.chainId - b.chainId);
  return { enabled, pending };
}

const built = build();
export const PASSPORT_CHAINS: readonly PassportChain[] = built.enabled;
/** Chains that have a V3 deployment but no passport helpers yet: the page says so instead of failing. */
export const PASSPORT_PENDING_CHAINS: readonly { chainId: number; name: string }[] = built.pending;

export function passportChain(chainId: number): PassportChain | undefined {
  return PASSPORT_CHAINS.find((c) => c.chainId === chainId);
}

const clients = new Map<number, PublicClient>();

/** A read-only client straight from the chain registry's public RPC: no wallet and no wagmi config needed. */
export function readClient(chainId: number): PublicClient {
  const hit = clients.get(chainId);
  if (hit) return hit;
  const meta = requireChain(chainId);
  const chain = defineChain({
    id: chainId,
    name: meta.name,
    nativeCurrency: { name: meta.nativeCurrency.symbol, symbol: meta.nativeCurrency.symbol, decimals: meta.nativeCurrency.decimals },
    rpcUrls: { default: { http: [...meta.rpcUrls] } },
  });
  const c = createPublicClient({ chain, transport: http(meta.rpcUrls[0], { batch: { wait: 20 } }) }) as PublicClient;
  clients.set(chainId, c);
  return c;
}
