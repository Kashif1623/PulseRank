# PulseRank V3 build report (11 Dec 2026)

Status: built, tested and deployed to **Arc Testnet** only. Not audited by an independent firm. Not deployed to mainnet. The live v2.3 contracts and addresses were not touched.

## What V3 contains (contracts/v3/)
- PulseStreamV3 (escrow core, not proxy-upgradeable), PulseStreamLogic (fixed-link external library), PulseStreamViews, PulseReceipts
- PulsePolicy (versioned, bounded, timelocked rules) and PulseModuleRegistry (module slots, timelocked, append-only versions)
- PulseRegistryV3 (identity, operators, payout address, signed registration), PulseScoreV3, PulseVerifierRegistry, PulseTaskV3 (milestones, EIP-712 verdicts bound to the exact output hash, appeals, evidence window), PulseOnboardingRouter

## Requirements delivered
1. Penalty default 0, configurable later (bounded, timelocked), snapshotted per stream (including the treasury destination).
2. Agent bond default 0, configurable later, snapshotted per stream.
3. v2.3 parity (parity test suite replays the v2.3 scenarios and compares payouts).
4. Modular design: policy registry and module slots; old streams keep their snapshotted rules and module versions. The fund-holding contract has no proxy and no upgrade path.
5. Savable receipts: funding and settlement receipts (stored hash, event, EIP-712 digest helper), plus an append-only receipt for every milestone tranche. App "Save receipt" button is still to be built.

## Verification
- Foundry: 386 V3 tests pass (parity, economics and snapshots, receipts, task and verifier, score, registry and router, access control, accounting invariant). The existing v2 suites were not changed.
- Contract sizes (runtime): PulseStreamV3 23,437 B (limit 24,576), PulseTaskV3 16,179 B, all others smaller.
- Slither (run before the round-3 fixes): no high or medium findings; the only notable item was the router's payable fallback, which round 3 removed. Slither has not been re-run on the final code.
- Reviews: three rounds with a rule-corpus auditor and a functional auditor; every finding was fixed or documented. A last round after the round-3 fixes has not been run.
- Live smoke test on Arc Testnet (5 USDC, 1 h, Strict): register, propose, accept, funding receipt hash, heartbeat after 310 s (score 400 to 401), settle, settlement receipt hash, claims. Agent got 0.437499 USDC, funder 4.562501 USDC, total 5.000000.

## Deployment (Arc Testnet, chain 5042002)
See contracts/deployments/v3-arc-testnet.json. Script: contracts/script/DeployV3.s.sol (phase 1 `deploy()`, phase 2 `finalize()` after the admin delay).

## Mainnet tooling (written, rehearsed, NOT run on mainnet)
- `scripts/deploy-v3-circle.ts`: plan, deploy, finalize, verify and handover commands, signed by the Circle developer-controlled wallet that owns the live contracts (no raw key). Dry run by default, typed confirmation, resumable state file, full on-chain verification (wiring, owners, penalty 0 and bond 0 in policy 1, module slots). The same script was run end to end on Arc Testnet with a throwaway key (`--local-test`): 9 contracts deployed and linked, 6 wiring transactions, all checks PASS, finalize refused before the delay and succeeded after it, handover started for 7 contracts. The Circle API calls themselves (`CircleSender`) could not be exercised without your credentials.
- `scripts/owner-ops-circle.ts`: treasury and ownership changes signed by the Circle wallet. On mainnet it was run read-only and as a dry run with an `eth_call` simulation (treasury is still unset, nothing sent). The send path was rehearsed on Arc Testnet: propose, early commit rejected, wrong signer rejected, commit after the timelock.

## Open items before mainnet
- Independent audit and a final review round on the latest code.
- Multisig owner and production delays (the script defaults to 2 days).
- Pass the live PulseScoreV2 address as V3_SCORE_V2 so existing agents keep their baseline.
- App support: tasks UI, receipts "Save" button, Agent Card domain update, score keyed by agentId.
- Keeper bounty and fees are 0 by default; enable only through the timelocked policy.
