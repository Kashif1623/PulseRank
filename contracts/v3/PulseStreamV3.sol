// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {PulsePolicy} from "./PulsePolicy.sol";
import {PulseModuleRegistry} from "./PulseModuleRegistry.sol";
import {PulseReceipts} from "./PulseReceipts.sol";
import {PulseStreamLogic} from "./PulseStreamLogic.sol";
import {PulseStreamViews} from "./PulseStreamViews.sol";
import {IRegistryV3, IScoreV3, ITaskV3, IStreamV3, IPulseStreamReadV3, StreamParams, MilestoneInput, StreamStatus} from "./IPulseV3.sol";

/// @title PulseStreamV3
/// @notice USDC liveness escrow, independently resolved milestone tranches and agent bonds.
/// @dev Based on the V2.3 lifecycle. USDC must be the configured six-decimal, non-rebasing,
///      non-fee-on-transfer token. No rescue or administrative token withdrawal exists.
///      Balance >= totalPendingPayouts + totalLivenessEscrow + totalBondEscrow
///      + totalUnresolvedTranches. Completed streams can still hold unresolved tranches.
///      PulseStreamLogic is fixed at link time, not an upgradeable registry module.
contract PulseStreamV3 is IStreamV3, Ownable2Step, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 public constant MIN_AMOUNT = 200_000;
    // Launch default; effective per-stream economics come only from the policy snapshot.
    uint256 public constant PENALTY_BPS = 0;
    uint256 private constant BPS = 10_000;
    uint256 private constant SCALE = 1e18;

    IERC20 public immutable usdc;
    IRegistryV3 public immutable override registry;
    PulsePolicy public immutable policy;
    PulseModuleRegistry public immutable modules;
    uint256 public immutable adminDelay;
    PulseStreamViews public immutable streamViews;
    mapping(address => mapping(uint256 => uint256)) public override streamForTask;
    mapping(uint256 => PulseReceipts.FundingReceipt) private _fundingReceipts;
    mapping(uint256 => PulseReceipts.SettlementReceipt) private _settlementReceipts;
    mapping(uint256 => bytes32) public fundingReceiptHash;
    mapping(uint256 => bytes32) public settlementReceiptHash;
    mapping(uint256 => PulseStreamLogic.TrancheReceipts) private _trancheReceipts;
    event ScoreUpdateFailed(uint256 indexed streamId, bytes4 selector);
    event ReceiptHookFailed(uint256 indexed streamId, bytes4 selector);
    event TrancheSettlementReceipt(uint256 indexed streamId, uint256 indexed idx, uint8 outcome, uint256 toAgent, uint256 toFunder, int256 scoreDelta, uint256 timestamp);
    mapping(uint256 => uint256) public trancheEarned;
    mapping(uint256 => uint256) public trancheRefunded;
    uint256 private _closingStream;
    AddressProposal public pendingDisputeContract;
    event DisputeContractProposed(address indexed pending, uint256 effectiveAt);
    event DisputeContractSet(address indexed disputeContract);
    event RegistriesConfigured(address indexed policy, address indexed modules);
    event DisputeCallbackExecuted(uint256 indexed disputeId, bool agentWon);
    event StreamFundingReceipt(uint256 indexed streamId, address funder, uint256 agentId, address agentOwner, address token, uint256 totalAmount, uint64 durationSecs, uint8 mode, uint256 taskId, uint256 policyId, uint16 penaltyBps, uint256 requiredBond, uint256 timestamp);
    event StreamSettlementReceipt(uint256 indexed streamId, uint8 outcome, uint256 agentEarned, uint256 funderRefund, uint256 penalty, uint256 bondReturned, uint256 bondSlashed, uint256 timestamp);
    // IERC5267 event retained after moving EIP-712 implementation to the companion.
    event EIP712DomainChanged();
    address public bootstrapper;
    address public router;
    address public treasury;
    address public guardian;
    bool public intakePaused;
    uint256 public nextStreamId = 1;

    struct ModeConfig {
        uint256 heartbeatInterval;
        uint256 gracePeriod;
    }
    struct ModeProposal {
        ModeConfig config;
        uint256 effectiveAt;
        bool exists;
    }
    struct AddressProposal {
        address value;
        uint256 effectiveAt;
        bool exists;
    }

    mapping(uint8 => ModeConfig) private _modes;
    mapping(uint8 => ModeProposal) public pendingModes;
    AddressProposal public pendingTreasury;
    AddressProposal public pendingGuardian;
    mapping(uint256 => Stream) private _streams;
    mapping(uint256 => Tranche[]) private _tranches;
    mapping(uint256 => uint256) public streamOfTask;
    mapping(uint256 => uint256) public unresolvedTrancheAmount;
    /// @notice Sticky proposal/activation self-funding snapshot; excludes positive rewards, never failures.
    mapping(uint256 => bool) public selfFunded;
    mapping(uint256 => uint256[]) public agentStreams;
    mapping(address => uint256[]) public funderStreams;
    mapping(address => uint256) public override pendingPayouts;
    uint256 public totalPendingPayouts;
    uint256 public totalLivenessEscrow;
    uint256 public totalBondEscrow;
    uint256 public totalUnresolvedTranches;

    error ZeroAddress();
    error InvalidDelay();
    error InvalidMode();
    error InvalidBps();
    error InvalidDuration();
    error AmountTooLow();
    error AgentInactive();
    error NotAuthorized();
    error UnknownStream(uint256 streamId);
    error WrongStatus();
    error IntakePaused();
    error NoProposal();
    error TimelockNotExpired();
    error HeartbeatTooEarly();
    error StreamNotTimedOut();
    error InvalidTask();
    error InvalidMilestoneCount();
    error InvalidTranche();
    error NoPayout();
    error RenounceDisabled();

    event StreamConfigured(address indexed usdc, address indexed registry, address indexed score, address task, uint256 adminDelay, uint16 keeperBountyBps, address bootstrapper);
    event RouterBootstrapped(address indexed bootstrapper, address indexed router);
    event ModeConfigProposed(uint8 indexed mode, uint256 heartbeatInterval, uint256 gracePeriod, uint256 effectiveAt);
    event ModeConfigUpdated(uint8 indexed mode, uint256 heartbeatInterval, uint256 gracePeriod);
    event TreasuryProposed(address indexed treasury, uint256 effectiveAt);
    event TreasuryCommitted(address indexed treasury);
    event TreasurySet(address indexed treasury);
    event GuardianProposed(address indexed guardian, uint256 effectiveAt);
    event GuardianCommitted(address indexed guardian);
    event IntakePauseChanged(bool paused, address indexed caller);
    event StreamProposed(uint256 indexed streamId, address indexed funder, uint256 indexed agentId, uint256 totalAmount, uint64 durationSecs, uint8 mode, uint16 livenessBps, uint256 agentBond);
    event TaskBound(uint256 indexed streamId, uint256 indexed taskId);
    event TrancheCreated(uint256 indexed streamId, uint256 indexed idx, uint256 amount, uint16 bps);
    event StreamActivated(uint256 indexed streamId, address indexed bondPayer, address payout, uint256 startTime, uint256 heartbeatInterval, uint256 gracePeriod, bool selfFunded);
    event StreamCancelled(uint256 indexed streamId);
    event HeartbeatSent(uint256 indexed streamId, uint256 timestamp, uint256 earnedAmount, bytes32 statusHash);
    /// @dev R6: statusHash of the heartbeat recorded by the activation transaction itself.
    ///      Only an agent-side caller can activate, so this is real proof of life, never a funder-only event.
    bytes32 internal constant INITIAL_HEARTBEAT = keccak256("pulserank.heartbeat.initial");
    event StreamPaused(uint256 indexed streamId, uint256 timestamp);
    event StreamUnpaused(uint256 indexed streamId, uint256 pausedDuration);
    event StreamCompleted(uint256 indexed streamId, uint256 earned, uint256 refund, bool fullDuration);
    event StreamReclaimed(uint256 indexed streamId, address indexed caller, uint256 earned, uint256 refund);
    event StreamTimedOut(uint256 indexed streamId, address indexed keeper, uint256 earned, uint256 penalty, uint256 bondSlashed, uint256 bounty, uint256 refund);
    event BondReturned(uint256 indexed streamId, address indexed payout, uint256 amount);
    event TrancheFinal(uint256 indexed streamId, uint256 indexed idx, bool passed, uint256 amount);
    event TrancheRefunded(uint256 indexed streamId, uint256 indexed idx, uint256 amount);
    event PayoutCredited(address indexed recipient, uint256 amount);
    event PayoutClaimed(address indexed recipient, uint256 amount);

    /// @notice Configure immutable dependencies, bounded delay/bounty, and optional bootstrapper.
    /// @dev Constructor ABI is unchanged. Creates the immutable read-only companion;
    /// the external PulseStreamLogic library must be deployed and linked beforehand.
    constructor(
        address initialOwner,
        IERC20 usdc_,
        IRegistryV3 registry_,
        PulsePolicy policy_,
        PulseModuleRegistry modules_,
        uint256 adminDelay_,
        address bootstrapper_
    ) Ownable(initialOwner) {
        if (address(usdc_) == address(0) || address(registry_) == address(0)
            || address(policy_).code.length == 0 || address(modules_).code.length == 0) revert ZeroAddress();
        if (adminDelay_ > 30 days) revert InvalidDelay();
        usdc = usdc_;
        registry = registry_;
        policy = policy_;
        modules = modules_;
        adminDelay = adminDelay_;
        bootstrapper = bootstrapper_;
        streamViews = new PulseStreamViews(IPulseStreamReadV3(address(this)));
        _modes[1] = ModeConfig(300, 600);
        _modes[2] = ModeConfig(1800, 1800);
        _modes[3] = ModeConfig(3600, 7200);
        emit StreamConfigured(address(usdc_), address(registry_), address(0), address(0), adminDelay_, 4000, bootstrapper_);
        emit RegistriesConfigured(address(policy_), address(modules_));
        emit ModeConfigUpdated(1, 300, 600);
        emit ModeConfigUpdated(2, 1800, 1800);
        emit ModeConfigUpdated(3, 3600, 7200);
    }

    /// @notice Ownership renunciation is permanently disabled.
    function renounceOwnership() public view override onlyOwner {
        revert RenounceDisabled();
    }

    /// @inheritdoc IStreamV3
    function bootstrapRouter(address router_) external override {
        if (msg.sender != bootstrapper) revert NotAuthorized();
        if (router_ == address(0)) revert ZeroAddress();
        bootstrapper = address(0);
        router = router_;
        emit RouterBootstrapped(msg.sender, router_);
    }

    /// @inheritdoc IStreamV3
    function proposeModeConfig(uint8 mode, uint256 heartbeatInterval, uint256 gracePeriod) external override onlyOwner {
        if (mode < 1 || mode > 3 || heartbeatInterval < 300 || heartbeatInterval > 3600
            || gracePeriod < 300 || gracePeriod > 7200) revert InvalidMode();
        uint256 effectiveAt = block.timestamp + adminDelay;
        pendingModes[mode] = ModeProposal(ModeConfig(heartbeatInterval, gracePeriod), effectiveAt, true);
        emit ModeConfigProposed(mode, heartbeatInterval, gracePeriod, effectiveAt);
    }

    /// @inheritdoc IStreamV3
    function commitModeConfig(uint8 mode) external override onlyOwner {
        ModeProposal memory p = pendingModes[mode];
        _requireMature(p.exists, p.effectiveAt);
        _modes[mode] = p.config;
        delete pendingModes[mode];
        emit ModeConfigUpdated(mode, p.config.heartbeatInterval, p.config.gracePeriod);
    }

    /// @inheritdoc IStreamV3
    function proposeTreasury(address treasury_) external override onlyOwner {
        if (treasury_ == address(0)) revert ZeroAddress();
        pendingTreasury = AddressProposal(treasury_, block.timestamp + adminDelay, true);
        emit TreasuryProposed(treasury_, pendingTreasury.effectiveAt);
    }

    /// @inheritdoc IStreamV3
    function commitTreasury() external override onlyOwner {
        AddressProposal memory p = pendingTreasury;
        _requireMature(p.exists, p.effectiveAt);
        treasury = p.value;
        delete pendingTreasury;
        emit TreasuryCommitted(treasury);
        emit TreasurySet(treasury);
    }

    /// @notice Propose the intake-only guardian; zero disables the role after the delay.
    function proposeGuardian(address guardian_) external onlyOwner {
        pendingGuardian = AddressProposal(guardian_, block.timestamp + adminDelay, true);
        emit GuardianProposed(guardian_, pendingGuardian.effectiveAt);
    }

    /// @notice Commit a matured guardian change; guardians cannot resume intake or move funds.
    function commitGuardian() external onlyOwner {
        AddressProposal memory p = pendingGuardian;
        _requireMature(p.exists, p.effectiveAt);
        guardian = p.value;
        delete pendingGuardian;
        emit GuardianCommitted(guardian);
    }

    /// @inheritdoc IStreamV3
    function pauseIntake() external override {
        if (msg.sender != owner() && msg.sender != guardian) revert NotAuthorized();
        if (intakePaused) revert WrongStatus();
        intakePaused = true;
        emit IntakePauseChanged(true, msg.sender);
    }

    /// @inheritdoc IStreamV3
    function unpauseIntake() external override onlyOwner {
        if (!intakePaused) revert WrongStatus();
        intakePaused = false;
        emit IntakePauseChanged(false, msg.sender);
    }

    /// @inheritdoc IStreamV3
    function proposeStream(StreamParams calldata p) external override nonReentrant returns (uint256 streamId) {
        if (p.livenessBps != BPS) revert InvalidBps();
        streamId = _propose(msg.sender, p);
        _recordFunding(streamId);
        _autoActivate(streamId);
    }

    /// @inheritdoc IStreamV3
    function proposeStreamFor(address funder, StreamParams calldata p) external override nonReentrant returns (uint256 streamId) {
        if (msg.sender != router) revert NotAuthorized();
        if (p.livenessBps != BPS) revert InvalidBps();
        streamId = _propose(funder, p);
        _recordFunding(streamId);
        _autoActivate(streamId);
    }

    /// @inheritdoc IStreamV3
    function proposeStreamWithTask(
        StreamParams calldata p, address verifier, bool requireRegisteredVerifier, MilestoneInput[] calldata ms
    ) external override nonReentrant returns (uint256 streamId, uint256 taskId) {
        if (p.livenessBps >= BPS) revert InvalidBps();
        if (ms.length == 0 || ms.length > 20) revert InvalidMilestoneCount();
        streamId = _propose(msg.sender, p);
        Stream storage s = _streams[streamId];
        if (s.taskModule == address(0)) revert InvalidTask();
        taskId = ITaskV3(s.taskModule).createTask(msg.sender, p.agentId, verifier, requireRegisteredVerifier, ms);
        if (taskId == 0 || streamForTask[s.taskModule][taskId] != 0) revert InvalidTask();
        s.taskId = taskId;
        streamForTask[s.taskModule][taskId] = streamId;
        // Legacy convenience lookup is only unambiguous for the first module using an id.
        if (streamOfTask[taskId] == 0) streamOfTask[taskId] = streamId;
        PulseStreamLogic.createTranches(_tranches[streamId], streamId, s.milestoneTotal, ms);
        emit TaskBound(streamId, taskId);
        _recordFunding(streamId);
        _autoActivate(streamId);
    }

    /// @inheritdoc IStreamV3
    function acceptStream(uint256 streamId) external override nonReentrant {
        Stream storage s = _stream(streamId);
        if (s.status != StreamStatus.Proposed) revert WrongStatus();
        _requireAgent(s);
        _activate(streamId, s, msg.sender);
    }

    /// @inheritdoc IStreamV3
    function cancelProposal(uint256 streamId) external override nonReentrant {
        Stream storage s = _stream(streamId);
        if (msg.sender != s.funder) revert NotAuthorized();
        if (s.status != StreamStatus.Proposed) revert WrongStatus();
        s.status = StreamStatus.Cancelled;
        totalLivenessEscrow -= s.livenessTotal;
        _credit(s.funder, s.livenessTotal);
        _closeTranches(streamId, s);
        _recordSettlement(streamId, 0, s.livenessTotal, 0, 0, 0, type(uint256).max);
        emit StreamCancelled(streamId);
    }

    /// @inheritdoc IStreamV3
    /// @dev Like V2.3, no timeout check: a heartbeat may rescue a stream until reclaim wins.
    function sendHeartbeat(uint256 streamId, bytes32 statusHash) external override nonReentrant {
        Stream storage s = _stream(streamId);
        if (s.status != StreamStatus.Active) revert WrongStatus();
        _requireAgent(s);
        if (_elapsed(s)) revert WrongStatus(); // R6: a finished stream takes no more heartbeats (no post-end score farming)
        if (block.timestamp - s.lastHeartbeat < s.heartbeatInterval) revert HeartbeatTooEarly();
        (, uint256 earned) = _snapshot(s);
        if (earned > s.earnedAmount) s.earnedAmount = earned;
        s.lastHeartbeat = block.timestamp;
        // Locked principal excludes already credited tranches and the agent's own bond.
        uint256 locked = s.livenessTotal - s.earnedAmount + unresolvedTrancheAmount[streamId];
        bool countable = _countable(streamId, s);
        PulseStreamLogic.updateScore(s, streamId, PulseStreamLogic.ScoreAction.Heartbeat, locked, countable);
        emit HeartbeatSent(streamId, block.timestamp, s.earnedAmount, statusHash);
    }

    /// @inheritdoc IStreamV3
    function pauseStream(uint256 streamId) external override nonReentrant {
        Stream storage s = _stream(streamId);
        if (msg.sender != s.funder) revert NotAuthorized();
        if (s.status != StreamStatus.Active || _elapsed(s)) revert WrongStatus(); // R6: cannot pause a finished stream
        s.status = StreamStatus.Paused;
        s.pausedAt = block.timestamp;
        emit StreamPaused(streamId, block.timestamp);
    }

    /// @inheritdoc IStreamV3
    function unpauseStream(uint256 streamId) external override nonReentrant {
        Stream storage s = _stream(streamId);
        if (msg.sender != s.funder) revert NotAuthorized();
        if (s.status != StreamStatus.Paused) revert WrongStatus();
        s.pausedDuration += block.timestamp - s.pausedAt;
        s.pausedAt = 0;
        s.status = StreamStatus.Active;
        s.lastHeartbeat = block.timestamp;
        emit StreamUnpaused(streamId, s.pausedDuration);
    }

    /// @inheritdoc IStreamV3
    function triggerReclaim(uint256 streamId) external override nonReentrant {
        Stream storage s = _stream(streamId);
        _requireParticipant(s);
        if (s.status != StreamStatus.Active && s.status != StreamStatus.Paused) revert WrongStatus();
        (, uint256 earned) = _snapshot(s);
        uint256 scoreBefore = PulseStreamLogic.readScore(s, streamId);
        s.status = StreamStatus.Reclaimed;
        s.earnedAmount = earned;
        uint256 refund = s.livenessTotal - earned;
        _releaseLiveness(s, earned, refund);
        _returnBond(streamId, s, s.agentBond);
        _closeTranches(streamId, s);
        _recordSettlement(streamId, earned, refund, 0, s.agentBond, 0, scoreBefore);
        emit StreamReclaimed(streamId, msg.sender, earned, refund);
    }

    /// @inheritdoc IStreamV3
    function cancelTimedOutStream(uint256 streamId) external override nonReentrant {
        Stream storage s = _stream(streamId);
        if (s.status != StreamStatus.Active) revert WrongStatus();
        if (!_timedOut(s)) revert StreamNotTimedOut();
        (, uint256 earned) = _snapshot(s);
        uint256 unearned = s.livenessTotal - earned;
        uint256 scoreBefore = PulseStreamLogic.readScore(s, streamId);
        uint256 penalty = Math.mulDiv(unearned, s.penaltyBps, BPS);
        // Optional fixed fee is explicitly funded by the remaining liveness refund,
        // never by earned funds, milestone tranches, or another stream's escrow.
        uint256 bondSlashed = Math.min(s.agentBond, penalty);
        uint256 refund = unearned - (penalty - bondSlashed);
        uint256 fixedFee = Math.min(s.keeperFixedFee, refund);
        refund -= fixedFee;
        uint256 bounty = Math.mulDiv(penalty, s.keeperBountyBps, BPS);
        s.status = StreamStatus.Reclaimed;
        s.earnedAmount = earned;
        _releaseLiveness(s, earned, refund);
        // The slashed bond is reclassified to bounty/treasury payouts, not returned.
        _returnBond(streamId, s, s.agentBond - bondSlashed);
        _credit(msg.sender, bounty + fixedFee);
        uint256 treasuryPart = penalty - bounty;
        _credit(s.treasury == address(0) ? s.funder : s.treasury, treasuryPart);
        if (s.treasury == address(0)) refund += treasuryPart;
        _closeTranches(streamId, s);
        PulseStreamLogic.updateScore(s, streamId, PulseStreamLogic.ScoreAction.Timeout, 0, false);
        _recordSettlement(streamId, earned, refund, penalty, s.agentBond - bondSlashed, bondSlashed, scoreBefore);
        emit StreamTimedOut(streamId, msg.sender, earned, penalty, bondSlashed, bounty + fixedFee, refund);
    }

    /// @inheritdoc IStreamV3
    /// @dev Either participant may settle early, exactly as V2.3; no mutual-signature gate.
    ///      Completed is written before crediting payouts. Task tranches remain escrowed.
    function settleStream(uint256 streamId) external override nonReentrant {
        Stream storage s = _stream(streamId);
        if (s.status != StreamStatus.Active) { _requireParticipant(s); revert WrongStatus(); }
        (uint256 activeElapsed, uint256 earned) = _snapshot(s);
        bool fullDuration = activeElapsed == s.durationSecs;
        // R6: once the full duration has elapsed the split is fixed, so anyone may settle; before that only
        // a participant may (early settle is a decision of the funder or the agent).
        if (!fullDuration) _requireParticipant(s);
        uint256 scoreBefore = PulseStreamLogic.readScore(s, streamId);
        uint256 refund = s.livenessTotal - earned;
        s.status = StreamStatus.Completed;
        s.earnedAmount = earned;
        _releaseLiveness(s, earned, refund);
        _returnBond(streamId, s, s.agentBond);
        if (fullDuration && s.durationSecs >= 3600 && s.totalAmount >= 1_000_000
            && _countable(streamId, s)) {
            PulseStreamLogic.updateScore(s, streamId, PulseStreamLogic.ScoreAction.Success, 0, false);
        }
        _recordSettlement(streamId, earned, refund, 0, s.agentBond, 0, scoreBefore);
        emit StreamCompleted(streamId, earned, refund, fullDuration);
    }

    /// @inheritdoc IStreamV3
    /// @dev Proposed streams cannot finalize. Activation or proposal cancellation snapshots
    ///      payout and initializes scoring. Duplicate resolved-tranche callbacks are no-ops.
    function onMilestoneFinal(uint256 taskId, uint256 idx, bool passed) external override {
        _milestoneCallback(taskId, idx, passed, passed ? PulseReceipts.TrancheOutcome.Passed : PulseReceipts.TrancheOutcome.Failed);
    }

    /// @notice Bound task supplies the resolution reason without changing the legacy callback ABI.
    function onMilestoneFinalWithOutcome(uint256 taskId, uint256 idx, bool passed, PulseReceipts.TrancheOutcome outcome) external override {
        _milestoneCallback(taskId, idx, passed, outcome);
    }

    function _milestoneCallback(uint256 taskId, uint256 idx, bool passed, PulseReceipts.TrancheOutcome outcome) internal {
        uint256 streamId = streamForTask[msg.sender][taskId];
        if (streamId == 0) revert InvalidTask();
        if (_closingStream == streamId) {
            _finalMilestone(streamId, idx, passed, outcome);
        } else {
            _guardedFinalMilestone(streamId, idx, passed, outcome);
        }
    }

    function _guardedFinalMilestone(uint256 streamId, uint256 idx, bool passed, PulseReceipts.TrancheOutcome outcome) internal nonReentrant {
        _finalMilestone(streamId, idx, passed, outcome);
    }

    function _finalMilestone(uint256 streamId, uint256 idx, bool passed, PulseReceipts.TrancheOutcome outcome) internal {
        Stream storage s = _streams[streamId];
        (bool changed, uint256 amount, uint16 bps) =
            PulseStreamLogic.resolveTranche(_tranches[streamId], s, idx, passed);
        if (!changed) return;
        unresolvedTrancheAmount[streamId] -= amount;
        totalUnresolvedTranches -= amount;
        _credit(passed ? s.payout : s.funder, amount);
        if (passed) trancheEarned[streamId] += amount;
        else trancheRefunded[streamId] += amount;
        // Self-funding excludes positive rewards only; failures are always recorded.
        PulseStreamLogic.recordMilestoneReceipt(_trancheReceipts[streamId], s, streamId, idx,
            outcome, amount, bps, passed, !_countable(streamId, s));
        emit TrancheFinal(streamId, idx, passed, amount);
    }

    /// @inheritdoc IStreamV3
    function claimPayout() external override nonReentrant {
        uint256 amount = pendingPayouts[msg.sender];
        if (amount == 0) revert NoPayout();
        pendingPayouts[msg.sender] = 0;
        totalPendingPayouts -= amount;
        usdc.safeTransfer(msg.sender, amount);
        emit PayoutClaimed(msg.sender, amount);
    }

    /// @inheritdoc IStreamV3
    function getStream(uint256 streamId) external view override returns (Stream memory) {
        return _stream(streamId);
    }

    /// @inheritdoc IStreamV3
    function getTranches(uint256 streamId) external view override returns (Tranche[] memory) {
        _stream(streamId);
        return _tranches[streamId];
    }

    /// @inheritdoc IStreamV3
    function isTimedOut(uint256 streamId) external view override returns (bool) {
        Stream storage s = _streams[streamId];
        return s.funder != address(0) && s.status == StreamStatus.Active && _timedOut(s);
    }

    /// @notice Return the current mode configuration used only by future proposals.
    function getModeConfig(uint8 mode) external view returns (uint256 heartbeatInterval, uint256 gracePeriod) {
        ModeConfig memory cfg = _modes[mode];
        return (cfg.heartbeatInterval, cfg.gracePeriod);
    }

    /// @notice Number of streams ever created for an agent (constant-time; used by the status views).
    function agentStreamCount(uint256 agentId) external view returns (uint256) {
        return agentStreams[agentId].length;
    }

    /// @notice Return the total USDC owed across claimable payouts and all escrow buckets.
    function accountedBalance() external view returns (uint256) {
        return totalPendingPayouts + totalLivenessEscrow + totalBondEscrow + totalUnresolvedTranches;
    }

    function _propose(address funder, StreamParams calldata p) internal returns (uint256 streamId) {
        if (intakePaused) revert IntakePaused();
        if (funder == address(0)) revert ZeroAddress();
        streamId = nextStreamId++;
        Stream storage s = _streams[streamId];
        ModeConfig memory cfg = _modes[p.mode];
        PulseStreamLogic.initialize(s, registry, policy, modules, funder, p, cfg.heartbeatInterval, cfg.gracePeriod);
        s.treasury = treasury;
        totalLivenessEscrow += s.livenessTotal;
        totalUnresolvedTranches += s.milestoneTotal;
        unresolvedTrancheAmount[streamId] = s.milestoneTotal;
        selfFunded[streamId] = registry.isAuthorizedFor(p.agentId, funder);
        agentStreams[p.agentId].push(streamId);
        funderStreams[funder].push(streamId);
        usdc.safeTransferFrom(funder, address(this), p.totalAmount);
        emit StreamProposed(streamId, funder, p.agentId, p.totalAmount, p.durationSecs, p.mode, p.livenessBps, s.agentBond);
    }

    function _autoActivate(uint256 streamId) internal {
        if (selfFunded[streamId]) {
            Stream storage s = _streams[streamId];
            _activate(streamId, s, s.funder);
        }
    }

    function _activate(uint256 streamId, Stream storage s, address bondPayer) internal {
        s.payout = registry.payoutOf(s.agentId);
        if (s.payout == address(0)) revert ZeroAddress();
        s.status = StreamStatus.Active;
        s.startTime = block.timestamp;
        s.lastHeartbeat = block.timestamp;
        if (registry.isAuthorizedFor(s.agentId, s.funder)) selfFunded[streamId] = true;
        totalBondEscrow += s.agentBond;
        if (s.agentBond != 0) usdc.safeTransferFrom(bondPayer, address(this), s.agentBond);
        PulseStreamLogic.updateScore(s, streamId, PulseStreamLogic.ScoreAction.Init, 0, false);
        emit StreamActivated(streamId, bondPayer, s.payout, block.timestamp, s.heartbeatInterval, s.gracePeriod, selfFunded[streamId]);
        // R6: the agent-side activation is the stream's first heartbeat. It is recorded and shown, but earns
        // no score point (only regular heartbeats do) so accept/cancel loops cannot farm score.
        emit HeartbeatSent(streamId, block.timestamp, 0, INITIAL_HEARTBEAT);
    }

    /// @dev Preserve V2.3 fixed-point accrual, including sub-unit dust refunded at settlement.
    function _snapshot(Stream storage s) internal view returns (uint256 activeElapsed, uint256 earned) {
        return PulseStreamLogic.snapshot(s);
    }

    function _releaseLiveness(Stream storage s, uint256 earned, uint256 refund) internal {
        totalLivenessEscrow -= s.livenessTotal;
        _credit(s.payout, earned);
        _credit(s.funder, refund);
    }

    /// @dev Consume the whole held bond once; returnAmount excludes any timeout slash.
    function _returnBond(uint256 streamId, Stream storage s, uint256 returnAmount) internal {
        totalBondEscrow -= s.agentBond;
        _credit(s.payout, returnAmount);
        emit BondReturned(streamId, s.payout, returnAmount);
        // agentBond remains the agreed historical amount in getStream, not held escrow.
    }

    function _closeTranches(uint256 streamId, Stream storage s) internal {
        if (s.taskId == 0) return;
        // Closing can synchronously finalize overdue Pending milestones. Only this bound
        // task and stream may use the narrow callback exception to the outer guard.
        if (s.payout == address(0)) {
            s.payout = registry.payoutOf(s.agentId);
            if (s.payout == address(0)) revert ZeroAddress();
            PulseStreamLogic.updateScore(s, streamId, PulseStreamLogic.ScoreAction.Init, 0, false);
        }
        _closingStream = streamId;
        uint256 cancelled = ITaskV3(s.taskModule).closeTask(s.taskId);
        _closingStream = 0;
        uint256 refund = PulseStreamLogic.cancelTranches(_tranches[streamId], streamId, cancelled);
        unresolvedTrancheAmount[streamId] -= refund;
        totalUnresolvedTranches -= refund;
        trancheRefunded[streamId] += refund;
        _credit(s.funder, refund);
        PulseStreamLogic.recordCancelledTranches(_trancheReceipts[streamId], _tranches[streamId], s, streamId, cancelled);
    }

    function _credit(address recipient, uint256 amount) internal {
        if (amount == 0) return;
        pendingPayouts[recipient] += amount;
        totalPendingPayouts += amount;
        emit PayoutCredited(recipient, amount);
    }

    function _stream(uint256 streamId) internal view returns (Stream storage s) {
        s = _streams[streamId];
        if (s.funder == address(0)) revert UnknownStream(streamId);
    }

    function _requireAgent(Stream storage s) internal view {
        if (!registry.isAuthorizedFor(s.agentId, msg.sender)) revert NotAuthorized();
    }

    function _requireParticipant(Stream storage s) internal view {
        if (msg.sender != s.funder) _requireAgent(s);
    }

    /// @dev R6: the heartbeat clock stops once the stream's active time has fully elapsed, so a completed
    ///      (even very short) stream can never be reclaimed with a score loss for missing later heartbeats.
    ///      Callers only use this for Active streams, whose paused time is already folded into pausedDuration.
    function _timedOut(Stream storage s) internal view returns (bool) {
        if (_elapsed(s)) return false;
        return block.timestamp > s.lastHeartbeat + s.heartbeatInterval + s.gracePeriod;
    }

    /// @dev R6: true once an Active stream's unpaused time has reached its duration (the stream is finished).
    function _elapsed(Stream storage s) internal view returns (bool) {
        return block.timestamp - s.startTime - s.pausedDuration >= s.durationSecs;
    }

    /// @dev Positive rewards (score points, success bonus, milestone credit) are excluded whenever the funder is
    ///      the agent's own owner/operator, checked live so adding the funder as an operator later does not bypass it.
    function _countable(uint256 streamId, Stream storage s) internal view returns (bool) {
        return !selfFunded[streamId] && !registry.isAuthorizedFor(s.agentId, s.funder) && s.funder != s.payout;
    }

    /// @notice Return the immutable funding receipt, including the full economic rules hash.
    function fundingReceiptOf(uint256 streamId) public view returns (PulseReceipts.FundingReceipt memory) {
        _stream(streamId);
        return _fundingReceipts[streamId];
    }

    /// @notice Alias for receipt readers using the addendum's original name.
    function receiptOf(uint256 streamId) external view returns (PulseReceipts.FundingReceipt memory) {
        return fundingReceiptOf(streamId);
    }

    /// @notice Core settlement receipt; zero timestamp means not yet settled.
    function settlementReceiptOf(uint256 streamId) external view returns (PulseReceipts.SettlementReceipt memory) {
        _stream(streamId);
        return _settlementReceipts[streamId];
    }

    /// @notice Append-only receipt for one tranche; a zero hash means unresolved.
    function trancheReceiptOf(uint256 streamId, uint256 idx) external view returns (PulseReceipts.TrancheReceipt memory) {
        _stream(streamId);
        if (idx >= _tranches[streamId].length) revert InvalidTranche();
        return _trancheReceipts[streamId].receipts[idx];
    }

    function trancheReceiptHash(uint256 streamId, uint256 idx) external view returns (bytes32) {
        return _trancheReceipts[streamId].hashes[idx];
    }

    /// @notice EIP-712 funding digest under this core's chain/address domain.
    function receiptDigest(PulseReceipts.FundingReceipt calldata r) external view returns (bytes32) {
        return streamViews.receiptDigest(r);
    }

    /// @notice EIP-712 settlement digest under the same receipt domain.
    function receiptDigest(PulseReceipts.SettlementReceipt calldata r) external view returns (bytes32) {
        return streamViews.receiptDigest(r);
    }

    /// @notice IERC5267-compatible receipt domain; implementation lives in the companion.
    function eip712Domain() external view returns (
        bytes1 fields, string memory name, string memory version, uint256 chainId,
        address verifyingContract, bytes32 salt, uint256[] memory extensions
    ) {
        return streamViews.eip712Domain();
    }

    /// @notice Return status for an explicitly module-qualified task binding.
    function taskStreamStatus(address module, uint256 taskId) external view override returns (StreamStatus) {
        return _stream(streamForTask[module][taskId]).status;
    }

    /// @notice V2-style parties view; agent is the profile owner, not the payout or hot key.
    function getStreamParties(uint256 streamId) external view returns (address funder, address agent) {
        return streamViews.getStreamParties(streamId);
    }

    /// @notice Current SCORE slot; existing streams use getStream(id).scoreModule instead.
    function scoreContract() external view returns (address) { return streamViews.scoreContract(); }

    /// @notice Current TASK slot; existing streams use getStream(id).taskModule instead.
    function taskContract() external view returns (address) { return streamViews.taskContract(); }

    /// @notice V2 treasury timelock getter alias.
    function pendingTreasuryEffectiveAt() external view returns (uint256) { return pendingTreasury.effectiveAt; }

    /// @notice V2 dispute timelock getter alias.
    function disputeContractEffectiveAt() external view returns (uint256) { return pendingDisputeContract.effectiveAt; }

    /// @notice V2 token getter alias.
    function USDC() external view returns (address) { return address(usdc); }

    /// @notice V2 stream getter alias; V3 returns the extended struct.
    function streams(uint256 streamId) external view returns (Stream memory) { return _stream(streamId); }

    /// @notice Current dispute slot, used only by the event-only legacy callback.
    function disputeContract() public view returns (address module) {
        (module,) = modules.currentModule(modules.DISPUTE());
    }

    /// @notice Mirror a pending DISPUTE slot proposal. Registry administration remains authoritative.
    /// @dev First propose the same candidate directly on the module registry using its owner.
    function proposeDisputeContract(address candidate) external onlyOwner {
        (address pending, uint256 at) = modules.pendingModules(modules.DISPUTE());
        if (candidate == address(0) || pending != candidate) revert NoProposal();
        uint256 effectiveAt = Math.max(at, block.timestamp + adminDelay);
        pendingDisputeContract = AddressProposal(candidate, effectiveAt, true);
        emit DisputeContractProposed(candidate, effectiveAt);
    }

    /// @notice Confirm the mirrored proposal after both registry commit and the core delay.
    function commitDisputeContract() external onlyOwner {
        AddressProposal memory p = pendingDisputeContract;
        _requireMature(p.exists, p.effectiveAt);
        if (disputeContract() != p.value) revert NoProposal();
        delete pendingDisputeContract;
        emit DisputeContractSet(p.value);
    }

    /// @notice V2.3 callback parity: authorization plus event only; no escrow or score mutation.
    function resolveDisputeCallback(uint256 disputeId, bool agentWon) external nonReentrant {
        if (msg.sender != disputeContract() || msg.sender == address(0)) revert NotAuthorized();
        emit DisputeCallbackExecuted(disputeId, agentWon);
    }

    /// @notice Stream-aware callback preserving historical DISPUTE slot authority.
    function resolveDisputeCallback(uint256 streamId, uint256 disputeId, bool agentWon) external nonReentrant {
        if (msg.sender != _stream(streamId).disputeModule) revert NotAuthorized();
        emit DisputeCallbackExecuted(disputeId, agentWon);
    }

    function _recordFunding(uint256 streamId) internal {
        fundingReceiptHash[streamId] = PulseStreamLogic.recordFunding(
            _streams[streamId], _fundingReceipts[streamId], streamId, registry, address(usdc)
        );
        PulseStreamLogic.notifyReceipt(_streams[streamId], streamId, fundingReceiptHash[streamId], true);
    }

    function _recordSettlement(uint256 streamId, uint256 earned, uint256 refund, uint256 penalty,
        uint256 bondReturned, uint256 bondSlashed, uint256 scoreBefore) internal
    {
        PulseStreamLogic.SettlementAmounts memory amounts = PulseStreamLogic.SettlementAmounts(
            earned + trancheEarned[streamId], refund + trancheRefunded[streamId], penalty,
            bondReturned, bondSlashed, scoreBefore, unresolvedTrancheAmount[streamId]
        );
        settlementReceiptHash[streamId] = PulseStreamLogic.recordSettlement(
            _streams[streamId], _settlementReceipts[streamId], streamId, amounts
        );
        PulseStreamLogic.notifyReceipt(_streams[streamId], streamId, settlementReceiptHash[streamId], false);
    }

    function _requireMature(bool exists, uint256 effectiveAt) internal view {
        if (!exists) revert NoProposal();
        if (block.timestamp < effectiveAt) revert TimelockNotExpired();
    }
}
