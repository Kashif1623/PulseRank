# PulseRank V3 build spec (concrete decisions for the writer)

Read `arc-studio-plans/pulserank-v3-design.md` for intent. This file fixes the exact decisions. If the two disagree, THIS file wins.

## Hard rules
- Solidity 0.8.28, `evm_version = paris`, OpenZeppelin 5.1.0 (no `mcopy` imports; do not change foundry.toml or package.json).
- ALL new files go in `/home/user/app/contracts/v3/`. NEVER edit or move any existing file (`PulseStreamV2.sol`, `PulseScoreV2.sol`, `PulseRegistryV2.sol`, `PulseTaskV2.sol`, `IPulseV2Interfaces.sol`, `contracts/test/*`, `contracts/script/*`). They are deployed on mainnet and must stay byte-identical.
- Not upgradeable. `Ownable2Step`, renounceOwnership disabled (revert). `ReentrancyGuard` on every state-changing external function that moves value or calls out. `SafeERC20`. Custom errors. Events for every state change. NatSpec on all external functions.
- USDC is the ERC-20 at the constructor-provided address, 6 decimals. Pull payments (`pendingPayouts` + `claimPayout`) for all user payouts, exactly like V2.
- Every contract must have runtime size < 24,576 bytes with the default foundry profile (via_ir, optimizer runs 200). If PulseStreamV3 does not fit, move helper logic into an internal library or split a module, never raise limits.
- Timelocks: constructor takes `adminDelay` (seconds, 0..30 days). Parameter changes use propose/commit with that delay.
- No `tx.origin`. No `selfdestruct`. No delegatecall. No unbounded loops over user-growable arrays inside state-changing functions (milestones max 20).

## Files and responsibilities

### 1. `IPulseV3.sol`
Shared enums, structs and minimal interfaces used by the other files:
`StreamStatus {Proposed, Active, Paused, Completed, Reclaimed, Cancelled}` (same order as V2), `MilestoneStatus {Pending, Submitted, Passed, Failed, Missed, Appealed, Cancelled}`, `StreamParams`, `MilestoneInput`, `AgentCard`, and interfaces `IRegistryV3`, `IScoreV3`, `ITaskV3`, `IStreamV3`, `IVerifierRegistry`, `IScoreV2Legacy` (only `scores(address)` and `initialized(address)`).

### 2. `PulseRegistryV3.sol` (identity)
- `struct Agent { bytes32 name; address owner; address payout; string profileURI; bytes32 profileHash; uint256 minDailyRate; uint64 registeredAt; bool active; }` ids start at 1.
- Name rules: 3..32 bytes, only `a-z 0-9 . _ -`, unique. Helper `isValidName(bytes32)` public view.
- `registerAgent(bytes32 name, string uri, bytes32 profileHash, uint256 minDailyRate, address payout) returns (uint256)`; payout 0 means owner.
- `registerAgentWithSig(AgentCard card, bytes sig) returns (uint256)`: EIP-712 (OZ `EIP712("PulseRank AgentCard","1")`, `SignatureChecker` so smart-contract wallets work). `AgentCard { address owner; bytes32 name; string profileURI; bytes32 profileHash; uint256 minDailyRate; address payout; address operator; uint64 expiry; bytes32 nonce }`. Reverts if expired, nonce used (`usedNonce[owner][nonce]`), or signature invalid. Anyone may submit. If `operator != address(0)` it is added as an operator.
- Operators: `addOperator`, `removeOperator` (owner of agent only, removal instant), `isOperator(agentId, who)`, `isAuthorizedFor(agentId, who)` (owner or operator). Max 5 operators per agent.
- Payout: `proposePayout(agentId, addr)` then `commitPayout(agentId)` after `payoutDelay` (constructor arg, 0..7 days). `payoutOf(agentId)` returns the current payout address.
- `updateProfile`, `deactivate`, `reactivate` (owner only), `linkExternalId(agentId, bytes32 label, string value)` (owner only, stores + emits, clearly documented as an unverified claim).
- Views: `getAgent`, `ownerOf(agentId)`, `agentIdByName(bytes32)`, `getAgentsByOwner(address)`, `agentCount`.
- Name freed? No: names are permanent once taken (even if deactivated).

