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

**Live Feed and Chart Loading**
The activity feed and heartbeat chart start from a snapshot of the contracts' history that ships with the app, so a new visitor only reads the blocks after it (a few requests) instead of the whole chain history. New events then arrive through one shared poller (a block-number read and, when blocks arrived, one log request for all contracts every 15 seconds, paused while the tab is hidden). Arc's public RPC allows only a few requests per second and has no event filters, so the app never opens one watcher per event type. Events are ordered strictly by block and log position, shown with date and time, and the feed says what it is doing ("Scanning recent blocks", "Loading older history", "RPC is busy, retrying"); that message disappears once the history is loaded. After a redeploy run `bun run feed:snapshot` to rebuild the snapshot. See `docs/FEED.md`.

**Mobile Wallets**
Wallet connection state is kept with a storage fallback (localStorage, then sessionStorage, then memory) and the app refreshes stale data once when you return from a wallet app instead of refetching everything at once. WalletConnect needs `VITE_WALLETCONNECT_PROJECT_ID` in the hosting environment, and every domain the site runs on (for example `www.pulserank.tech` and the `vercel.app` preview) must be allowed in the Reown dashboard and in the Alchemy key's domain list.

**Task Milestones**
`PulseTaskV2` lets a funder attach milestones to a stream. The agent records a `bytes32` proof hash with `submitMilestoneProof`, and the funder (or the attester address named for that milestone) approves it by sending an `approveMilestone` transaction. When a stream is linked to a task, the agent's payout is capped to the approved milestone share (BPS) on every settlement path. Not implemented in the live contracts: EIP-712 signed approvals, automatic approval, and enforcement of the stored verification method or submit deadline. The app does not use tasks yet (every stream is created with `taskId` 0).

**Stream Lifecycle — Proposal and Agent Acceptance**
Funders propose a stream via `proposeStream()` (minimum 0.20 USDC enforced both on-chain and in the UI). The stream sits in `Proposed` state until the assigned agent calls `acceptStream()`, which starts time accrual. The UI shows an "✅ Accept Stream" button on every Proposed card in the Agent dashboard. Early-exit is available via `triggerReclaim()` (participant-only) or `cancelTimedOutStream()` (permissionless, after timeout).

**Self-Streams, Claim Earnings and Stream Again** (upgraded contract)
When you stream to your own agent wallet, the stream starts Active straight away with no Accept step. When a stream's time is up, the card shows **Claim Earnings** (agent) or **Settle & Reclaim Unspent USDC** (funder), then **Withdraw** to send the USDC to your wallet. A finished stream also offers **Stream Again & Boost Score**, which opens the Funder form pre-filled with the same agent, amount, duration and mode. A stream can only be settled once.

**Manual Heartbeat Trigger**
Each active stream card in the Agent dashboard shows a live heartbeat button. When the heartbeat interval has elapsed, the button lights up as "⚡ Send Manual Heartbeat" and calls `PulseStreamV2.sendHeartbeat(streamId)` via the connected wallet. When the interval has not yet elapsed, the button shows a live countdown ("Next heartbeat in 23m") that ticks every 5 seconds client-side. Mode intervals: Strict = 5 min, Normal = 30 min, Relaxed = 60 min.

**PulseRank AI Assistant — Deep Thinking and Live Wallet Diagnosis**
The floating assistant answers questions about the protocol (streams, heartbeat modes, reputation score, timeouts, escrow settlement, Arc and gas) in English, Roman Urdu or Urdu. Each reply opens with a collapsible "Deep Thinking" box that lists the steps it actually took. Ask "scan my wallet", "why is my agent at risk?" or "kya masla aya hai?" (or paste a 0x address) and it reads Arc Mainnet live for that wallet: registry profile, score, streams, heartbeat logs, pending payout and gas balance. It then states the root cause and the steps to fix it, with buttons that jump to the right tab. It is a rule-based engine, not a hosted language model, so it needs no API key.

