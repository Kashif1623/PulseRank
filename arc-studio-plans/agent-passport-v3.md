# Implementation Plan: PulseRank Verifiable Agent Passport (V3)

Status: plan only, approved? NO (awaiting user). Base: main commit 8e1e71824 (411 V3 tests, PulseStreamV3 runtime 23,892 of 24,576 bytes).

## Summary
Every V3 agent gets a public passport at a stable URL with a QR code. The page recomputes everything from chain data on every load: completed work, USDC settled, unique clients, score, heartbeat status. Nothing the agent can edit is shown as verified. Self-funded streams are excluded. Pre-registration wallet history is a separate labelled section. No existing contract changes.

"Verified" means anyone can recompute it from chain data, and each number links to its proof (tx, contract or address on the explorer).

## Architecture
Onchain (new, additive, no funds, existing contracts untouched):
1. PulseWorkTags: categories General, Trading, Research, Coding, Monitoring, Automation, Other. tagStream(core, streamId, category) callable only by that stream's funder, once. Client-attested; the agent cannot label its own work. Event WorkTagged. The passport reads tags only for configured cores.
2. PulsePassportViews (read-only, est. 6-9 KB): agentSnapshot(agentId) (owner, registeredAt, active, payout, score, stats, live status) and passportPage(agentId, endExclusive, maxScan) returning up to 50 rows, newest first (streamId, funder, status, selfFunded flags, earned, duration, start/settle time, category, taskId) with the same nextEnd cursor as the existing views. Self-funded is checked live: funder is owner, payout, or operator (now or at activation).
3. Counting rules in one pure tested frontend function computeVerifiedWork(rows); every counted row is listed so a reader can audit.
4. Proof links from event logs (StreamProposed, StreamActivated, StreamCompleted, WorkTagged) read from the core deploy block.

Frontend: page /agent/:chainId/:agentId (react-query, multicall, shell first). Chains: Base Sepolia (84532) and Arc Testnet (5042002) when configured; Arc and Base mainnet stay disabled. Chain badges via getAgentsByOwner on each configured chain (linked only by the same owner wallet). QR encodes only https://www.pulserank.tech/agent/<chainId>/<agentId> (qrcode package, EC level M, 320 px, download and copy link). vercel.json needs an SPA rewrite (none today); old #/agent/<id> links keep working.

Pre-PulseRank Onchain Activity: owner wallet activity before the registration block (registeredAt + AgentRegistered event). Source: Blockscout REST API (explorer.testnet.arc.io, explorer.arc.io, Base Sepolia Blockscout) /api/v2/addresses/{owner}/counters and /transactions. Public endpoints must be verified first. Shows first tx date and age, tx count, distinct contracts, latest 10 txs with decoded method when available, explorer links. Labels: "explorer-indexed" and "activity, not endorsement". "Trading" only when the explorer decodes a swap. API down: "history unavailable right now", never zero. No history: "No transactions found before registration". New agent: "New Agent - No verified work yet".

## Anti-fake rules
1. Self-funded streams excluded from verified work; shown only as a count under "Excluded from verified work".
2. Dust filter: verified streams need at least a minimum amount (default 1.00 USDC, decision); excluded count shown.
3. Buckets: Completed (full duration) verified; settled early separate; reclaimed after timeout shown as ended-unfinished; proposed and cancelled not counted.
4. Unique clients = distinct funder wallets with per-client rows and top-client share; note "not proof of unique people"; "Concentrated" note above 60 percent.
5. Nothing agent-editable feeds a verified number; profile text is "self-declared".
6. Categories client-attested only; untagged shown as untagged.
7. Stated limit: unrelated wallets controlled by the agent cannot be detected. Optional phase 2: flag funders funded by the agent wallet.
8. Every number shows "as of block N" and a proof link.

## Files to Create/Modify
1. contracts/v3/PulseWorkTags.sol
2. contracts/v3/PulsePassportViews.sol
3. contracts/test/v3/PulseV3.Tags.t.sol, PulseV3.Passport.t.sol (new tests only)
4. scripts/deploy-passport.ts (testnets only, existing core), scripts/passport-smoke.ts
5. src/passport/{config,abi,compute,history,usePassport,proofLinks}.ts, PassportPage.tsx, PassportQr.tsx
6. src/App.tsx (path route, passport link), src/AgentCardPanel.tsx (passport QR), vercel.json (SPA rewrite)
7. docs/V3-REPORT.md, README.md, docs/PASSPORT.md

## Build Sequence
1. Verify public Blockscout endpoints on both testnets; fix the dust threshold.
2. Write PulseWorkTags and PulsePassportViews; check sizes.
3. Solidity tests; run the full V3 suite (must stay 411 + new).
4. Two deepest reviews, Slither, fixes, re-test.
5. Frontend logic and tests, then page and QR.
6. Local rehearsal, then deploy the helpers to Base Sepolia against the existing core and read a real passport.
7. Arc Testnet: deploy V3 plus helpers (needs a funded throwaway wallet) and read a passport.
8. Docs, lint, typecheck, build, report.

## Contract size impact
PulseStreamV3 not modified: stays 23,892 of 24,576 bytes (684 free). New contracts are separate deployments. Guards: forge build --sizes plus a test asserting core code length. No existing test file edited.

## Test plan
Solidity: tags (only funder, once, unknown stream, bad category, cancelled, wrong core ignored); passport rows (all statuses and outcomes, self-funded by owner/payout/later operator, paging and cursor, 150 spam proposals, unknown agent, earned equals settlement receipt and credited payouts, gas bound at 50 rows); fuzz against a reference count; the existing 411 tests unchanged.
Frontend (bun test + happy-dom): computeVerifiedWork (exclusions, unique clients, concentration, categories, thresholds, zero-history has no non-zero defaults); history provider with mocked explorer (failure shows unavailable, never zero); QR round trip with jsQR; route parsing; render tests (every stat has a link, self-funded separate).
Live: local rehearsal, Base Sepolia and Arc Testnet reads compared with raw events.

## Decisions for the user
1. Verified minimum size: 1.00 USDC (suggested) or 0.20 USDC.
2. Categories list and client-attested only.
3. Pre-registration history source: public Blockscout (may rate-limit) or server proxy later.
4. Phase 2 "funded by the agent wallet" flag now or later.
5. v2.3 live agents: excluded now; legacy read-only passport later.
6. Arc Testnet rehearsal needs a throwaway wallet funded from the Arc Testnet faucet.

## Done When
- Passport loads with live data on Base Sepolia and Arc Testnet; QR decodes to the URL and opens on a phone.
- Completed jobs, USDC settled, unique clients, score recomputed from chain with proof links.
- Self-funded excluded and shown separately; categories only when a client tagged.
- Pre-registration activity is a separate labelled section with explorer links; new agent shows "New Agent - No verified work yet".
- 411 existing V3 tests plus new tests pass; PulseStreamV3 unchanged at 23,892 bytes; lint, typecheck, build pass.
- Nothing deployed to any mainnet.
