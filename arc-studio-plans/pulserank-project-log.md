# PulseRank project log and pending work (saved 8 Dec 2026)

Purpose: one place that records what has been built, what state everything is in, and everything still pending, so nothing is lost between sessions. No secrets are stored here.

## 0. How we work (user preferences)
- The user writes in Roman Urdu/English. Replies: clear, honest, point-by-point. Offer copyable blocks (fenced markdown) for anything the user may share.
- Rules the user set: do NOT modify deployed contracts or addresses; keep all .env variables (do not touch AGENT_PRIVATE_KEY or network settings); no regressions; do not push Peach work; push to GitHub main only when asked.
- Mainnet: Arc Studio does not deploy to mainnet. The user does that after review/audit. Default for anything I deploy is Arc Testnet.
- Be honest about untested items (no live runner send, no phone WalletConnect test, etc.).

## 1. Live system (Arc Mainnet, chain 5042) - unchanged by me
- PulseStreamV2 v2.3: 0xf2abae8d8d070d94f948bd86474dfdd5158b87f9
- PulseRegistryV2: 0x43d74ECe631598746E137CC43a81dFE5C8565aD1
- PulseScoreV2: 0x418FC1385B55Bd1b26B0c5B7094502ed094864Ce
- PulseTaskV2: 0x8f893D6ad7fa39C881468C556c279b56306C193B
- USDC (ERC-20 interface, 6 decimals): 0x3600000000000000000000000000000000000000
- Owner of the stream contract (single wallet, not a multisig): 0x1BC3E8B8...82E8
- Last on-chain read (7 Dec 2026): treasury unset, no pending treasury, dispute contract unset. 7 agents, 4 streams, no active stream at that time.
- v2.3 behavior (from source): per-second accrual; heartbeats gated by interval; timeout = lastHeartbeat + interval + grace (Strict 5m+10m, Normal 30m+30m, Relaxed 1h+2h); cancelTimedOutStream is permissionless, caller gets nothing; 5% of the funder's unearned part goes to treasury (back to funder while treasury unset); agent keeps earned part; score -100; settleStream Active-only (guard added in v2.3); self-streams auto-activate; pull payouts via claimPayout (whole wallet balance, not per stream).
- Score (V2): starts 400 at first accept, +1 per heartbeat only while at least 1 USDC of the stream is unearned, -100 on timeout reclaim; settle does NOT change score; recordSuccess/dispute hooks exist but are not called. Tiers: Bronze <300, Silver <600, Gold <800, Elite >=800.
- PulseTaskV2: deployed, app never uses it (taskId always 0). submitMilestoneProof stores an opaque bytes32; approveMilestone is a plain tx by funder or named attester. EIP-712 typehash/nonce mapping are declared but unused; VerificationMethod, submitDeadline, auto-approve are not enforced. No milestone getter. taskId is not validated by proposeStream.
- Known V2.3 gaps: owner setModeConfig has no timelock; owner is one wallet; unvalidated taskId; missedHeartbeats never written.

