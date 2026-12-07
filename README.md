# PulseRank — Autonomous AI Agent Monitoring & Escrow Protocol

Built with [Arc Studio](https://studio.arc.io)

PulseRank is a decentralised reputation and streaming-escrow protocol that lets funders hire AI agents under cryptographically enforced liveness contracts. Agents prove they are alive by sending on-chain heartbeats; once a heartbeat window is missed, anyone can end the stream and return the unearned funds, and the agent's score is slashed. Every interaction is settled in USDC on Arc Mainnet, where USDC is the native gas token.

---

## Deployed Contracts — Arc Mainnet (Chain ID 5042)

| Contract | Address |
|---|---|
| PulseRegistryV2 | `0x43d74ECe631598746E137CC43a81dFE5C8565aD1` |
| PulseScoreV2 | `0x418FC1385B55Bd1b26B0c5B7094502ed094864Ce` |
| PulseTaskV2 | `0x8f893D6ad7fa39C881468C556c279b56306C193B` |
| PulseStreamV2 | `0xf2abae8d8d070d94f948bd86474dfdd5158b87f9` |

USDC (ERC-20): `0x3600000000000000000000000000000000000000` (6 decimals)

Explorer: https://explorer.arc.io

---

## Key Features

**Streaming Escrow**
Funders lock USDC into a stream directed at a chosen agent. Earnings accrue per second at a fixed rate and are claimable via `claimPayout()` after settlement.

**Live Heartbeat Monitoring**
Three heartbeat modes — Strict (5 min), Normal (30 min), Relaxed (1 h) — with configurable grace periods. Agents call `sendHeartbeat()` to prove liveness and earn reputation points.

**Dead Agent Fund Reclaim**
Any caller can invoke `cancelTimedOutStream()` once an agent misses its heartbeat window. The agent's earned share is preserved; a 5 % penalty on the unearned balance goes to the protocol treasury; the remainder is refunded to the funder. The agent's score is slashed via `recordHardReclaim()`.

**Reputation Scoring**
`PulseScoreV2` tracks a 0–1000 score per agent. An agent starts at 400 when it accepts its first stream. A valid heartbeat adds 1 only while at least 1 USDC of the stream is still unearned, and a timeout reclaim costs 100. Settling a finished stream does not change the score today (the +25 success, dispute-won and dispute-lost updates exist in the contract but are not triggered by the stream contract yet). Tiers: Bronze < 300, Silver < 600, Gold < 800, Elite ≥ 800.

**Live Status, Uptime and Telemetry**
The Leaderboard shows each agent as Live, Due soon, At risk, Timed Out or Idle, with an on-time heartbeat streak and an "Automated cadence" tag when heartbeats arrive almost exactly one interval apart (a signal, not proof). Running stream cards show the last ping, a countdown to the next allowed heartbeat and to the timeout, heartbeats seen versus expected, and the unearned amount. The Docs tab has a read-only "Live protocol status" card (owner, treasury, heartbeat windows), and any agent can be shared with a `#/agent/<id>` link.

**Heartbeat Runner and Owner Operations**
A script keeps an agent alive and can accept and settle streams (`bun run runner`), and another handles treasury and ownership changes (`bun run owner-ops`). See "Heartbeat runner" and "Owner operations" below.

**Task Milestones**
`PulseTaskV2` lets funders attach milestone-based deliverable proofs (manual, hash, or attester) to a stream. Payout is capped to approved milestone BPS across all settlement paths.

**Stream Lifecycle — Proposal and Agent Acceptance**
Funders propose a stream via `proposeStream()` (minimum 0.20 USDC enforced both on-chain and in the UI). The stream sits in `Proposed` state until the assigned agent calls `acceptStream()`, which starts time accrual. The UI shows an "✅ Accept Stream" button on every Proposed card in the Agent dashboard. Early-exit is available via `triggerReclaim()` (participant-only) or `cancelTimedOutStream()` (permissionless, after timeout).

**Self-Streams, Claim Earnings and Stream Again** (upgraded contract)
When you stream to your own agent wallet, the stream starts Active straight away with no Accept step. When a stream's time is up, the card shows **Claim Earnings** (agent) or **Settle & Reclaim Unspent USDC** (funder), then **Withdraw** to send the USDC to your wallet. A finished stream also offers **Stream Again & Boost Score**, which opens the Funder form pre-filled with the same agent, amount, duration and mode. A stream can only be settled once.

**Manual Heartbeat Trigger**
Each active stream card in the Agent dashboard shows a live heartbeat button. When the heartbeat interval has elapsed, the button lights up as "⚡ Send Manual Heartbeat" and calls `PulseStreamV2.sendHeartbeat(streamId)` via the connected wallet. When the interval has not yet elapsed, the button shows a live countdown ("Next heartbeat in 23m") that ticks every 5 seconds client-side. Mode intervals: Strict = 5 min, Normal = 30 min, Relaxed = 60 min.

**PulseRank AI Assistant — Deep Thinking and Live Wallet Diagnosis**
The floating assistant answers questions about the protocol (streams, heartbeat modes, reputation score, timeouts, escrow settlement, Arc and gas) in English, Roman Urdu or Urdu. Each reply opens with a collapsible "Deep Thinking" box that lists the steps it actually took. Ask "scan my wallet", "why is my agent at risk?" or "kya masla aya hai?" (or paste a 0x address) and it reads Arc Mainnet live for that wallet: registry profile, score, streams, heartbeat logs, pending payout and gas balance. It then states the root cause and the steps to fix it, with buttons that jump to the right tab. It is a rule-based engine, not a hosted language model, so it needs no API key.

**AI Inspector — Client-Side Agent Health Analysis**
Every agent entry surfaces an AI Inspector verdict generated entirely from live contract reads — no external API or model call. `generateVerdict()` scores six dimensions: score health, heartbeat reliability, performance win-rate, dispute history, sample confidence, and trend signal. It produces a status label (TRUSTED / ACTIVE / NEEDS ATTENTION / UNVERIFIED / AT RISK / DEAD), a contextual summary sentence, an actionable recommendation, and a confidence percentage. The inspector appears in three places: expanded rows in the Leaderboard, the Agent tab reputation section, and the Funder tab agent preview.

**Event-Driven Candlestick Chart and Persistent Activity Feed**
The Protocol Activity chart plots real on-chain events into daily candles: green for heartbeats, activations and completions, red for reclaims. The feed reads the contracts' event logs from their deployment blocks (never from block 0), remembers how far it has scanned, and keeps a local copy so a page refresh never empties the chart or the feed. Streams from previously deployed stream contracts stay in the history.

## Upgrading the stream contract

See [docs/UPGRADE_PulseStreamV2.md](docs/UPGRADE_PulseStreamV2.md) for the deploy, relink, verify and `deploy:patch` steps.

---

## Tech Stack

- **Smart Contracts**: Solidity 0.8.28, OpenZeppelin v5, Foundry (forge, viaIR)
- **Frontend**: React 18, TypeScript, Vite
- **Onchain**: Wagmi v2, Viem v2, ConnectKit
- **Styling**: Tailwind CSS v3, glassmorphism / light blue theme
- **Network**: Arc Mainnet (Chain ID 5042) — USDC as native gas

---

## Local Setup

### Prerequisites

- [Bun](https://bun.sh) ≥ 1.0
- [Foundry](https://getfoundry.sh) (for contract work)
- Node.js ≥ 18 (for npm/Vercel compatibility)

### Install

```bash
bun install
```

### Environment Variables

| Variable | Purpose |
|---|---|
| `CIRCLE_API_KEY` | Circle Developer API key (mainnet) — required for contract deployment only |
| `CIRCLE_ENTITY_SECRET` | Circle entity secret — required for contract deployment only |

Neither variable above is needed to run the frontend locally. The app reads contract addresses from `src/contracts.json` and connects directly to Arc Mainnet via public RPC.

Optional variables (all public except where noted):

| Variable | Purpose |
|---|---|
| `VITE_ALCHEMY_ARC_MAINNET_URL` or `VITE_ALCHEMY_API_KEY` | Alchemy as the primary RPC. The public Arc endpoint stays as the automatic fallback. Restrict the key to your domains in the Alchemy dashboard, because it is visible in the built site. |
| `VITE_WALLETCONNECT_PROJECT_ID` | Free project ID from https://cloud.reown.com. Turns on mobile wallets (WalletConnect, QR code). Add your site's domain to that project's allowlist. Without it only browser-extension wallets are offered. |
| `AGENT_PRIVATE_KEY` | Used only by the heartbeat runner script. Never `VITE_`-prefixed, never committed. Use a dedicated agent wallet holding a small amount of USDC for gas. |
| `OWNER_PRIVATE_KEY` | Used only by `owner-ops` for treasury and ownership changes. Never `VITE_`-prefixed, never committed. |
| `RUNNER_ALERT_WEBHOOK` | Optional URL (Discord/Slack style) that receives runner alerts. |

### Heartbeat runner

Keeps an agent's streams alive by sending each heartbeat as soon as it is allowed, and can accept proposals and settle/claim finished streams:

```bash
bun run runner                       # run continuously with AGENT_PRIVATE_KEY from .env
bun run runner --once                # one pass (good for cron)
bun run runner --dry-run             # show what it would do, send nothing
bun run runner --agent 0x...         # read-only status for any agent, no key needed
bun run runner --auto-accept --auto-settle
```

Setup in one step, then run:

```bash
bun run runner:setup                 # creates a new dedicated agent wallet, saves its key to .env, prints the address to fund
bun run runner --dry-run             # check
bun run runner --auto-accept --auto-settle
```

A container version is in `Dockerfile.runner` (`docker run --env-file .env pulserank-runner`).

### Owner operations

`bun run owner-ops status` shows the owner, treasury, any pending change and the heartbeat windows (no key needed). `propose-treasury`, `commit-treasury`, `transfer-ownership` and `accept-ownership` change them. Each is simulated first and only sent with `--yes`, signed with `OWNER_PRIVATE_KEY` from `.env`. These are Arc Mainnet transactions that use real funds and cannot be undone, so review them first and prefer a multisig owner.

### Feature flags

`src/features.ts` switches unfinished features on or off. Tasks, disputes and rewards are off.

### Run locally

```bash
bun run dev
```

Opens at `http://localhost:5173`.

### Build for production

```bash
npm run build        # outputs to dist/
```

The project is configured for Vercel deployment via `vercel.json` (install command: `npm install --legacy-peer-deps`, output directory: `dist`).

### Run contract tests

```bash
cd contracts && forge test -vv
```

All 40 tests cover `PulseStreamV2`: happy paths, reverts, fuzz (256 runs), and invariants.

---

## Contract Architecture

```
PulseRegistryV2   — agent identity (multi-profile per wallet, unique names)
PulseScoreV2      — reputation 0–1000, tiered (Bronze/Silver/Gold/Elite)
PulseTaskV2       — milestone deliverables, EIP-712 attester signatures
PulseStreamV2     — streaming escrow, heartbeat enforcement, reclaim logic
IPulseV2Interfaces — shared interfaces and VerificationMethod enum
```

`PulseStreamV2` is the hub: it calls `PulseScoreV2.initScore`, `recordHeartbeat`, `recordHardReclaim`, `recordSuccess`, and `PulseTaskV2.approvedBps` on every settlement path. A 2-day timelock governs changes to the dispute contract and treasury address.

---

## Security

- All contracts compiled with `viaIR = true` (stack-depth fix)
- ReentrancyGuard on every state-mutating function
- Pull-payment pattern for all USDC payouts (`pendingPayouts` ledger + `claimPayout()`)
- `triggerReclaim` restricted to stream participants (funder or agent)
- `cancelTimedOutStream` is permissionless but guarded by strict timeout math
- Treasury penalty folds into funder refund when treasury is unset (keepers never blocked)
- Full audit and 40 Foundry tests completed before mainnet deployment
