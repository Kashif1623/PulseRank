# PulseRank V3 requirements addendum (user, 8 Dec 2026) - binding for ALL V3 work

These requirements apply to contracts/v3/ (PulseTaskV3, PulseStreamV3 and related). They override the earlier defaults in pulserank-v3-design.md and pulserank-v3-build-spec.md where they conflict. Do not forget any item.

## R1. Penalty: 0 now, configurable later, locked per stream
- Default penalty = 0 bps. Nothing is charged at launch. With penalty 0 the funder gets 100% of the unearned part (same effective behavior as v2.3 with no treasury).
- A policy parameter `penaltyBps` (hard upper bound, e.g. <= 1000) can later be raised, lowered or set back to 0 through a timelocked, owner/multisig-only change.
- Each stream SNAPSHOTS the penalty (and every other economic rule) at proposal time, so later changes never affect streams that already exist. Store the snapshot in the stream (or a policyId pointing to an immutable policy version).
- Keeper bounty is a share of the penalty, so with penalty 0 there is no bounty; offer an optional separate fixed keeper fee (default 0) if keepers must be paid.
- Treasury destination stays timelocked; penalty 0 means treasury may stay unset without changing refunds.

## R2. Agent bond: 0 now, configurable later
- Default bond = 0 (nothing is locked or cut). Parameters: `bondMin` / `bondBps` (default 0), optional funder-requested bond >= policy floor, all snapshotted per stream.
- Later the policy can raise, lower or return to 0 for NEW streams only (timelock + bounds).
- Bond logic (slash order, return at settle) stays in the code but is inactive at 0.

## R3. Full v2.3 parity (do not make the user redo basics)
V3 must contain every v2.3 capability: proposeStream (min 0.20 USDC), acceptStream, per-second accrual, sendHeartbeat with interval rules and late-heartbeat rescue, pauseStream/unpauseStream, Active-only settleStream, triggerReclaim, cancelTimedOutStream (permissionless), cancelProposal, pull payouts via claimPayout, self-stream auto-activation, three heartbeat modes with owner-changeable config, treasury propose/commit timelock, dispute contract hook, Ownable2Step with renounce disabled, taskId parameter, score hooks (heartbeat, hard reclaim), getStream/isTimedOut style views and event names the app already reads (or documented aliases). Add a parity test matrix that replays the same scenarios against v2.3 and V3 and compares payouts.

