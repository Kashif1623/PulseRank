// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {PulseReceipts} from "./PulseReceipts.sol";

/// @notice Stream lifecycle; ordinal values deliberately match V2.
enum StreamStatus { Proposed, Active, Paused, Completed, Reclaimed, Cancelled }
/// @notice Finality is tracked separately from milestone status.
enum MilestoneStatus { Pending, Submitted, Passed, Failed, Missed, Appealed, Cancelled }

struct StreamParams {
    uint256 agentId;
    uint256 totalAmount;
    uint64 durationSecs;
    uint8 mode;
    uint16 livenessBps;
    uint256 agentBond;
}

struct MilestoneInput {
    bytes32 specHash;
    string specURI;
    uint16 bps;
    uint64 submitBy;
    uint64 verdictBy;
}

/// @notice All fields, including the URI, are bound by the AgentCard signature.
struct AgentCard {
    address owner;
    bytes32 name;
    string profileURI;
    bytes32 profileHash;
    uint256 minDailyRate;
    address payout;
    address operator;
    uint64 expiry;
    bytes32 nonce;
}

interface IRegistryV3 {
    struct Agent {
        bytes32 name;
        address owner;
        address payout;
        string profileURI;
        bytes32 profileHash;
        uint256 minDailyRate;
        uint64 registeredAt;
        bool active;
    }
    /// @notice Register a profile owned by the caller; zero payout defaults to caller.
    function registerAgent(bytes32 name, string calldata uri, bytes32 profileHash, uint256 minDailyRate, address payout) external returns (uint256);
    /// @notice Submit an owner's signed registration card.
    function registerAgentWithSig(AgentCard calldata card, bytes calldata sig) external returns (uint256);
    /// @notice Validate card expiry and signer without checking or consuming its nonce.
    function isValidCardSignature(AgentCard calldata card, bytes calldata sig) external view returns (bool);
    /// @notice Check canonical right-zero-padded ASCII name syntax.
    function isValidName(bytes32 name) external view returns (bool);
    /// @notice Add an operator; only the profile owner may call.
    function addOperator(uint256 agentId, address op) external;
    /// @notice Remove an operator immediately; only the profile owner may call.
    function removeOperator(uint256 agentId, address op) external;
    /// @notice Return explicit operator membership, independent of active status.
    function isOperator(uint256 agentId, address who) external view returns (bool);
    /// @notice Return owner/operator authority, independent of active status.
    function isAuthorizedFor(uint256 agentId, address who) external view returns (bool);
    /// @notice Propose a new nonzero payout address.
    function proposePayout(uint256 agentId, address addr) external;
    /// @notice Commit the owner's matured payout proposal.
    function commitPayout(uint256 agentId) external;
    /// @notice Return current payout; streams snapshot this on activation.
    function payoutOf(uint256 agentId) external view returns (address);
    /// @notice Update the owner's profile metadata and minimum daily rate.
    function updateProfile(uint256 agentId, string calldata uri, bytes32 profileHash, uint256 minDailyRate) external;
    /// @notice Mark an owned profile inactive without revoking existing stream authority.
    function deactivate(uint256 agentId) external;
    /// @notice Reactivate an owned profile.
    function reactivate(uint256 agentId) external;
    /// @notice Store an UNVERIFIED external-identity claim made by the owner.
    function linkExternalId(uint256 agentId, bytes32 label, string calldata value) external;
    /// @notice Read an UNVERIFIED external-identity claim.
    function externalIds(uint256 agentId, bytes32 label) external view returns (string memory);
    /// @notice Return the full agent profile; unknown ids revert.
    function getAgent(uint256 agentId) external view returns (Agent memory);
    /// @notice Return the immutable profile owner; unknown ids revert.
    function ownerOf(uint256 agentId) external view returns (address);
    /// @notice Return a permanently reserved name's id, or zero.
    function agentIdByName(bytes32 name) external view returns (uint256);
    /// @notice Return all profile ids owned by an address.
    function getAgentsByOwner(address account) external view returns (uint256[] memory);
    /// @notice Return total profiles ever registered.
    function agentCount() external view returns (uint256);
}

