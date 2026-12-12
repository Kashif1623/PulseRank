// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {PulsePolicy} from "./PulsePolicy.sol";
import {PulseModuleRegistry} from "./PulseModuleRegistry.sol";
import {PulseReceipts} from "./PulseReceipts.sol";
import {IRegistryV3, IScoreV3, IStreamV3, IReceiptModule, IStreamCompanionV3, StreamParams, MilestoneInput, StreamStatus} from "./IPulseV3.sol";

/// @notice Fixed-link implementation helpers for PulseStreamV3, not a registry module.
/// @dev External library calls execute in the calling stream's storage context. There is
/// no configurable implementation address, arbitrary delegatecall, or upgrade entry point.
/// Storage references are supplied by Solidity, never calculated from hardcoded slots.
/// The core retains authorization, reentrancy guards, aggregate accounting and transfers.
library PulseStreamLogic {
    uint256 private constant BPS = 10_000;
    uint256 private constant SCALE = 1e18;
    uint256 private constant SCORE_GAS = 250_000;
    uint256 private constant HOOK_GAS = 100_000;
    uint256 private constant UNKNOWN_SCORE = type(uint256).max;
    enum ScoreAction { Init, Heartbeat, Timeout, Success, Milestone }
    struct TrancheReceipts {
        mapping(uint256 => PulseReceipts.TrancheReceipt) receipts;
        mapping(uint256 => bytes32) hashes;
    }
    event ScoreUpdateFailed(uint256 indexed streamId, bytes4 selector);
    event ReceiptHookFailed(uint256 indexed streamId, bytes4 selector);
    event TrancheSettlementReceipt(uint256 indexed streamId, uint256 indexed idx, uint8 outcome, uint256 toAgent, uint256 toFunder, int256 scoreDelta, uint256 timestamp);

    /// @notice All score interactions are bounded and best effort, including reads.
    function readScore(IStreamV3.Stream storage s, uint256 streamId) public returns (uint256) {
        if (s.scoreModule.code.length == 0) {
            emit ScoreUpdateFailed(streamId, IScoreV3.scoreOf.selector);
            return UNKNOWN_SCORE;
        }
        // The companion boundary also catches malformed ABI return data: decoding failures
        // inside a direct try-return clause are otherwise not caught by that same clause.
        try IStreamCompanionV3(address(this)).streamViews().observeScore{gas: 40_000}(s.scoreModule, s.agentId) returns (uint256 value) {
            if (value <= 1000) return value;
        } catch {}
        emit ScoreUpdateFailed(streamId, IScoreV3.scoreOf.selector);
        return UNKNOWN_SCORE;
    }

    function scoreDelta(IStreamV3.Stream storage s, uint256 streamId, uint256 before_) internal returns (int256) {
        uint256 after_ = readScore(s, streamId);
        // Unavailable observations never fabricate a score movement or affect custody.
        if (before_ == UNKNOWN_SCORE || after_ == UNKNOWN_SCORE) return 0;
        return int256(after_) - int256(before_);
    }

    function updateScore(IStreamV3.Stream storage s, uint256 streamId, ScoreAction action,
        uint256 value, bool flag) public
    {
        bytes4 selector = action == ScoreAction.Init ? IScoreV3.initAgent.selector
            : action == ScoreAction.Heartbeat ? IScoreV3.recordHeartbeat.selector
            : action == ScoreAction.Timeout ? IScoreV3.recordTimeout.selector
            : action == ScoreAction.Success ? IScoreV3.recordSuccess.selector : IScoreV3.recordMilestone.selector;
        if (s.scoreModule.code.length == 0) {
            emit ScoreUpdateFailed(streamId, selector);
            return;
        }
        if (action == ScoreAction.Init) {
            selector = IScoreV3.initAgent.selector;
            try IScoreV3(s.scoreModule).initAgent{gas: SCORE_GAS}(s.agentId) { return; } catch {}
        } else if (action == ScoreAction.Heartbeat) {
            selector = IScoreV3.recordHeartbeat.selector;
            try IScoreV3(s.scoreModule).recordHeartbeat{gas: SCORE_GAS}(s.agentId, streamId, s.funder, value, flag) { return; } catch {}
        } else if (action == ScoreAction.Timeout) {
            selector = IScoreV3.recordTimeout.selector;
            try IScoreV3(s.scoreModule).recordTimeout{gas: SCORE_GAS}(s.agentId, s.totalAmount) { return; } catch {}
        } else if (action == ScoreAction.Success) {
            selector = IScoreV3.recordSuccess.selector;
            try IScoreV3(s.scoreModule).recordSuccess{gas: SCORE_GAS}(s.agentId, s.funder) { return; } catch {}
        } else {
            selector = IScoreV3.recordMilestone.selector;
            try IScoreV3(s.scoreModule).recordMilestone{gas: SCORE_GAS}(s.agentId, s.funder, value, flag) { return; } catch {}
        }
        emit ScoreUpdateFailed(streamId, selector);
    }

    function recordMilestoneReceipt(TrancheReceipts storage store, IStreamV3.Stream storage s,
        uint256 streamId, uint256 idx, PulseReceipts.TrancheOutcome outcome,
        uint256 amount, uint16 bps, bool passed, bool isSelfFunded) external
    {
        uint256 before_ = readScore(s, streamId);
        if (!passed || !isSelfFunded) updateScore(s, streamId, ScoreAction.Milestone, bps, passed);
        recordTranche(store, s, streamId, idx, outcome, amount, passed, before_);
    }

    /// @notice Write once per tranche index; other tranche and core receipts remain untouched.
    function recordTranche(TrancheReceipts storage store, IStreamV3.Stream storage s,
        uint256 streamId, uint256 idx, PulseReceipts.TrancheOutcome outcome,
        uint256 amount, bool passed, uint256 before_) public
    {
        if (store.hashes[idx] != bytes32(0)) return;
        int256 delta = outcome == PulseReceipts.TrancheOutcome.Cancelled ? int256(0) : scoreDelta(s, streamId, before_);
        PulseReceipts.TrancheReceipt memory r = PulseReceipts.TrancheReceipt(
            streamId, idx, uint8(outcome), passed ? amount : 0, passed ? 0 : amount, delta, block.timestamp
        );
        store.receipts[idx] = r;
        bytes32 digest = typedDigest(address(this), PulseReceipts.hash(r));
        store.hashes[idx] = digest;
        emit TrancheSettlementReceipt(streamId, idx, r.outcome, r.toAgent, r.toFunder, delta, r.timestamp);
        if (s.receiptModule != address(0)) {
            if (s.receiptModule.code.length == 0) {
                emit ReceiptHookFailed(streamId, IReceiptModule.onTrancheReceipt.selector);
                return;
            }
            try IReceiptModule(s.receiptModule).onTrancheReceipt{gas: HOOK_GAS}(streamId, idx, digest) {} catch {
                emit ReceiptHookFailed(streamId, IReceiptModule.onTrancheReceipt.selector);
            }
        }
    }
    bytes32 private constant DOMAIN_TYPEHASH = keccak256(
        "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
    );

    struct SettlementAmounts {
        uint256 earned;
        uint256 refund;
        uint256 penalty;
        uint256 bondReturned;
        uint256 bondSlashed;
        uint256 scoreBefore;
        uint256 unresolved;
    }

    error AmountTooLow();
    error AgentInactive();
    error InvalidDuration();
    error InvalidMode();
    error ZeroAddress();
    error InvalidBps();
    error InvalidTranche();
    error WrongStatus();

    event TrancheCreated(uint256 indexed streamId, uint256 indexed idx, uint256 amount, uint16 bps);
    event TrancheRefunded(uint256 indexed streamId, uint256 indexed idx, uint256 amount);
    event StreamFundingReceipt(uint256 indexed streamId, address funder, uint256 agentId, address agentOwner, address token, uint256 totalAmount, uint64 durationSecs, uint8 mode, uint256 taskId, uint256 policyId, uint16 penaltyBps, uint256 requiredBond, uint256 timestamp);
    event StreamSettlementReceipt(uint256 indexed streamId, uint8 outcome, uint256 agentEarned, uint256 funderRefund, uint256 penalty, uint256 bondReturned, uint256 bondSlashed, uint256 timestamp);

    /// @notice Fixed-point accrual helper kept outside the custody runtime.
    function snapshot(IStreamV3.Stream storage s) external view returns (uint256 activeElapsed, uint256 earned) {
        if (block.timestamp <= s.startTime) return (0, 0);
        uint256 elapsed = block.timestamp - s.startTime;
        uint256 totalPaused = s.pausedDuration;
        if (s.status == StreamStatus.Paused) totalPaused += block.timestamp - s.pausedAt;
        activeElapsed = totalPaused >= elapsed ? 0 : elapsed - totalPaused;
        if (activeElapsed > s.durationSecs) activeElapsed = s.durationSecs;
        earned = Math.min(Math.mulDiv(s.ratePerSecX18, activeElapsed, SCALE), s.livenessTotal);
    }

    /// @notice Validate and write immutable proposal economics and module snapshots.
    /// @dev The core validates intake/funder first and accounts/transfers after this call.
    function initialize(
        IStreamV3.Stream storage s,
        IRegistryV3 registry,
        PulsePolicy policy,
        PulseModuleRegistry modules,
        address funder,
        StreamParams calldata p,
        uint256 heartbeatInterval,
        uint256 gracePeriod
    ) external {
        if (!registry.getAgent(p.agentId).active) revert AgentInactive();
        uint256 policyId = policy.currentPolicyId();
        PulsePolicy.Policy memory economics = policy.getPolicy(policyId);
        if (p.totalAmount < economics.minStreamAmount) revert AmountTooLow();
        if (p.durationSecs < economics.minDuration || p.durationSecs > economics.maxDuration) revert InvalidDuration();
        if (p.mode < 1 || p.mode > 3) revert InvalidMode();
        s.funder = funder;
        s.agentId = p.agentId;
        s.totalAmount = p.totalAmount;
        s.durationSecs = p.durationSecs;
        s.mode = p.mode;
        s.livenessBps = p.livenessBps;
        s.policyId = policyId;
        s.penaltyBps = economics.penaltyBps;
        s.keeperBountyBps = economics.keeperBountyBps;
        s.keeperFixedFee = economics.keeperFixedFee;
        s.agentBond = Math.max(p.agentBond, Math.max(economics.bondMinAmount, Math.mulDiv(p.totalAmount, economics.bondBps, BPS)));
        s.heartbeatInterval = heartbeatInterval;
        s.gracePeriod = gracePeriod;
        (s.scoreModule, s.scoreVersion) = modules.currentModule(modules.SCORE());
        (s.taskModule, s.taskVersion) = modules.currentModule(modules.TASK());
        (s.disputeModule, s.disputeVersion) = modules.currentModule(modules.DISPUTE());
        (s.receiptModule, s.receiptVersion) = modules.currentModule(modules.RECEIPT());
        if (s.scoreModule.code.length == 0) revert ZeroAddress();
        s.livenessTotal = Math.mulDiv(p.totalAmount, p.livenessBps, BPS);
        s.milestoneTotal = p.totalAmount - s.livenessTotal;
        s.ratePerSecX18 = Math.mulDiv(s.livenessTotal, SCALE, p.durationSecs);
        s.status = StreamStatus.Proposed;
    }

    /// @notice Allocate bounded milestone tranches; the final tranche absorbs dust.
    /// @dev The core enforces the original 1..20 milestone bound before calling.
    function createTranches(
        IStreamV3.Tranche[] storage tranches,
        uint256 streamId,
        uint256 milestoneTotal,
        MilestoneInput[] calldata ms
    ) external {
        uint256 allocated;
        uint256 bpsSum;
        for (uint256 i; i < ms.length; ++i) {
            bpsSum += ms[i].bps;
            uint256 amount = i + 1 == ms.length ? milestoneTotal - allocated
                : Math.mulDiv(milestoneTotal, ms[i].bps, BPS);
            allocated += amount;
            tranches.push(IStreamV3.Tranche(amount, ms[i].bps, false, false));
            emit TrancheCreated(streamId, i, amount, ms[i].bps);
        }
        if (bpsSum != BPS) revert InvalidBps();
    }

    /// @notice Resolve one tranche, returning whether aggregate accounting is needed.
    /// @dev Duplicate callbacks remain no-ops even before checking stream status.
    function resolveTranche(
        IStreamV3.Tranche[] storage tranches,
        IStreamV3.Stream storage s,
        uint256 idx,
        bool passed
    ) external returns (bool changed, uint256 amount, uint16 bps) {
        if (idx >= tranches.length) revert InvalidTranche();
        IStreamV3.Tranche storage t = tranches[idx];
        if (t.resolved) return (false, 0, 0);
        if (s.status == StreamStatus.Proposed) revert WrongStatus();
        t.resolved = true;
        t.passed = passed;
        return (true, t.amount, t.bps);
    }

    /// @notice Refund only future Pending tranches selected by the bound task's bitmap.
    /// @dev Overdue callbacks execute in the core before this helper; resolved entries are skipped.
    function cancelTranches(IStreamV3.Tranche[] storage tranches, uint256 streamId, uint256 cancelled)
        external returns (uint256 refund)
    {
        for (uint256 i; i < tranches.length; ++i) {
            if ((cancelled & (uint256(1) << i)) != 0 && !tranches[i].resolved) {
                tranches[i].resolved = true;
                refund += tranches[i].amount;
                emit TrancheRefunded(streamId, i, tranches[i].amount);
            }
        }
    }

    function recordCancelledTranches(TrancheReceipts storage store, IStreamV3.Tranche[] storage tranches,
        IStreamV3.Stream storage s, uint256 streamId, uint256 cancelled) external
    {
        for (uint256 i; i < tranches.length; ++i) {
            if ((cancelled & (uint256(1) << i)) != 0) {
                recordTranche(store, s, streamId, i, PulseReceipts.TrancheOutcome.Cancelled,
                    tranches[i].amount, false, UNKNOWN_SCORE);
            }
        }
    }

    /// @notice Build/store the original immutable funding receipt and emit the core event.
    /// @dev address(this) is the stream under the compiler-generated library delegatecall.
    function recordFunding(
        IStreamV3.Stream storage s,
        PulseReceipts.FundingReceipt storage destination,
        uint256 streamId,
        IRegistryV3 registry,
        address token
    ) external returns (bytes32 digest) {
        PulseReceipts.FundingReceipt memory r;
        r.receiptId = streamId;
        r.streamId = streamId;
        r.funder = s.funder;
        r.agentId = s.agentId;
        r.agentOwner = registry.ownerOf(s.agentId);
        r.token = token;
        r.totalAmount = s.totalAmount;
        r.durationSecs = s.durationSecs;
        r.mode = s.mode;
        r.taskId = s.taskId;
        r.policyId = s.policyId;
        r.penaltyBps = s.penaltyBps;
        r.requiredBond = s.agentBond;
        r.timestamp = block.timestamp;
        r.blockNumber = block.number;
        r.rulesHash = keccak256(abi.encode(s.policyId, s.penaltyBps, s.keeperBountyBps, s.keeperFixedFee,
            s.agentBond, s.heartbeatInterval, s.gracePeriod, s.scoreModule, s.taskModule,
            s.disputeModule, s.receiptModule, s.scoreVersion, s.taskVersion, s.disputeVersion, s.receiptVersion, s.treasury));
        destination.receiptId = r.receiptId;
        destination.streamId = r.streamId;
        destination.funder = r.funder;
        destination.agentId = r.agentId;
        destination.agentOwner = r.agentOwner;
        destination.token = r.token;
        destination.totalAmount = r.totalAmount;
        destination.durationSecs = r.durationSecs;
        destination.mode = r.mode;
        destination.taskId = r.taskId;
        destination.policyId = r.policyId;
        destination.penaltyBps = r.penaltyBps;
        destination.requiredBond = r.requiredBond;
        destination.timestamp = r.timestamp;
        destination.blockNumber = r.blockNumber;
        destination.rulesHash = r.rulesHash;
        digest = typedDigest(address(this), PulseReceipts.hash(r));
        emit StreamFundingReceipt(streamId, s.funder, s.agentId, r.agentOwner, token, s.totalAmount,
            s.durationSecs, s.mode, s.taskId, s.policyId, s.penaltyBps, s.agentBond, block.timestamp);
    }

    /// @notice Store the point-in-time settlement receipt without changing later tranche finality.
    /// @dev Earned/refund include already resolved tranches, supplied by the core.
    function recordSettlement(
        IStreamV3.Stream storage s,
        PulseReceipts.SettlementReceipt storage destination,
        uint256 streamId,
        SettlementAmounts memory a
    ) external returns (bytes32 digest) {
        PulseReceipts.SettlementReceipt memory r = PulseReceipts.SettlementReceipt(
            streamId, streamId, uint8(s.status), a.earned, a.refund,
            a.penalty, a.bondReturned, a.bondSlashed, block.timestamp, block.number,
            scoreDelta(s, streamId, a.scoreBefore), a.unresolved
        );
        destination.receiptId = r.receiptId;
        destination.streamId = r.streamId;
        destination.outcome = r.outcome;
        destination.agentEarned = r.agentEarned;
        destination.funderRefund = r.funderRefund;
        destination.penalty = r.penalty;
        destination.bondReturned = r.bondReturned;
        destination.bondSlashed = r.bondSlashed;
        destination.timestamp = r.timestamp;
        destination.blockNumber = r.blockNumber;
        destination.scoreChange = r.scoreChange;
        destination.unresolvedTranches = r.unresolvedTranches;
        digest = typedDigest(address(this), PulseReceipts.hash(r));
        emit StreamSettlementReceipt(streamId, r.outcome, r.agentEarned, r.funderRefund,
            a.penalty, a.bondReturned, a.bondSlashed, block.timestamp);
    }

    /// @notice Notify only after the core has stored its canonical hash.
    function notifyReceipt(IStreamV3.Stream storage s, uint256 streamId, bytes32 digest, bool funding) external {
        if (s.receiptModule == address(0)) return;
        if (s.receiptModule.code.length == 0) {
            emit ReceiptHookFailed(streamId, funding ? IReceiptModule.onFundingReceipt.selector : IReceiptModule.onSettlementReceipt.selector);
            return;
        }
        if (funding) {
            try IReceiptModule(s.receiptModule).onFundingReceipt{gas: HOOK_GAS}(streamId, digest) {} catch {
                emit ReceiptHookFailed(streamId, IReceiptModule.onFundingReceipt.selector);
            }
        } else {
            try IReceiptModule(s.receiptModule).onSettlementReceipt{gas: HOOK_GAS}(streamId, digest) {} catch {
                emit ReceiptHookFailed(streamId, IReceiptModule.onSettlementReceipt.selector);
            }
        }
    }

    /// @dev Identical to the original OZ EIP712("PulseRank Receipt", "1") domain.
    /// Recomputed with the live chain id so a fork/chain-id change cannot reuse a stale domain.
    function domainSeparator(address core) internal view returns (bytes32) {
        return keccak256(abi.encode(DOMAIN_TYPEHASH, keccak256("PulseRank Receipt"),
            keccak256("1"), block.chainid, core));
    }

    function typedDigest(address core, bytes32 structHash) internal view returns (bytes32) {
        return keccak256(abi.encodePacked(hex"1901", domainSeparator(core), structHash));
    }
}