## R4. Modular, configurable, upgradable without redeploying everything
Recommended architecture (security first):
- Immutable custody core (the contract holding USDC) so escrow rules cannot be rewritten under live streams.
- `PulsePolicy` parameter registry: versioned, bounded, timelocked policy snapshots (penaltyBps, keeperBountyBps, bondMin/bondBps, mode windows, min amount, fees, caps). New streams reference the current policy version; old streams keep theirs.
- Pluggable module slots selected through a registry with timelocked swaps: Task/Verifier module, Score module, Receipt module, Dispute module. New streams bind the module versions current at creation; old streams keep theirs. This lets rules and logic be upgraded without redeploying the core.
- DECIDED by the user (8 Dec 2026): the contract that holds funds/escrow is NOT upgradeable by proxy, so live streams' rules and funds are never at risk from an upgrade. Proxies (UUPS/Transparent) are allowed only if needed, and only for non-custodial modules (Score, Registry, Receipts), behind multisig + timelock + storage gaps + upgrade tests. All other settings and features go through the Policy Registry and Module Slots.
- Future project/collab features or custom logic must be addable as a NEW module slot or modular extension (registered through the timelocked module registry); streams created earlier keep their snapshotted rules and module versions. Design an extension interface (versioned, bounded permissions, no direct access to escrowed funds beyond the core's own accounting rules) and test that an old stream is unaffected by a new module or policy.
- All admin actions: multisig owner, timelock, bounded ranges, events, guardian that can pause new intake only.

## R5. Receipts the user can save
- On every successful funding (proposeStream) emit and store a receipt: receiptId, streamId, funder, agent (owner and agentId), token, total streamed amount, duration, mode, taskId, policy snapshot (penaltyBps, bond, version), timestamp, block, plus a `receiptHash` stored on-chain so any saved copy can be verified. A second settlement receipt at settle/reclaim: earned, refunded, penalty (0 now), bond returned/slashed, score change.
- Contract exposes `receiptOf(streamId)` / settlement receipt views and a typed-data (EIP-712) form, so external systems can verify; where a signature is needed (for example agent acceptance), use the same EIP-712 domain and the same policy snapshot.
- App: a "Save receipt" button on stream cards and after funding (download as PDF/PNG and JSON, with a QR or link that verifies against chain). Receipts show funder, agent, amount, stream id, tx hash, timestamp and the rules snapshot.
- Signature, receipt and score updates must all read the same configurable policy snapshot.
- Quick win available on v2.3 now (no contract change): a UI-only "Save receipt" built from stream state and events.

## R6. Stream start + first heartbeat in one step, live on-chain history and agent status (user, 19 Dec 2026) - binding
Standing instruction from the user: WHENEVER the user asks to deploy V3 (testnet rehearsal or mainnet), first confirm that R6 is implemented, tested and visible in the `plan` / `verify` output and in the smoke test. If it is not, say so BEFORE any deploy and do not deploy without the user's decision. Do not forget this item.

What the user wants (original words, Roman Urdu): the v2.3 "1 minute" stream limitation must go; starting a stream and the heartbeat should happen in one transaction (propose a stream and the first heartbeat goes automatically, and the record shows that a heartbeat was sent); the app must show the real on-chain history, whether the agent is alive, what work the agent is doing, everything.

Design requirements (to confirm details with the user, see open questions):
1. The "1 minute" limit in v2.3 (a short stream, e.g. 60 s, can never record a heartbeat because the first heartbeat is only accepted after the mode interval, 300 s or more). V3 must record an initial heartbeat at activation: set lastHeartbeat and emit `HeartbeatSent` with a kind field (Initial vs Regular), so short streams still show a recorded heartbeat. The timeout clock must stop at the stream's end so a completed short stream can never be reclaimed with a score loss for missing later heartbeats.
2. One transaction: the activation transaction already proves the agent is alive only when the AGENT (or its operator) sends it. A funder-only `proposeStream` is NOT proof of life and must not be recorded as the agent's heartbeat; it records a "stream started" event instead. Counts as heartbeat: agent `acceptStream`, self-stream propose (funder == agent), and the router's registerAndPropose when the agent wallet sends it. The UI must say honestly which kind of event it is.
3. Score: whether the initial heartbeat earns the normal +1 is a decision (open question); the V3 rule "no positive points for self-funded streams" still applies.
4. Real on-chain history, no fake data: lifecycle events (Proposed, Activated, HeartbeatSent with kind, Completed, Reclaimed), per-agent views for status (Alive / Due soon / At risk / Timed out / Idle), last heartbeat time, active streams, earned total, heartbeat count, paged history, task and milestone state, receipts. The app reads these from the chain only (resumable scan from the deploy block plus live contract state) and never invents values.
5. Size limit: PulseStreamV3 runtime is 23,437 bytes of 24,576 (about 1,139 bytes free). The initial-heartbeat change must be tiny in the core; all new reading logic goes in PulseStreamViews / a view module, not in the core. Re-run `forge build --sizes` after every change.
6. Tests: parity matrix updated and every intentional difference from v2.3 listed; tests for the initial heartbeat (agent accept, self-stream, funder-only propose), short streams (60 s), timeout clock stops at stream end, 0 and non-zero penalty and bond, views (status for each state), events, gas and size. Deploy script `verify` and the smoke test must check the initial heartbeat and the status view.
7. Pipeline: full pipeline applies (two reviews at the deepest level, Slither, testnet rehearsal, report). Mainnet is deployed by the user only.

### R6 decisions (defaults chosen by the assistant on 19 Dec 2026 because the user skipped the questions; the user can change any of them)
- D1. "1 minute" means: short streams (for example 60 s) cannot record any heartbeat in v2.3 because the first heartbeat is only accepted after the mode interval. V3 records an initial heartbeat at activation, so every stream shows at least one. The minimum stream amount (0.20 USDC), minimum duration rules and the app's 30-minute cooldown are not changed by this item.
- D2. What counts as the initial heartbeat: the agent's own `acceptStream` and a self-stream proposal (funder == agent). A funder-only proposal records "stream started" only, never a heartbeat.
- D3. Score: the initial heartbeat is recorded and counts for uptime and the feed, but earns NO score point (prevents free +1 by accept/cancel loops). Regular heartbeats keep the normal rules.
- D4. Regular heartbeat interval rules after the initial one stay as in v2.3 (Strict 300 s, Normal 1800 s, Relaxed 3600 s).

## Notes
- Penalty and bond defaults of 0 do not remove the code paths; tests must cover 0 and non-zero values.
- Anything not yet verified (bytecode, mainnet behavior) must be reported as such.