interface IScoreV3 {
    struct Stats {
        uint256 successfulStreams;
        uint256 failedStreams;
        uint256 milestonesPassed;
        uint256 milestonesFailed;
        uint256 disputesLost;
        uint256 disputesWon;
    }
    /// @notice Consume the one-time bootstrap authority to install bounded writers.
    function bootstrapWriters(address[] calldata writers) external;
    /// @notice Propose adding a score writer after the administration delay.
    function proposeWriter(address writer) external;
    /// @notice Commit a matured writer proposal.
    function commitWriter(address writer) external;
    /// @notice Remove a writer and its pending proposal immediately.
    function removeWriter(address writer) external;
    /// @notice Initialize a registered agent once from the legacy score or 400.
    function initAgent(uint256 agentId) external;
    /// @notice Record a weighted heartbeat, subject to stream/day and funder caps.
    function recordHeartbeat(uint256 agentId, uint256 streamId, address funder, uint256 lockedUsdc, bool countable) external;
    /// @notice Record a timeout and its size-dependent score deduction.
    function recordTimeout(uint256 agentId, uint256 streamUsdc) external;
    /// @notice Record a final milestone result weighted by basis points.
    function recordMilestone(uint256 agentId, address funder, uint256 bps, bool passed) external;
    /// @notice Record a won or lost dispute.
    function recordDispute(uint256 agentId, bool lost) external;
    /// @notice Record clean completion of an eligible stream.
    function recordSuccess(uint256 agentId, address funder) external;
    /// @notice Return stored score (zero until initialized).
    function scoreOf(uint256 agentId) external view returns (uint256);
    /// @notice Return Bronze, Silver, Gold or Elite.
    function tierOf(uint256 agentId) external view returns (string memory);
    /// @notice Return stream, milestone and dispute counters.
    function statsOf(uint256 agentId) external view returns (Stats memory);
}

interface ITaskV3 {
    struct Task {
        address funder;
        uint256 agentId;
        address verifier;
        bool requireRegisteredVerifier;
        bool active;
        uint64 createdAt;
        uint256 milestoneCount;
        /// @notice Arbiter at creation; zero means only the expired-appeal path is available.
        address arbiter;
    }
    struct Milestone {
        bytes32 specHash;
        string specURI;
        uint16 bps;
        uint64 submitBy;
        uint64 verdictBy;
        bytes32 outputHash;
        string outputURI;
        MilestoneStatus status;
        uint64 challengeEnds;
        bool finalized;
    }
    struct Verdict {
        bool recorded;
        bool passed;
        bytes32 evidenceHash;
        uint64 deadline;
        bytes32 nonce;
    }
    /// @notice Set the stream exactly once using bootstrap authority.
    function bootstrapStream(address stream) external;
    /// @notice Propose an arbiter replacement subject to adminDelay.
    function proposeArbiter(address arbiter) external;
    /// @notice Commit the matured arbiter proposal.
    function commitArbiter() external;
    /// @notice Atomically create a task; only the configured stream may call.
    function createTask(address funder, uint256 agentId, address verifier, bool requireRegisteredVerifier, MilestoneInput[] calldata ms) external returns (uint256 taskId);
    /// @notice Accept verification obligations; only the named verifier may call.
    function acceptVerification(uint256 taskId) external;
    /// @notice Return whether the verifier accepted the task.
    function verifierAccepted(uint256 taskId) external view returns (bool);
    /// @notice Return when the milestone entered appeal.
    function appealedAt(uint256 taskId, uint256 idx) external view returns (uint64);
    /// @notice Resolve a timed-out appeal using the original verdict or failure on silence.
    function resolveExpiredAppeal(uint256 taskId, uint256 idx) external;
    /// @notice Submit a deliverable for an authorized agent before its deadline.
    function submitDeliverable(uint256 taskId, uint256 idx, bytes32 outputHash, string calldata uri) external;
    /// @notice Submit the verifier's output-bound EIP-712 verdict.
    function attest(uint256 taskId, uint256 idx, bytes32 outputHash, bool passed, bytes32 evidenceHash, uint64 deadline, bytes32 nonce, bytes calldata sig) external;
    /// @notice Appeal a recorded verdict inside the challenge window.
    function appeal(uint256 taskId, uint256 idx) external;
    /// @notice Resolve an appealed milestone; arbiter only.
    function resolveAppeal(uint256 taskId, uint256 idx, bool passed) external;
    /// @notice Finalize an unchallenged matured verdict exactly once.
    function finalize(uint256 taskId, uint256 idx) external;
    /// @notice Finalize a missed submission or escalate verifier silence.
    function finalizeMissed(uint256 taskId, uint256 idx) external;
    /// @notice Present a conflicting signed verdict to slash objective equivocation.
    function slashEquivocation(uint256 taskId, uint256 idx, bytes32 outputHash, bool passed, bytes32 evidenceHash, uint64 deadline, bytes32 nonce, bytes calldata sig) external;
    /// @notice Finalize overdue Pending milestones as Missed; cancel future Pending ones and return their index bits; stream only.
    function closeTask(uint256 taskId) external returns (uint256 cancelled);
    /// @notice Return task metadata and milestone count.
    function getTask(uint256 taskId) external view returns (Task memory);
    /// @notice Return one complete milestone including finality.
    function getMilestone(uint256 taskId, uint256 idx) external view returns (Milestone memory);
    /// @notice Return all milestones (at most twenty).
    function getMilestones(uint256 taskId) external view returns (Milestone[] memory);
    /// @notice Sum the weights of finalized Passed milestones.
    function approvedBps(uint256 taskId) external view returns (uint256);
    /// @notice Return the original stored signed verdict, independently of appeal outcome.
    function verdictOf(uint256 taskId, uint256 idx) external view returns (Verdict memory);
}

