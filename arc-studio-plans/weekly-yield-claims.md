# PulseRank weekly yield-claim architecture (design only)

Status: conceptual design. No code written, nothing deployed. Parameters are starting values to calibrate.
Grounded in: PulseStreamV2 v2.3, PulseScoreV2, PulseRegistryV2 in this repo.
Not verified: live treasury() value, Arc transaction costs, legal review of paying rewards.

## 1. Contract model

One new, separate contract: PulseRewards. It only reads PulseStreamV2, PulseScoreV2 and PulseRegistryV2. It never changes them and never touches locked escrow.

Funding:
- Timeout penalties (5% of unearned). PulseStreamV2 already sends them to its treasury address, which can be changed by a timelocked owner action. Pointing treasury at PulseRewards needs no stream change; it receives plain USDC.
- fund() top-ups from anyone.
- Later: a settlement fee or reserve yield (needs a future stream version).

Roles: owner = multisig (two-step ownership, renounce disabled); guardian = pause only. Parameter changes timelocked and bounded by hard-coded limits. No path moves reserved funds.

Epochs: 7 days from a genesis timestamp. A stream counts in the epoch in which it is registered.

Flow:
1. register(streamIds[]) - permissionless; reads the stream and checks eligibility; adds weight to the agent's epoch total; each stream registrable once ever.
2. finalize(epoch) - permissionless after the epoch ends; freezes pool, weights, amounts.
3. claim(epochs[]) - agent only; checks score gate at claim time; pays msg.sender only.
4. sweepExpired(epoch) - after about 26 weeks unclaimed funds roll into the next pool.

Eligible stream (all on-chain):
- status Completed and fully served: earnedAmount + 1 >= totalAmount (the +1 covers integer rounding); early settlements excluded
- funder != agent
- amount and duration at or above minimums; duration >= 2 heartbeat intervals of its mode
- lastHeartbeat > startTime and lastHeartbeat + interval + grace >= nominal end (liveness proxy)
- registered within 14 days of nominal end (start + duration + pausedDuration)
- agent in registry, aged at least N days, score at least a minimum
- no task link in the first version

Known limit: heartbeat counts and missed pings are not stored on-chain, so liveness is a proxy. A later hybrid can add a precise uptime bonus from an indexer via a signed root with a challenge window.

## 2. Security

- Sybil: real completed streams only; aged registry wallets; no self-streams; per-wallet cap; flat pool is a fixed pot so extra wallets dilute it; optional refundable agent bond forfeited on hard reclaim.
- Capital splitting vs square root: sum per wallet then root; minimum stream size; per-wallet cap.
- Heartbeat farming: pings never earn; weight = completed, fully served USDC-days.
- Dust: minimum S per stream-set; same-agent streams in an epoch add up; round down; carry tiny claims.
- Score: gate only, never a weight (cheap to inflate). Gate read at claim time; minimum 400 means a hard-reclaim slash disqualifies until recovery.
- Drainage: pull-only; budget fixed at finalize; reserved <= balance; per-epoch claims <= budget; one claim per agent per epoch; only claim moves reserved funds; reentrancy guard; safe transfers.
- Emission shock: release at most about 50% of unreserved per epoch; one wallet at most about 25% of an epoch budget (excess rolls over).
- Admin: timelocked bounded params; denylist affects future epochs only; pause cannot withdraw.
- USDC blocklist: only the blocked claimant is affected.
- Future stream version: timelocked allowlist of stream contracts.

## 3. Weighting model

For agent a in epoch e:
- S_a = sum(amount x duration) over registered streams, in USDC-days, capped at S_cap
- qualifies if S_a >= S_min
- Budget B_e: floor F = phi x B_e (default 15%, max 30%); variable V = (1 - phi) x B_e
- reward = F / N_qualified + V x sqrt(S_a) / sum(sqrt(S)), then per-wallet cap (integer sqrt on-chain)

Example, B = $100, four agents on 24 h streams (D on 7 days):
- A: 1 USDC (1 USDC-day): $3.75 floor + $0.87 = $4.62
- B: 10 USDC: $3.75 + $2.75 = $6.50
- C: 100 USDC: $3.75 + $8.69 = $12.44
- D: 1,000 USDC x 7 d: $3.75 + $72.69 = $76.44
Plain pro-rata would give A about $0.01.

Watch: floor shrinks as qualifying wallets grow (intentional sybil resistance); sqrt always rewards splitting, so minimums, age, cap and tx cost must make it unprofitable. Measure Arc gas cost before fixing floor and caps.

## 4. Implementation plan

1. Preconditions: read live treasury/owner; measure tx costs; parameter sheet with bounds; legal review.
2. Spec and threat model; invariant list.
3. Build and test: unit, fuzz (weights/sqrt), invariants (solvency, single claim, budget conservation), fork tests against live stream/score/registry on Arc; static analysis; independent audit.
4. Deploy empty to mainnet, nothing pointing at it.
5. Shadow phase: small manual funding, lowest caps, 2-3 clean epochs.
6. Timelocked treasury switch (public notice; reversible by setting treasury back).
7. Frontend Rewards panel, agent-bot auto-register/auto-claim, docs, AI Assistant knowledge.
8. Operate: monitoring, pause and incident runbook, raise caps gradually.

## Open decisions
- Agents only, or a share for funders too?
- Refundable agent bond (extra lock for tiny users) or not?
- Split of penalty income between rewards and operations?