## 2. What is on GitHub main (head 0405138, pushed 7 Dec 2026)
- AI Assistant overhaul (Deep Thinking box, rule-based knowledge engine EN/Roman Urdu/Urdu, live wallet diagnostics, nav buttons); fixed APY/yield reply (exact owner text); v2.3 deploy-block follow-up.
- Alchemy primary RPC + public Arc fallback with 60s cooldown + key redaction in tracing/console logs.
- Commit 0405138: heartbeat runner (scripts/heartbeat-runner.ts, runner:setup, Dockerfile.runner), owner-ops script, receipt-gated funding hook (src/useFundStream.ts), live uptime badge + telemetry, leaderboard live status/streak/automated-cadence tag, funder presets + score preview, Docs "Live protocol status" card, shareable agent links (#/agent/<id>), WalletConnect via VITE_WALLETCONNECT_PROJECT_ID, lazy loading (Docs, AI assistant), feed cache version key, src/streamVersions.ts, src/features.ts flags, src/core/heartbeat.ts, Docs + README corrections (score text, no keeper bounty).

## 3. Local only (NOT committed, NOT pushed) - as of 8 Dec 2026
- scripts/sentinel.ts (keeper + monitor, `bun run sentinel`), tested read-only on mainnet; live reclaim path never ran.
- Agent Card tab for v2.3: src/agentCard.ts, src/AgentCardPanel.tsx, App tab + #/a/<card> route, new dependency qrcode. Signature/QR logic tested by script; not tested in a browser, phone camera or with a wallet.
- contracts/v3/ (7 files): IPulseV3, PulseRegistryV3, PulseScoreV3, PulseVerifierRegistry, PulseTaskV3, PulseStreamV3, PulseOnboardingRouter. Compile OK. Round-1 review findings fixed; round-2 findings OPEN (see 5.B). No tests, no Slither, not deployed, not audited.
- Plans/specs in arc-studio-plans/: pulserank-v3-design.md, pulserank-v3-build-spec.md, weekly-yield-claims.md, agent-cards-v2-trust-layer.md, this log.
- Local-only git branches: peach-wip (Peach EURC->USDC swap work, intentionally not pushed), studio-backup-before-sync (an older line of my earlier work, see 5.H).

## 4. Key reports already given to the user (can be re-sent)
- Full changelog v2.3 -> V3 (copyable block).
- Point-by-point audit status (FIXED/PARTIAL/PENDING) of Task/receipt, treasury, stubs, security, RPC/bundle (copyable block).
- Peach DevRel diagnostic: live API returns execution_router 0xb3401Af6...023d while config/docs pin 0x2528F319...1ED; /router/status shows router_address 0x2528... and execution_router_address 0xb340...; SDK correctly rejects mismatch; Peach answer still awaited.

## 5. PENDING WORK (do not lose any item)

### A. Safety and housekeeping (do first)
1. Remove/revoke the GitHub fine-grained token that was pasted into .env (line 8, no variable name). Rotate if it was ever exposed.
2. Treasury: run `bun run owner-ops status`; if still unset, decide address (multisig preferred) and run propose-treasury, wait 2 days, commit-treasury. Consider moving ownership to a multisig first.
3. Correct false Task text: src/ai/knowledge.ts lines ~116-117 and README Task Milestones section say EIP-712 attester signatures / auto-approval work; they are not implemented. Re-check Docs for the same claim.
4. Commit and push the local work (Sentinel, Agent Card tab, qrcode) after review; keep Peach out.

### B. PulseRank V3 contracts (contracts/v3/)
1. Fix the 4 open round-2 review findings: (a) verifier can accept a task while the stream is only Proposed and lock its bond (require Active, or permissionless expiry that releases obligations); (b) funder added as operator suppresses missed/failed milestone penalties (apply self-funding exclusion to positive rewards only; snapshot at activation); (c) reclaim erases already-overdue Pending milestones (treat as missed failures); (d) equivocation evidence outlives the bond (evidence window + retained collateral).
2. Optional: richer custom errors.
3. Write Foundry tests (unit, fuzz, invariants) for all V3 contracts; run Slither; re-measure contract sizes; third review round; fork verification.
4. Deploy to Arc Testnet (V3 has circular wiring: Task<->Stream, Score writers; use bootstrap/set-once functions; initcode of a single factory would exceed 49KB, so wiring needs a script/Compass/own key). Write a deployment report.
5. Independent audit; mainnet deployment by the user only.
6. App support for V3: Agent Card domain/version, score keyed by agentId, tasks UI, verifier flows. Do NOT relink PulseScoreV2.setPulseStream to V3 (single stream address; v2.3 heartbeats would revert).
7. Open decisions to confirm with the user: agent bond (optional/required), keeper bounty (40% of penalty proposed), default verifier model (funder vs Sentinel), appeal panel timing, liveness-only streams, multisig signers.

### C. Agent Cards v2 / trust layer (plan saved: agent-cards-v2-trust-layer.md, awaiting approval/Build mode)
- Additive contracts: PulseCardRegistry (publish/revoke/versions) and PulseReceiptRegistry (issuer-signed receipts, notary only). Frontend: useAgentTrust hook, "proves / does not prove" checklist, stream history, receipts list, heartbeat activity, card manager (update, publish, revoke). Card format v2 with version/issuedAt. Receipts from DreamNet: their receipts are sha256-hashed canonical JSON (PortableReceipt/ReceiptEnvelope v1) and are not wallet-signed by default; confirm issuer key with DreamNet; KNOWN_ISSUERS stays empty until then. PulseTaskV2 milestone proofs (ProofSubmitted/MilestoneApproved events) to be displayed.

### D. Public API, verification library and bots
- /api/agent?q=<agent id | wallet | name> returning alive/dead, last heartbeat, active streams, earnings, score/tier, win rate, reclaim history, asOf block, explorer links (server-side Alchemy key; check vercel.json rewrites do not block /api).
- Verification library + open Agent Card JSON format so other platforms can verify cards; optional ERC-8004 alignment (check status first).
- Bots (Telegram/Discord first, X later; X API needs a paid developer plan - verify); templated answers from the API, no guessing. Grok on X cannot be controlled; treat as best effort.

### E. Heartbeat runner and Sentinel
- Live test of the runner with a funded dedicated agent wallet (0.20 USDC, 10 min, Strict Quick demo stream), then Docker image build test.
- Make it "dead simple" for non-technical builders (wizard, hosted/Circle wallet option, docs).
- Sentinel live reclaim test; decide rescue delay default (60s); optional leaderboard "Sentinel watching" signal.

### F. WalletConnect
- Reown project ID is in the local .env. Still to do: allowlist www.pulserank.tech, pulserank.tech (and the Studio preview host for testing), set VITE_WALLETCONNECT_PROJECT_ID in the hosting (Vercel) env, redeploy, test with a real phone wallet.

### G. Performance and RPC
- Re-measure bundle (last 1.59 MB / 510 kB gzip first load); consider replacing heavy wallet UI, further lazy loading.
- Add a global polling/request budget (13 refetchInterval sites plus per-card reads); consider a small indexer or API cache.
- Keep Alchemy key restricted by domain in the Alchemy dashboard; set usage alerts.

### H. Reconcile the local backup branch studio-backup-before-sync
- It holds an older line of my earlier work that is not on GitHub (e.g. wallet-scoped tab lists, single-stream rules, withdraw/claim fixes, custom agent display names such as #6 Studio_Agent, claim-escrow UI, pause/unpause analysis). Some was superseded by the user's own v2.3 work. Review what is still wanted and port it deliberately.

### I. Peach EURC->USDC swap (kept locked, local branch peach-wip)
- Waiting on Peach DevRel about the execution router mismatch (0x2528... vs 0xb3401A...). Constants used: EURC 0xbEf5f6d51CB62b58e6A8f77868681825C6fe21c1, weth placeholder = Arc bridged WETH; rpc.arc-scan.org was down. Do not push until resolved and user approves.

### J. Identity / Binance Agent ID idea
- Binance Agentic Wallet does not support Arc and cannot sign on Arc; Agent ID lives on BNB Chain. Can register the text name `pulserank.ai` in the registry if free (check availability) and show an "unverified Binance Agent ID" profile field; no verified badge until Binance provides a proof method.

### K. Rewards / yield ideas (design only; nothing built)
- weekly-yield-claims.md (separate PulseRewards contract, epochs, sqrt weights + flat floor, sybil defenses). APY is NOT built; the in-app assistant gives the owner's fixed clarification for any APY/yield question. Treasury must be set before penalty revenue exists.

### L. Product ideas the user said they will add later
- The user will provide more features to add. Keep this list and the todo list updated; do not drop items.

## 6. Verified vs unverified
- Verified: source of v2.3 contracts, Foundry tests (non-invariant suite pass), live reads on 7 Dec, Alchemy connectivity and 9,000-block log queries, Peach router mismatch, card signature/QR logic by script.
- Unverified: deployed bytecode equals repo source; live runner/Sentinel transactions; phone WalletConnect; browser camera scan; hosting env vars; X/Grok capabilities; ERC-8004 status; treasury state after 7 Dec.