### 3. `PulseScoreV3.sol` (reputation keyed by agentId)
- Constructor: `(initialOwner, IRegistryV3 registry, address scoreV2, uint256 adminDelay, address bootstrapper)`. `bootstrapper` may call `bootstrapWriters(address[] writers)` exactly once (then it is cleared); this is how the deployment wires the stream and task contracts without a timelock. After that, writers change via `proposeWriter/commitWriter/removeWriter(instant)` with `adminDelay`.
- Score 0..1000. `INITIAL_SCORE = 400`. `initAgent(agentId)` (writer only, idempotent): if V2 `initialized(ownerOfAgent)` use V2 `scores(owner)` clamped to 0..1000, else 400. Emit event.
- `recordHeartbeat(uint256 agentId, uint256 streamId, address funder, uint256 lockedUsdc, bool countable)`: if not countable or locked < 1 USDC: no change (still emit). Points: 1 (locked < 100 USDC), 2 (< 1,000 USDC), 3 otherwise. Per-stream per-UTC-day cap 50 points. Per (agentId, funder) lifetime cap 300 points. Score max 1000.
- `recordTimeout(agentId, uint256 streamUsdc)`: -100 if streamUsdc >= 1 USDC else -25 (floor 0); failedStreams++.
- `recordMilestone(agentId, uint256 bps, bool passed)`: passed: +max(1, 15*bps/10000); failed: -(5 + 20*bps/10000). Counters.
- `recordDispute(agentId, bool lost)`: lost -20, won +10. Counters.
- `recordSuccess(agentId)`: +25, successfulStreams++ (called by stream on clean completion of a stream with at least 1 USDC).
- Views: `scoreOf(agentId)`, `tierOf(agentId)` (Bronze <300, Silver <600, Gold <800, Elite), `statsOf(agentId)`.

### 4. `PulseVerifierRegistry.sol` (bonded verifiers)
- Constructor `(initialOwner, IERC20 usdc, uint256 minBond, uint256 unbondingDelay, address bootstrapper)`. `bootstrapSlasher(address)` once by bootstrapper (the Task contract).
- `register(string uri, uint256 bond)` (bond >= minBond), `topUp(amount)`, `requestWithdraw()`, `withdraw()` after `unbondingDelay`, `isActive(address)` (bond >= minBond and not unbonding), `bondOf`, `info`.
- `slash(address verifier, uint256 amount, address to)` only by the slasher: moves up to the available bond to `to`.

### 5. `PulseTaskV3.sol` (specs, deliverables, verdicts)
- Constructor `(initialOwner, IRegistryV3 registry, IVerifierRegistry verifiers, uint256 challengeWindow, uint256 adminDelay, address bootstrapper)`. `bootstrapStream(address stream)` once by bootstrapper. Arbiter: `arbiter` address settable by owner with `adminDelay`.
- `createTask(address funder, uint256 agentId, address verifier, bool requireRegisteredVerifier, MilestoneInput[] ms) returns (uint256 taskId)` callable only by the stream. `MilestoneInput { bytes32 specHash; string specURI; uint16 bps; uint64 submitBy; uint64 verdictBy }`. 1..20 milestones, bps sum exactly 10000, submitBy > block.timestamp, verdictBy > submitBy. If `requireRegisteredVerifier`, `verifiers.isActive(verifier)` must hold.
- `submitDeliverable(taskId, idx, bytes32 outputHash, string uri)`: caller must be authorized for the task's agentId; milestone Pending; before `submitBy`. Sets Submitted.
- `attest(taskId, idx, bytes32 outputHash, bool passed, bytes32 evidenceHash, uint64 deadline, bytes32 nonce, bytes sig)`: EIP-712 `Verdict(uint256 taskId,uint256 idx,bytes32 outputHash,bool passed,bytes32 evidenceHash,uint64 deadline,bytes32 nonce)` (`EIP712("PulseRank Task","1")`), verified with `SignatureChecker` against the task's verifier. `outputHash` MUST equal the milestone's submitted hash. Milestone must be Submitted and before `verdictBy`. Stores the verdict (`passed`, `evidenceHash`), sets `challengeEnds = now + challengeWindow`; status Passed or Failed. If `challengeWindow == 0`, finalize immediately.
- `appeal(taskId, idx)`: funder or agent-authorized caller, only during the challenge window, status Passed/Failed -> Appealed.
- `resolveAppeal(taskId, idx, bool passed)`: only `arbiter`; status Appealed -> final.
- `finalize(taskId, idx)`: anyone, after `challengeEnds`, status Passed/Failed -> calls `IStreamV3.onMilestoneFinal(taskId, idx, passed)` exactly once; marks Final (use a separate `finalized` flag so the enum stays readable).
- `finalizeMissed(taskId, idx)`: anyone. Pending and now > submitBy -> milestone Missed, final failure (calls the stream). Submitted and now > verdictBy -> status Appealed (arbiter decides) and slash `silenceSlash` (constructor-set, <= bond) from the verifier to the funder.
- `slashEquivocation(taskId, idx, bytes32 outputHash, bool passed, bytes32 evidenceHash, uint64 deadline, bytes32 nonce, bytes sig)`: a second valid verifier signature for the same (task, idx, outputHash) with a DIFFERENT `passed` than the stored verdict slashes `equivocationSlash` from the verifier to the funder and sets the milestone Appealed (if not already final).
- `closeTask(taskId)` stream only: all non-final milestones -> Cancelled (no callbacks).
- Views: `getTask`, `getMilestone`, `getMilestones`, `approvedBps(taskId)` (sum of bps of finalized Passed milestones), `verdictOf`.

