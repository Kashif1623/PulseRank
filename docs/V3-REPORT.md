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

## R6 update (20 Dec 2026): first heartbeat, short streams, live agent status

What changed in `PulseStreamV3` and `PulseStreamViews` (all of it is local until pushed; not deployed anywhere):
- The transaction that starts a stream records a first heartbeat: an agent (or its operator) accepting, or a self-funded proposal. It is a normal `HeartbeatSent` event whose `statusHash` is `keccak256("pulserank.heartbeat.initial")`. It earns no score point, so accept/cancel loops cannot farm score. A funder-only proposal records no heartbeat.
- Short streams (for example 60 s) now show one heartbeat. The heartbeat clock stops when a stream's active time has elapsed: a finished stream can no longer be timed out or lose score, can no longer be paused, and takes no more heartbeats.
- Once the full duration has elapsed anyone may settle (before that, only the funder or the agent). Intended differences from v2.3 parity, each covered by a test: timeout after the end, settle by a stranger after the end, heartbeat or pause after the end.
- Score rewards re-check live whether the funder is the agent's owner or operator, so adding the funder as an operator after activation does not unlock points.
- `PulseStreamViews`: `agentOverviewPage` / `agentRunningStreamsPage` / `streamLiveness` / `agentStreamCount` (status Idle, Alive, DueSoon, AtRisk, TimedOut; running, paused, awaiting settlement, milestone streams). Anyone can create proposals for any agent, so one page is not authoritative: read pages until `nextEnd` is 0. Merge rules are in the struct comment (`totalStreams` is kept once, not summed). Heartbeat counts and full history come from events.

Verification of this update:
- Foundry: 411 V3 tests pass (386 earlier tests with 4 updated for the intended differences, plus 25 new R6 tests). Records suite untouched.
- Size: PulseStreamV3 runtime 23,892 bytes of 24,576 (684 bytes left), PulseStreamViews 10,692 bytes.
- Slither (final code): no High. In V3 and records: Medium groups unchanged (reentrancy-no-eth on `nonReentrant` entry points, zero-initialised locals, discarded tuple fields, one guard flag), plus Low and Informational. Read by hand, not proven.
- Reviews: round 1 found real issues, all fixed (pause blocking public settlement, heartbeat farming after the end, operator bypass of the self-funding rule, status hidden behind proposal spam, count saturation, test scripts accepting Base mainnet, smoke test not proving public settlement). Round 2: the rule-corpus review had no findings; the functional review found three more (an override that could bypass the testnet allowlist, a misleading merge rule, a race in the smoke test), all fixed.
- Rehearsal: the full deploy, finalize, verify and smoke test ran on a local non-Arc chain (gas in ETH, mock 6-decimal USDC): 10 of 10 checks pass, including a settle from a third wallet. It has not yet been run on Arc Testnet with this version (see Base Sepolia below).
- Scripts refuse any chain that is not a local or known testnet chain (Base mainnet 8453 and Arc mainnet are refused, with no override).

Known limits and decisions (not fixed on purpose):
- Circle's USDC on Base can be paused or blocklisted by the issuer; if a custody contract's address were blocklisted its USDC could not be withdrawn. Operational risk, no code change.
- Revert errors carry no context parameters (low, optional).
- Funding from unrelated wallets the agent controls cannot be detected on chain.
- The "one active agent per wallet" rule (A0) built on another machine is not in this version.
- The independent audit and the multisig owner are still open. Mainnet is deployed by the owner only.

App: `src/v3/` reads the agent status from the chain (read-only) and appears in the Agent Card tab only when `VITE_V3_STREAM_ADDRESS` is set.

## Base Sepolia rehearsal (20 Dec 2026)

The same V3 + R6 code was deployed to **Base Sepolia (chain 84532)** with a throwaway key, Circle's test USDC `0x036CbD53842c5426634e7929541eC2318f3dCF7e` (checked on chain: symbol USDC, 6 decimals), admin delay 60 s. Addresses are in `contracts/deployments/v3-base-sepolia.json`.
- Deploy, finalize and the on-chain `verify` all pass (wiring, owners, penalty 0, bond 0, policy allows 60 s streams, USDC has 6 decimals, status views linked, initial-heartbeat marker, module slots).
- Smoke test 10 of 10: agent registered, a funder-only proposal recorded no heartbeat, the agent's accept recorded one initial heartbeat with no score point, the status view reported Alive with 1 running stream, the finished 60 s stream was not timed out, a third wallet settled it, payouts added up (agent 0.199999 + funder 0.000001 = 0.200000 USDC), no score loss, and both claims paid out.
- Total gas was well under 0.001 ETH at about 0.006 gwei.
- This is a rehearsal only. Base mainnet needs: an independent audit, a multisig owner, production delays (2 days), the mainnet Circle USDC address checked on chain, and a deploy signed by the owner outside Arc Studio. The issuer can pause or blocklist Circle USDC on Base.