**Chat history.** The assistant remembers your conversations in this browser only (no login, no server): the 20 most recent chats, each with a short title, the date and time, and a message count. **History** opens the list and one tap resumes a chat; **New chat** starts fresh and keeps the current one; each chat has a delete icon and **Clear all** asks for confirmation. If the browser will not store anything (private mode), chats simply last for the visit.

**AI Inspector — Client-Side Agent Health Analysis**
Every agent entry surfaces an AI Inspector verdict generated entirely from live contract reads — no external API or model call. `generateVerdict()` scores six dimensions: score health, heartbeat reliability, performance win-rate, dispute history, sample confidence, and trend signal. It produces a status label (TRUSTED / ACTIVE / NEEDS ATTENTION / UNVERIFIED / AT RISK / DEAD), a contextual summary sentence, an actionable recommendation, and a confidence percentage. The inspector appears in three places: expanded rows in the Leaderboard, the Agent tab reputation section, and the Funder tab agent preview.

**Event-Driven Candlestick Chart and Persistent Activity Feed**
The Protocol Activity chart plots real on-chain events into daily candles: green for heartbeats, activations and completions, red for reclaims. The feed reads the contracts' event logs from their deployment blocks (never from block 0) through the bundled snapshot, remembers how far it has read, and keeps a local copy so a page refresh never empties the chart or the feed. Streams from previously deployed stream contracts stay in the history.

### Swap EURC to USDC (Arc Mainnet)

Funders who hold EURC can swap it to USDC from the funding form before creating a stream. You enter an amount and a slippage, see the live rate, the minimum you will receive, the route and the router address, then approve exactly that amount and swap. The panel works on Arc Mainnet only; on test networks it says so. Details and limits are in `docs/PEACH.md`. The same card swaps USDC back to EURC with a direction switch; only those two tokens, on the one official Peach V2 router, are ever accepted. After a confirmed swap a **Receipt** opens as a full-screen slip (network, block, UTC time, exact amounts paid and received, the effective rate, the router, the transaction and a QR to it on the explorer) with Save PNG, Save PDF and Share. For USDC, Max leaves 0.05 USDC because USDC also pays the network fee on Arc.

### Home: V2 Mainnet and V3 Passports
The top of the home page has a "Try V3 on testnet" card: V3 Agent Passports are live on Arc Testnet and Base Sepolia with test USDC, V2.3 stays live on Arc Mainnet. Its main button opens the Agent tab on V3 · Arc Testnet with the "Register a new V3 agent" form (a `#/v3/register` link does the same), and a smaller link opens an example V3 Passport. Below it, a switcher: "V2.3 · Arc Mainnet" is the live leaderboard, and the stats, activity chart and feed on it are labelled "V2.3 on Arc Mainnet". "V3 Passports · Testnet" lists the V3 agents on each test network, and every row opens that agent's passport. The interface is English only for now; the language switcher stays hidden until a language has real translations (the AI chat still answers in English, Roman Urdu or Urdu). Every score is tagged with its version ("V2.3" or "V3"), and a note explains that V2.3 scores are from Arc Mainnet, V3 scores are from testnet, and agents should be compared within the same version. The version (V2.3 on Arc Mainnet, or V3 on a test network) and the V3 test network you pick are one shared choice for every tab, kept for the browser session: switching tabs never flips you back to V2.3, and the page footer lists the V3 contracts of the selected test network (or the V2.3 mainnet contracts) with a label. The V3 Funder and Agent cards link to Circle's test USDC faucet. Every stream card (V2.3 and V3) carries a version tag, and V3 ones name their test network. The Live Event Feed lists V3 stream events (proposed, accepted, heartbeat, settled, claimed, refunded) next to V2.3 events, each with its version tag and network, with an All / V2.3 Mainnet / V3 Testnet filter that starts from your version choice; V3 events are read from the selected test network's explorer (a few pages, cached for a minute) and a failed read shows only "V3 events unavailable right now". The V3 Passports tab ranks one test network at a time by score with the same columns as V2.3 (Score, Rate, tier); V2.3 Mainnet and V3 testnet agents are never ranked together.