/// @notice Fixed companion boundary for failure-isolated score observations.
interface IScoreObservationV3 {
    function observeScore(address module, uint256 agentId) external view returns (uint256);
}

interface IStreamCompanionV3 {
    function streamViews() external view returns (IScoreObservationV3);
}

/// @notice Bounded, best-effort receipt observer. Read canonical data from msg.sender (the core).
/// @dev No return values, custody permissions, allowances or delegatecalls; each hook receives at most 100k gas.
interface IReceiptModule {
    function onFundingReceipt(uint256 streamId, bytes32 digest) external;
    function onSettlementReceipt(uint256 streamId, bytes32 digest) external;
    function onTrancheReceipt(uint256 streamId, uint256 idx, bytes32 digest) external;
}

interface IStreamV3 {
    /// @notice Immutable agent registry shared with the onboarding router.
    function registry() external view returns (IRegistryV3);
    /// @notice Outcome-aware task callback; existing boolean callback remains available.
    function onMilestoneFinalWithOutcome(uint256 taskId, uint256 idx, bool passed, PulseReceipts.TrancheOutcome outcome) external;
    struct Stream {
        address funder;
        uint256 agentId;
        address payout;
        uint256 totalAmount;
        uint64 durationSecs;
        uint8 mode;
        uint16 livenessBps;
        uint256 agentBond;
        uint256 livenessTotal;
        uint256 milestoneTotal;
        uint256 ratePerSecX18;
        uint256 startTime;
        uint256 lastHeartbeat;
        uint256 earnedAmount;
        uint256 pausedAt;
        uint256 pausedDuration;
        uint256 heartbeatInterval;
        uint256 gracePeriod;
        uint256 taskId;
        StreamStatus status;
        uint256 policyId;
        uint16 penaltyBps;
        uint16 keeperBountyBps;
        uint256 keeperFixedFee;
        address scoreModule;
        address taskModule;
        address disputeModule;
        address receiptModule;
        uint256 scoreVersion;
        uint256 taskVersion;
        uint256 disputeVersion;
        uint256 receiptVersion;
        /// @notice Treasury at proposal; zero permanently routes this stream's share to its funder.
        address treasury;
    }
    /// @notice Resolve a module-local task id without collisions across task versions.
    function streamForTask(address module, uint256 taskId) external view returns (uint256);
    /// @notice Return the bound stream status for verification acceptance.
    function taskStreamStatus(address module, uint256 taskId) external view returns (StreamStatus);
    struct Tranche {
        uint256 amount;
        uint16 bps;
        bool resolved;
        bool passed;
    }
    /// @notice Set the onboarding router exactly once using bootstrap authority.
    function bootstrapRouter(address router) external;
    /// @notice Propose bounded heartbeat settings for future activations.
    function proposeModeConfig(uint8 mode, uint256 heartbeatInterval, uint256 gracePeriod) external;
    /// @notice Commit matured settings; existing stream snapshots remain unchanged.
    function commitModeConfig(uint8 mode) external;
    /// @notice Propose a treasury replacement subject to adminDelay.
    function proposeTreasury(address treasury) external;
    /// @notice Commit a matured treasury proposal.
    function commitTreasury() external;
    /// @notice Propose a liveness-only stream, pulling the caller's USDC.
    function proposeStream(StreamParams calldata p) external returns (uint256 streamId);
    /// @notice Create a task and its escrow stream atomically.
    function proposeStreamWithTask(StreamParams calldata p, address verifier, bool requireRegisteredVerifier, MilestoneInput[] calldata ms) external returns (uint256 streamId, uint256 taskId);
    /// @notice Propose a plain stream for the funder; router only; pulls funder's USDC.
    function proposeStreamFor(address funder, StreamParams calldata p) external returns (uint256 streamId);
    /// @notice Accept and post the agent bond from the authorized caller.
    function acceptStream(uint256 streamId) external;
    /// @notice Record authorized liveness and an optional status commitment.
    function sendHeartbeat(uint256 streamId, bytes32 statusHash) external;
    /// @notice Reclaim an Active timed-out stream and credit the keeper bounty.
    function cancelTimedOutStream(uint256 streamId) external;
    /// @notice Reclaim by either party, without a timeout penalty.
    function triggerReclaim(uint256 streamId) external;
    /// @notice Settle an Active stream's liveness; outstanding tranches remain resolvable.
    function settleStream(uint256 streamId) external;
    /// @notice Resolve a task tranche exactly once; task only.
    function onMilestoneFinal(uint256 taskId, uint256 idx, bool passed) external;
    /// @notice Pause stream accrual; funder only.
    function pauseStream(uint256 streamId) external;
    /// @notice Resume stream accrual; funder only.
    function unpauseStream(uint256 streamId) external;
    /// @notice Cancel a Proposed stream; funder only.
    function cancelProposal(uint256 streamId) external;
    /// @notice Withdraw the caller's credited USDC.
    function claimPayout() external;
    /// @notice Stop new intake without blocking any running stream or payout.
    function pauseIntake() external;
    /// @notice Resume new intake; owner only.
    function unpauseIntake() external;
    /// @notice Return a recipient's claimable USDC.
    function pendingPayouts(address recipient) external view returns (uint256);
    /// @notice Return complete stream metadata and snapshots.
    function getStream(uint256 streamId) external view returns (Stream memory);
    /// @notice Return all milestone tranches.
    function getTranches(uint256 streamId) external view returns (Tranche[] memory);
    /// @notice Return whether an Active stream is past its snapshotted timeout.
    function isTimedOut(uint256 streamId) external view returns (bool);
}

