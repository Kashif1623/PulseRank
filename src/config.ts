/**
 * wagmi configuration
 * Built with Arc Studio — https://studio.arc.io
 */

import { http, fallback, createConfig, createStorage } from 'wagmi'
import { mainnet } from 'wagmi/chains'
import { arcTestnet, baseSepolia } from 'viem/chains'
import { defineChain, type Transport } from 'viem'
import { injected } from 'wagmi/connectors'
import { getDefaultConfig } from 'connectkit'
import { registerChain } from './tracing'

// ── RPC providers for Arc Mainnet ────────────────────────────────────────────
// Alchemy is the primary when configured; Circle's public endpoint is the automatic fallback.
// Alchemy keys are public in a browser app (Vite ships every VITE_ value), so restrict the key to
// your domains in the Alchemy dashboard.
const ARC_PUBLIC_RPC = 'https://rpc.mainnet.arc.io'

function httpsUrl(raw: string | undefined): string | undefined {
  const v = raw?.trim();
  return v && /^https:\/\//i.test(v) ? v : undefined;
}

const alchemyKey = import.meta.env.VITE_ALCHEMY_API_KEY?.trim();
const ALCHEMY_ARC_URL =
  httpsUrl(import.meta.env.VITE_ALCHEMY_ARC_MAINNET_URL) ??
  (alchemyKey ? `https://arc-mainnet.g.alchemy.com/v2/${alchemyKey}` : undefined);
const ARC_FALLBACK_URL = httpsUrl(import.meta.env.VITE_ARC_FALLBACK_RPC_URL) ?? ARC_PUBLIC_RPC;

// Arc Mainnet (chain ID 5042) — USDC as gas token
export const arcMainnet = defineChain({
  id: 5042,
  name: 'Arc',
  nativeCurrency: { name: 'USD Coin', symbol: 'USDC', decimals: 18 },
  // Public endpoint only: this is what wallets see when adding the chain, so it never carries a key.
  rpcUrls: { default: { http: [ARC_PUBLIC_RPC] } },
  blockExplorers: { default: { name: 'Arc Explorer', url: 'https://explorer.arc.io' } },
  // Multicall3 is deployed at the canonical address on Arc Mainnet. Declaring it lets wagmi batch the many small
  // contract reads of one page into a single eth_call instead of one request each (the public RPC allows only a
  // few requests per second).
  contracts: { multicall3: { address: '0xcA11bde05977b3631167028862bE2a173976CA11', blockCreated: 0 } },
})

// Pre-register chain RPC URLs so trace events show correct chain names immediately
registerChain(arcTestnet.id, arcTestnet.rpcUrls.default.http[0])
registerChain(baseSepolia.id, baseSepolia.rpcUrls.default.http[0])
registerChain(arcMainnet.id, ARC_PUBLIC_RPC)
if (ALCHEMY_ARC_URL) registerChain(arcMainnet.id, ALCHEMY_ARC_URL)
if (ARC_FALLBACK_URL !== ARC_PUBLIC_RPC) registerChain(arcMainnet.id, ARC_FALLBACK_URL)

// ── Cooldown: skip a failing provider for a while instead of waiting for it on every call ───────
const COOLDOWN_MS = 60_000

/** True for "the provider is unavailable or out of credits" (not for reverts or bad requests). */
function isProviderOutage(error: unknown): boolean {
  let e: unknown = error
  for (let depth = 0; e && depth < 6; depth++) {
    const err = e as { name?: string; status?: number; code?: number; message?: string; cause?: unknown }
    if (typeof err.status === 'number' && (err.status === 429 || err.status >= 500)) return true
    if (err.name === 'TimeoutError' || err.name === 'HttpRequestError' && err.status === undefined) return true
    if (err.code === 429) return true
    const msg = err.message ?? ''
    if (/failed to fetch|networkerror|network request failed|load failed/i.test(msg)) return true
    if (/(exceeded|reached).{0,60}(capacity|compute units|rate limit|monthly|limit)|too many requests|rate.?limit/i.test(msg)) return true
    e = err.cause
  }
  return false
}