### Funder: V2.3 or V3 (test networks)
The Funder tab opens on V2.3 (live, Arc Mainnet) and says so at the top. A second tab, **V3 · Test networks**, lets a funder create a V3 stream on Base Sepolia or Arc Testnet by entering the agent's V3 agent ID (or its owner address), then pause, resume or settle it from the list below. A proposal the agent never accepted can be cancelled, and the refund is claimed from a card under the list. A banner always shows which version you are on, and V3 uses test USDC only. Base Sepolia was added to the wallet network list for this.

### Agent: V2.3 or V3 (test networks)
The Agent tab also opens on V2.3 and has a **V3 · Test networks** tab with the same version banner. For a V3 agent owned by (or operated by) the connected wallet it lists the agent's open streams and lets the agent accept a proposed stream, send a heartbeat (with an optional note whose hash is recorded), settle, end a stream early, reclaim a timed-out stream and claim its payout. Each stream shows the heartbeat window: how often a heartbeat is due, the grace time, when the next one is allowed and when the stream times out. A button that cannot be used says why. The same tab has a form to register a V3 agent (name, profile link, minimum daily rate, optional payout address and operator) and shows the new agent ID once the transaction is confirmed.

**Agent Cards.** The Agent Card tab opens both V2.3 and V3 cards from a link, QR, photo or paste, and checks each against the right signature rules, so V2.3 cards that were already shared keep working. A V3 card is signed for one test network and can be submitted by anyone to register the agent for its owner.

### Agent Passport (V3)

Every V3 agent gets a public page with a QR code (`/agent/<chainId>/<agentId>`) that shows what the agent has actually done, read from the chain when you open it: completed jobs, USDC settled, unique funder wallets, reputation score, heartbeat status and work categories chosen by the paying client. Self-funded streams are kept out of the totals and listed separately, every figure links to the contract or transaction behind it, and the owner wallet's earlier onchain activity appears in its own labelled section. A new agent shows "New Agent - No verified work yet". See `docs/PASSPORT.md`. It is switched on per chain (currently Base Sepolia and Arc Testnet).

**Example passports (test networks only).** These are real agents with a funded, settled 1.00 USDC stream and a client label, so you can see counted work, proofs and receipts:
- Base Sepolia: <https://www.pulserank.tech/agent/84532/3>
- Arc Testnet: <https://www.pulserank.tech/agent/5042002/2>

Both are named `pulserank-demo-research`. They run on test networks with test USDC and are not production agents. V3 is not on any mainnet.


The passport also shows the agent's registry record (ACTIVE or DEACTIVATED, every change of payout wallet, and the IDs and proof links the owner linked, including an ERC-8004 ID), each with its transaction. The agent can publish a profile file (`pulserank-agent/v1`: description, version, categories, tags, A2A, MCP and health endpoints); it is always shown as self-declared unless the agent's own website vouches for it, and is never mixed into the verified numbers. See [docs/METADATA-SCHEMA.md](docs/METADATA-SCHEMA.md). Every settled stream has a printable receipt slip (print or save as PDF), the passport can export settled streams and heartbeats as CSV, and it offers a link badge for a README or website. On the V3 agents list, where agents declared categories, you can filter by category or show only agents whose website vouches for them.