interface IVerifierRegistry {
    struct VerifierInfo {
        string uri;
        uint256 bond;
        uint256 withdrawAt;
        bool registered;
        bool unbonding;
    }
    /// @notice Set the task slasher exactly once using bootstrap authority.
    function bootstrapSlasher(address slasher) external;
    /// @notice Register and escrow at least the minimum USDC bond.
    function register(string calldata uri, uint256 bond) external;
    /// @notice Increase an existing verifier's bond while not unbonding.
    function topUp(uint256 amount) external;
    /// @notice Begin the withdrawal delay and immediately cease active service.
    function requestWithdraw() external;
    /// @notice After the delay, move remaining bond into the verifier's pull payout.
    function withdraw() external;
    /// @notice Lock verifier milestone obligations; slasher only.
    function lockObligation(address verifier, uint256 n) external;
    /// @notice Release verifier milestone obligations; slasher only.
    function unlockObligation(address verifier, uint256 n) external;
    /// @notice Immutable evidence period after release of verifier obligations.
    function equivocationEvidenceWindow() external view returns (uint256);
    /// @notice Earliest safe withdrawal time after the last released obligation.
    function slashableUntil(address verifier) external view returns (uint256);
    /// @notice Return the number of outstanding verifier obligations.
    function openObligations(address verifier) external view returns (uint256);
    /// @notice Slash up to the remaining bond into the recipient's pull payout.
    function slash(address verifier, uint256 amount, address to) external;
    /// @notice Claim the caller's withdrawal or slashing proceeds.
    function claimPayout() external;
    /// @notice Return whether a registered verifier meets the bond threshold and is not exiting.
    function isActive(address verifier) external view returns (bool);
    /// @notice Return escrowed bond, excluding claimable payouts.
    function bondOf(address verifier) external view returns (uint256);
    /// @notice Return the full verifier record.
    function info(address verifier) external view returns (VerifierInfo memory);
    /// @notice Return the recipient's claimable USDC.
    function pendingPayouts(address recipient) external view returns (uint256);
}