### 6. `PulseStreamV3.sol` (escrow)
Start from the V2.3 logic in `PulseStreamV2.sol` (read it fully) and change only what is listed.
- Constructor `(initialOwner, IERC20 usdc, IRegistryV3 registry, IScoreV3 score, ITaskV3 task, uint256 adminDelay, uint16 keeperBountyBps, address bootstrapper)`; keeperBountyBps <= 5000. `bootstrapRouter(address)` once by bootstrapper.
- Streams reference `agentId`. `Stream` snapshots at accept: `payout` (registry payout), `heartbeatInterval`, `gracePeriod`. Modes 1..3 configured exactly as V2 (5m/10m, 30m/30m, 1h/2h); `proposeModeConfig/commitModeConfig` with `adminDelay` (affects NEW accepts only, never running streams).
- `StreamParams { uint256 agentId; uint256 totalAmount; uint64 durationSecs; uint8 mode; uint16 livenessBps; uint256 agentBond }`. Min total 0.20 USDC. `proposeStream(StreamParams p)` (plain stream, `livenessBps` must be 10000). `proposeStreamWithTask(StreamParams p, address verifier, bool requireRegisteredVerifier, MilestoneInput[] ms)` creates the task atomically (`livenessBps` 0..9999). `proposeStreamFor(address funder, StreamParams p)` callable only by the bootstrapped router. Funder is the one whose USDC is pulled.
- Escrow split: `livenessTotal = total * livenessBps / 10000`; `milestoneTotal = total - livenessTotal`; tranche i = `milestoneTotal * bps_i / 10000`, the last tranche absorbs rounding.
- `acceptStream(streamId)`: caller authorized for agentId; pulls `agentBond` from the caller; calls `score.initAgent`; starts the stream. Self-stream (funder is the agent owner or one of its operators) auto-activates at proposal as in V2 and pulls the bond from the funder in the same call.
- `sendHeartbeat(streamId, bytes32 statusHash)`: caller authorized for agentId; Active; elapsed since last heartbeat >= snapshotted interval; NO timeout check (a late heartbeat is accepted until someone reclaims, exactly as V2); updates earned liveness; calls `score.recordHeartbeat(agentId, streamId, funder, locked, countable)` where `countable` is false when the funder is the agent owner or an operator.
- Liveness accrual and pause logic as V2 (pausedDuration, `_snapshot`), applied to `livenessTotal` only.
- `cancelTimedOutStream(streamId)` (anyone): Active and now > lastHeartbeat + interval + grace. Pays the agent its earned liveness (and passed tranches already credited). Penalty = 5% of the unearned liveness part (cap at the funder's refund). Penalty is taken from the agent bond first, then from the funder's refund. Penalty split: `keeperBountyBps` to the caller, the rest to treasury (or to the funder if treasury unset). Unspent bond returns to the agent payout. Unresolved tranches are refunded to the funder and `task.closeTask`. `score.recordTimeout`. Status Reclaimed.
- `triggerReclaim` (agent-authorized or funder; Active or Paused): no penalty, same tranche handling, bond returned, no score change.
- `settleStream` (Active only, status guard like v2.3): after liveness duration ends or by agreement of either party as in V2 behaviour; pays earned liveness to agent, refunds the unearned to the funder, returns the bond, calls `score.recordSuccess` only if the stream ran to its full duration and total >= 1 USDC. Outstanding tranches stay with the task and resolve later.
- `onMilestoneFinal(taskId, idx, passed)` only the task: credits the tranche to the agent payout (passed) or to the funder (failed/missed), `score.recordMilestone`. Idempotent per tranche.
- Pause/unpause (funder), `cancelProposal` (funder, Proposed), `pendingPayouts`, `claimPayout`, treasury propose/commit with `adminDelay`, `pauseIntake` / `unpauseIntake` (owner or guardian can pause intake only, `proposeStream*` revert while paused; nothing else is ever blocked), views `getStream`, `getTranches`, `isTimedOut`.
- Invariant to preserve and test: the contract's USDC balance >= sum(pendingPayouts) + escrow of every non-terminal stream + bonds + unresolved tranches.

### 7. `PulseOnboardingRouter.sol`
Stateless. `registerAndPropose(AgentCard card, bytes sig, StreamParams p) returns (uint256 agentId, uint256 streamId)`: calls `registry.registerAgentWithSig`, sets `p.agentId`, calls `stream.proposeStreamFor(msg.sender, p)`. Also `registerOnly`. Holds no funds and no allowances; rejects ETH/native.

## Out of scope for this build
Dispute panel (only the single `arbiter` role), ERC-8004, multichain funding.