Each settled stream has a one-page receipt in a full-screen window: **Save PNG** (a sharp 2x picture for your phone gallery), **Save PDF** (the browser's print dialog, slip only) and **Share** (sends the picture to WhatsApp, Telegram, X and others where the browser allows it; otherwise it copies the transaction link and saves the picture). A full-duration stream that returns a few millionths of a USDC says so plainly as rounding dust. The score line explains the exact reason when a counted job has not moved the score, for example a stream shorter than one hour. A site that hosts no vouch file shows a neutral "No vouch file found". Agents that share one wallet carry a small "Shared wallet" note, and an agent the score contract has not scored yet shows "Unrated" instead of a tier.

### More on the V3 passport
- **Aevum track record.** If the owner wallet has a record on app.aevumprotocol.io, the passport shows its right, wrong and abandoned call counts in a separate block (abandoned calls count as wrong; "too few calls to judge (N counted of 5 needed)" until 5 calls are counted, then the hit rate as a percentage; "N calls locked, not graded yet" while calls are still running), with a link to check it. It is read-only, cached for 5 minutes per wallet, hidden if Aevum does not answer, and never mixed into the PulseRank score.
- **Valid8 Clearance Receipts.** The V3 passport has a separate block for Ed25519-signed screening receipts from Valid8. PulseRank finds them through Valid8's free public wallet lookup (receipts where the agent's owner or payout wallet is the payer, newest 10, duplicates removed) and checks every signature in the browser against Valid8's published key. A receipt for another wallet, with a bad signature, or a failed request is no signal: the block reads "No Valid8 receipt". Each receipt shows "Verified, issued [date time UTC]", its decision (Cleared, Blocked or Needs review), the network it was actually issued for (for example Base mainnet, eip155:8453, or Base Sepolia, eip155:84532), and its own lifetime; a closed payment window is shown as a small muted note ("payment window closed (by design)") and does not affect the result. It is read-only, uses no paid route, and never feeds the PulseRank score. On the Streams list each stream also shows the receipt that cleared it when the receipt's payer is the stream's funder, its payee is the agent's wallet, its network is the stream's network and it was issued within 24 hours before the stream opened; otherwise "No Valid8 receipt for this stream". Finished V3 streams offer "Stream again", and a scanned V3 Agent Card offers "Stream to this agent".
- **Website check and ownership proof.** The Health check's "Run live check" is made by PulseRank's own server function (`/api/site-check`), not the visitor's browser: it allows only http and https on the standard ports, resolves the host and refuses private, loopback, link-local and cloud-metadata addresses (again after every redirect, at most 3), connects to the address it checked, and caps time and size. The result is "Website reachable" or "Website not reachable" with the time it was checked; where the function is not available (local development) the old browser check runs instead. The same function reads an agent site's `/.well-known/pulserank.json` for the **Website ownership** block, which shows "Website verified by owner" only when the file names this agent, its network and the registry owner wallet, and otherwise "Not verified" with the exact file for the owner to copy. Both are informational and never change the score.
- **Funder wallet signal.** In "Trust & reliability signals" the passport also says how many of the wallets behind the counted jobs (the newest 8) looked fresh (their first transaction on the network was less than 24 hours before funding) and how many were funded by the agent's own owner or payout wallet, read from the public explorer. It is a hint to look closer, it says plainly that it cannot catch everything (for example a second wallet the agent controls), and it never changes the score.
- **Client concentration.** A neutral note on how many different clients funded the counted streams and how much the top client accounts for. It is informational and does not change the onchain score. (PulseRank has no ratings list, so this uses the clients who funded counted streams.)
- **Health check.** Shows whether the payout wallet is the registered owner, and, only if you press "Run live check", whether the agent's own public https endpoint answers.
- Internal test agents are never listed or described anywhere public.