/** Wraps a transport: after an outage-type failure it throws immediately for COOLDOWN_MS, so viem's
 *  fallback() moves straight to the next provider. Reverts and bad requests never start a cooldown. */
function withCooldown(inner: Transport, cooldownMs = COOLDOWN_MS): Transport {
  return (params) => {
    const transport = inner(params)
    let pausedUntil = 0
    return {
      ...transport,
      request: (async (args: Parameters<typeof transport.request>[0]) => {
        if (Date.now() < pausedUntil) throw new Error('RPC provider paused after a recent failure; using the next provider')
        try {
          return await transport.request(args)
        } catch (error) {
          if (isProviderOutage(error)) pausedUntil = Date.now() + cooldownMs
          throw error
        }
      }),
    }
  }
}

// Order is fixed (rank: false): Alchemy first, then the Arc endpoint. With no Alchemy URL configured
// the app behaves exactly as before, with the Arc endpoint only.
const arcMainnetTransport: Transport = ALCHEMY_ARC_URL
  ? fallback(
      [
        withCooldown(http(ALCHEMY_ARC_URL, { timeout: 8_000, retryCount: 1, retryDelay: 300 })),
        http(ARC_FALLBACK_URL, { timeout: 15_000, retryCount: 3, retryDelay: 600 }),
      ],
      { rank: false, retryCount: 1 },
    )
  : http(ARC_FALLBACK_URL)

// WalletConnect (mobile wallets, QR code). Needs a free project ID from https://cloud.reown.com and the
// site domain added to that project's allowlist. Without it, only browser-extension wallets are offered.
const WC_PROJECT_ID = import.meta.env.VITE_WALLETCONNECT_PROJECT_ID?.trim()

/**
 * Wallet connection state (wagmi + WalletConnect session keys) lives in this storage. Mobile in-app browsers
 * and private modes can block or wipe localStorage, so fall back to sessionStorage and then memory instead of
 * throwing, which would otherwise drop the connection every time the user comes back from the wallet app.
 */
const memoryStore = new Map<string, string>()
function pickStorage(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> {
  for (const name of ['localStorage', 'sessionStorage'] as const) {
    try {
      const store = window[name]
      const probe = '__pulserank_probe__'
      store.setItem(probe, '1')
      store.removeItem(probe)
      return store
    } catch { /* try the next one */ }
  }
  return {
    getItem: key => memoryStore.get(key) ?? null,
    setItem: (key, value) => { memoryStore.set(key, value) },
    removeItem: key => { memoryStore.delete(key) },
  }
}

// WalletConnect checks that the app metadata matches the page it runs on, so use the real origin
// (www.pulserank.tech and the vercel.app preview must both be allowed in the Reown dashboard).
const APP_ORIGIN = typeof window !== 'undefined' ? window.location.origin : 'https://www.pulserank.tech'

export const config = createConfig({
  ...getDefaultConfig({
    // App metadata — shown in WalletConnect modal and mobile wallet popups
    appName:        'PulseRank',
    appDescription: 'Autonomous AI agent monitoring and escrow protocol on Arc Mainnet.',
    appUrl:         APP_ORIGIN,
    appIcon:        `${APP_ORIGIN}/logo.svg`,
    walletConnectProjectId: WC_PROJECT_ID || 'pulserank', // 'pulserank' is only a placeholder: WalletConnect stays off without a real ID

    // Base Sepolia is here only so a wallet can sign V3 test-network transactions (Funder > V3). Nothing on Arc Mainnet reads it.
    chains: [arcMainnet, arcTestnet, mainnet, baseSepolia],
    // With a real project ID, ConnectKit's default wallet list is used (WalletConnect, Coinbase, browser wallets).
    ...(WC_PROJECT_ID ? {} : { connectors: [injected()] }),
    transports: {
      [arcMainnet.id]: arcMainnetTransport,
      [arcTestnet.id]: http(),
      [baseSepolia.id]: http(),
      [mainnet.id]:    http(),
    },
  }),
  storage: createStorage({ storage: pickStorage() }),
})
