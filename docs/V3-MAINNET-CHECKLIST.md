# PulseRank V3: mainnet readiness checklist (you run the mainnet steps)

Arc Studio does not deploy to, sign for, or send transactions on mainnet. Everything on this page that touches
Arc Mainnet (chain 5042) is run by you, from your own machine, with your own credentials. Mainnet transactions use
real funds and cannot be undone.

## 1. What has been checked, and what has not

Checked (see the reports in this folder and the test run notes below):
- V3 and records contracts compile; every runtime is under 24,576 bytes and every initcode under 49,152 bytes.
- Foundry suites: V3 (`contracts/test/v3`) and records (`contracts/test/records`).
- Three internal review rounds (security and functional) on the V3 code, per `docs/V3-REPORT.md`.
- A rehearsal on Arc Testnet with a throwaway key (`contracts/deployments/*-arc-testnet.json`).

NOT checked:
- No independent audit exists. The reviews were done by Arc Studio tooling, not by an audit firm.
- The Circle-API sender (`CircleSender` in `scripts/circle-common.ts`) has never sent a mainnet transaction.
- Slither: see the note at the end of this file for the latest run.

Decision rule: do not deploy V3 to mainnet until an independent audit report exists and its findings are fixed or
accepted in writing. The Card and Receipt registries hold no funds and are lower risk, but they are still unaudited.

## 2. Before you run anything on mainnet

- [ ] Independent audit finished and findings resolved (V3 only).
- [ ] Multisig (Safe on Arc) created; every signer and the threshold confirmed by you.
- [ ] Launch defaults unchanged: penalty 0, agent bond 0, treasury unset on v2.3.
- [ ] USDC ERC-20 address is `0x3600000000000000000000000000000000000000` (6 decimals). Native gas has 18 decimals; never mix them.
- [ ] The deployer wallet has enough USDC for gas, plus a buffer. Keep a buffer for the later steps.
- [ ] You re-read every address, owner, delay and parameter printed by the plan command.
- [ ] A GitHub token that was ever pasted into a `.env` file has been revoked and replaced.
- [ ] Alchemy key restricted to `www.pulserank.tech` and the Vercel domain; Reown allowlist updated.

### Anti-Sybil checks (before the audit)

These three signals are worked out by `src/passport/sybilSignals.ts` from real passport data only. They are informational: they never change the onchain score, they invent nothing (no data means "none yet", not a number), and they do not replace the audit. Review them on the testnet passports before mainnet.

- [ ] **Counterparty diversity.** Count the different wallets that funded an agent's counted jobs and read the note ("No counterparties yet", "Single-client history (1 wallet)", "Concentrated (2 wallets across 6 jobs)", "Diverse (8 unique wallets)"). One funder, or one funder with 60% or more of the jobs, is not independent demand. A second wallet the agent controls cannot be told apart from a client; this check shows the pattern, it does not prove independence.
- [ ] **Repeat-wallet decay.** A wallet's first job counts 1, its second 0.5, its third 0.25, and so on, so one wallet is never worth more than 2 however often it returns (5 jobs from one wallet are 5 raw but 1.94 effective; 5 different wallets are 5 effective). Compare the raw and the effective count before reading any trust signal.
- [ ] **Endpoint uptime (SLA tracking).** Uptime is the share of recorded live checks that answered. It is shown only from checks that were really run, and reads "No uptime checks yet" when there are none. Today the app records no check history (a single check runs only when someone presses "Run live check"), so an SLA needs a recorded history before it can be relied on; do not quote an uptime percentage until then.

## 3. Order of operations (each step: plan first, read the output, then confirm)

Step A: records (no funds)
1. `bun run deploy:records plan`
2. `bun run deploy:records deploy --confirm`
3. `bun run deploy:records verify`
4. Keep the two PROXY addresses.

Step B: V3 suite (only after the audit)
1. `forge test --match-path 'contracts/test/v3/PulseV3.*t.sol'` must pass.
2. `bun run deploy:v3 plan`
3. `bun run deploy:v3 deploy --confirm`
4. Wait for the admin delay (default 172800 s).
5. `bun run deploy:v3 finalize --confirm`
6. `bun run deploy:v3 verify` (Policy 1 must show penalty 0 and bond 0).
7. Ownership: `handover --final-owner <SAFE> --confirm`, then the Safe calls `acceptOwnership()` on each contract.

Do NOT relink `PulseScoreV2.setPulseStream` to V3. V2 and V3 run side by side; a relink would break v2.3 heartbeats.

## 4. After each deploy

- Save the printed addresses and transaction hashes.
- Send them to the assistant to patch the app and docs (file edits only; no chain access needed).
- Read back the on-chain state yourself (owner, linked modules, policy values) before announcing anything.

## 5. Honest limits

This checklist lowers the chance of a mistake; it does not make a deployment safe. Say what was checked and what was
not when you describe V3 publicly.

## 6. Latest test and Slither run (16 Dec 2026, on commit 85ce2aa)

Tests, run from a clean pull:
- `contracts/test/v3/PulseV3.*t.sol`: 386 passed, 0 failed.
- `contracts/test/records/PulseRecords.*t.sol`: 193 passed, 0 failed.
- Sizes: PulseStreamV3 runtime 23,437 bytes (limit 24,576); every other contract is smaller.

Slither (102 detectors, whole project minus tests and scripts). No High findings anywhere. In `contracts/v3` and
`contracts/records`: 22 Medium, 49 Low, 13 Informational. The Mediums fall into four groups:
- reentrancy-no-eth (6): the flagged entry points (`proposeStream`, `proposeStreamFor`, `proposeStreamWithTask`,
  `PulseTaskV3.attest`, `PulseTaskV3.closeTask`) all carry `nonReentrant`, and the external calls go to modules bound
  by the owner (task, receipt, verifier registry), not to arbitrary addresses. Not proof of safety: a bound module
  that is itself malicious would be a trust problem, which is why module changes are timelocked and an audit is needed.
- uninitialized-local (8): Solidity zero-initialises locals, so these are counters and accumulators that start at 0.
- unused-return (7): view helpers that discard unused fields of a returned tuple.
- write-after-write (1): `_closingStream` is a set-then-reset guard flag around `closeTask`.

I checked these by reading the code paths above, not by formal proof. An independent auditor should confirm them.
Low and Informational items are timestamp comparisons (expected for time-based rules), calls in loops, naming and
dead-code notes.