/// @notice Optional observational extension surface. Core never delegatecalls modules,
/// grants allowances, exposes arbitrary execution, or authorizes extension withdrawals.
/// Modules may read immutable receipts and publish derived metadata under a custom slot.
interface IPulseExtensionV3 {
    /// @notice Schema version supported by this extension (must be nonzero).
    function extensionVersion() external view returns (uint256);
    /// @notice Derive an application commitment from a core funding receipt digest.
    function receiptCommitment(address core, uint256 streamId, bytes32 fundingDigest) external view returns (bytes32);
}

/// @notice Read-only V2 migration surface; never changes V2 writer configuration.
interface IScoreV2Legacy {
    /// @notice Return a wallet's legacy score.
    function scores(address account) external view returns (uint256);
    /// @notice Return whether the legacy wallet baseline was initialized.
    function initialized(address account) external view returns (bool);
}

/// @notice Additional read surface used by PulseStreamViews; IStreamV3 stays source-compatible.
/// @dev Address-valued dependency getters have the same ABI as contract-typed getters.
interface IPulseStreamReadV3 is IStreamV3 {
    /// @notice Number of streams ever created for an agent.
    function agentStreamCount(uint256 agentId) external view returns (uint256);
    /// @notice Stream id at a position of the agent's append-only stream list (oldest first).
    function agentStreams(uint256 agentId, uint256 index) external view returns (uint256);
    /// @notice Timelocked module registry used for current-slot aliases.
    function modules() external view returns (address);
    /// @notice Escrow token address.
    function usdc() external view returns (address);
    /// @notice Pending treasury proposal and maturity.
    function pendingTreasury() external view returns (address value, uint256 effectiveAt, bool exists);
    /// @notice Pending mirrored dispute proposal and maturity.
    function pendingDisputeContract() external view returns (address value, uint256 effectiveAt, bool exists);
    /// @notice Aggregate outstanding pull payouts.
    function totalPendingPayouts() external view returns (uint256);
    /// @notice Aggregate held liveness principal.
    function totalLivenessEscrow() external view returns (uint256);
    /// @notice Aggregate held agent bonds.
    function totalBondEscrow() external view returns (uint256);
    /// @notice Aggregate unresolved milestone tranches.
    function totalUnresolvedTranches() external view returns (uint256);
    /// @notice Immutable funding receipt.
    function fundingReceiptOf(uint256 streamId) external view returns (PulseReceipts.FundingReceipt memory);
    /// @notice Point-in-time core settlement receipt.
    function settlementReceiptOf(uint256 streamId) external view returns (PulseReceipts.SettlementReceipt memory);
    /// @notice Stored EIP-712 funding digest.
    function fundingReceiptHash(uint256 streamId) external view returns (bytes32);
    /// @notice Stored EIP-712 settlement digest.
    function settlementReceiptHash(uint256 streamId) external view returns (bytes32);
}