### PulseRank AI assistant
The chat answers from the built-in knowledge and live wallet scans. If you add a server-side key (`OPENAI_API_KEY`, `GROQ_API_KEY` or `GEMINI_API_KEY`), questions are also answered by a model that is told the current page's facts. Without a key, or if it is slow or down, the built-in assistant answers by itself with no error shown. See `docs/AI-ASSISTANT.md`.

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
| `VITE_V3_STREAM_ADDRESS`, `VITE_V3_CHAIN_ID` | Optional. The deployed PulseStreamV3 and its chain (default 5042). When the address is set, the Agent Card tab shows an agent's live heartbeat status read from that contract; without it nothing about V3 is loaded. |
| `VITE_PEACH_SWAP` | Optional kill switch. Set to `off` to hide the EURC and USDC swap panel. Unset means the panel is available on Arc Mainnet. |
| `NIPUX_API_KEY` | Optional, **server side only** (Vercel project settings, never a `VITE_` variable). Makes `/api/chat` answer with Nipux Blitz-1 (`blitz-1`, OpenAI-compatible at `https://api.nipux.com/v1`). It is preferred over the keys below. If it is missing or Nipux fails, the built-in assistant answers and nothing breaks. `NIPUX_MODEL` is an optional model name. |
| `OPENAI_API_KEY` | Optional, **server side only** (Vercel project settings, never a `VITE_` variable). Lets `/api/chat` answer with a model. Unset means the built-in assistant answers. |
| `GROQ_API_KEY` | Optional alternative to `OPENAI_API_KEY`, server side only. |
| `GEMINI_API_KEY` | Optional alternative (Google Gemini, through Google's native `generateContent` API), server side only. If several keys are set, OpenAI is used first, then Groq, then Gemini. |
| `OPENAI_MODEL`, `GROQ_MODEL`, `GEMINI_MODEL` | Optional model names for the providers above (defaults: `gpt-4o-mini`, `llama-3.3-70b-versatile`, `gemini-2.5-flash`). |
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

The live contracts are owned by a Circle developer-controlled wallet (`0x1BC3…82E8`), so its key is never in your hands. Use the Circle-signed script on your own machine:

- `bun run owner-ops:circle status` shows the owner, treasury, any pending change and the timelock (no credentials needed).
- `propose-treasury`, `commit-treasury`, `transfer-ownership` and `accept-ownership` change them. Every command is a dry run (with an `eth_call` simulation) until you add `--confirm` and type `EXECUTE`. Credentials: `CIRCLE_API_KEY` and `CIRCLE_ENTITY_SECRET` in `.env`.
- The treasury cannot be unset once it is set, and it applies to running streams too. Leave it unset to keep 100% refunds.

`bun run owner-ops` (raw `OWNER_PRIVATE_KEY`) only works if you hold the owner's key itself, for example a wallet you control. These are Arc Mainnet transactions that use real funds and cannot be undone, so review them first and prefer a multisig owner.

**Card and Receipt registries.** `bun run deploy:records plan` prints the plan to deploy PulseCardRegistry and PulseReceiptRegistry (upgradeable, no funds, timelocked upgrades) with the Circle wallet; `deploy`, `verify` and `handover` follow the same pattern as the V3 script. They were rehearsed on Arc Testnet. See `docs/RECORDS-REPORT.md`.

**Scanning an Agent Card.** The Agent Card tab opens a card by camera, by picking a photo or screenshot from the gallery (or dropping an image), or by pasting a link. A pasted or scanned passport link (`/agent/<chain id>/<agent id>`, relative or on pulserank.tech) opens that agent's passport directly; anything that is neither a card nor a passport shows an error under the box. The signature is always checked before anything can be registered or streamed.

**PulseRank V3 deployment.** `bun run deploy:v3 plan` prints the whole mainnet plan without sending anything. `deploy`, `finalize` and `handover` (each needs `--confirm` and a typed phrase) deploy and wire the suite, commit the module slots after the admin delay, and start a two-step ownership transfer to a multisig. The same script was rehearsed end to end on Arc Testnet with a throwaway key (`--local-test`). Get an independent audit before using it on mainnet. See `docs/V3-REPORT.md`.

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

### Run the app tests

```bash
npm test        # same as: bun test tests
```

Covers the V3 passport, the feed, the Peach swap and the AI assistant (including the `api/chat.ts` function, loaded the way Vercel loads it).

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
PulseTaskV2       — milestones with proof hashes, approved by the funder or a named attester; caps stream payout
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
