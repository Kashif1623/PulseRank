// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IRegistryV3, IScoreV3, IScoreV2Legacy} from "./IPulseV3.sol";

/// @title PulseScoreV3
/// @notice Agent-id reputation with read-only legacy migration and bounded heartbeat rewards.
/// @dev Writers are trusted to report legitimate, nonduplicated outcomes and self-stream
///      eligibility. Writers must initialize an agent before recording any outcome.
contract PulseScoreV3 is IScoreV3, Ownable2Step, ReentrancyGuard {
    uint256 public constant INITIAL_SCORE = 400;
    uint256 public constant MAX_SCORE = 1000;
    uint256 public constant MAX_BOOTSTRAP_WRITERS = 32;
    uint256 public constant DAILY_STREAM_CAP = 50;
    uint256 public constant LIFETIME_FUNDER_CAP = 300;

    IRegistryV3 public immutable registry;
    IScoreV2Legacy public immutable scoreV2;
    uint256 public immutable adminDelay;
    address public bootstrapper;
    mapping(address => bool) public writers;
    struct WriterProposal {
        bool exists;
        uint256 effectiveAt;
    }
    mapping(address => WriterProposal) public pendingWriters;
    mapping(uint256 => bool) public initialized;
    mapping(uint256 => uint256) private _scores;
    mapping(uint256 => Stats) private _stats;
    /// @notice Nominal awarded heartbeat points by agent, stream, and UTC day number.
    mapping(uint256 => mapping(uint256 => mapping(uint256 => uint256))) public dailyStreamPoints;
    /// @notice Nominal heartbeat, success and milestone points by agent and funder, including at score saturation.
    mapping(uint256 => mapping(address => uint256)) public funderPoints;

    error ZeroAddress();
    error InvalidDelay();
    error NotAuthorized();
    error InvalidWriterCount();
    error NoProposal();
    error TimelockNotExpired();
    error AgentNotInitialized(uint256 agentId);
    error InvalidBps();
    error RenounceDisabled();

    event ScoreConfigured(address indexed registry, address indexed scoreV2, uint256 adminDelay, address bootstrapper);
    event WritersBootstrapped(address indexed bootstrapper, uint256 count);
    event WriterProposed(address indexed writer, uint256 effectiveAt);
    event WriterCommitted(address indexed writer);
    event WriterRemoved(address indexed writer);
    event AgentInitialized(uint256 indexed agentId, address indexed legacyOwner, uint256 score, bool imported);
    event HeartbeatRecorded(uint256 indexed agentId, uint256 indexed streamId, address indexed funder, uint256 lockedUsdc, bool countable, uint256 points, uint256 score);
    event TimeoutRecorded(uint256 indexed agentId, uint256 streamUsdc, uint256 score);
    event MilestoneRecorded(uint256 indexed agentId, uint256 bps, bool passed, uint256 score);
    event DisputeRecorded(uint256 indexed agentId, bool lost, uint256 score);
    event SuccessRecorded(uint256 indexed agentId, uint256 score);

    modifier onlyWriter() {
        if (!writers[msg.sender]) revert NotAuthorized();
        _;
    }

    /// @notice Set immutable registry, optional legacy source, 0..30 day writer delay,
    ///         and optional one-shot bootstrapper (zero permanently disables bootstrap).
    constructor(address initialOwner, IRegistryV3 registry_, address scoreV2_, uint256 adminDelay_, address bootstrapper_)
        Ownable(initialOwner)
    {
        if (address(registry_) == address(0)) revert ZeroAddress();
        if (adminDelay_ > 30 days) revert InvalidDelay();
        registry = registry_;
        scoreV2 = IScoreV2Legacy(scoreV2_);
        adminDelay = adminDelay_;
        bootstrapper = bootstrapper_;
        emit ScoreConfigured(address(registry_), scoreV2_, adminDelay_, bootstrapper_);
    }

    /// @notice Ownership renunciation is permanently disabled.
    function renounceOwnership() public view override onlyOwner {
        revert RenounceDisabled();
    }

    /// @inheritdoc IScoreV3
    function bootstrapWriters(address[] calldata writers_) external override {
        if (msg.sender != bootstrapper) revert NotAuthorized();
        uint256 length = writers_.length;
        if (length == 0 || length > MAX_BOOTSTRAP_WRITERS) revert InvalidWriterCount();
        bootstrapper = address(0);
        for (uint256 i; i < length; ++i) {
            address writer = writers_[i];
            if (writer == address(0)) revert ZeroAddress();
            writers[writer] = true;
            delete pendingWriters[writer];
            emit WriterCommitted(writer);
        }
        emit WritersBootstrapped(msg.sender, length);
    }

    /// @inheritdoc IScoreV3
    function proposeWriter(address writer) external override onlyOwner {
        if (writer == address(0)) revert ZeroAddress();
        uint256 effectiveAt = block.timestamp + adminDelay;
        pendingWriters[writer] = WriterProposal(true, effectiveAt);
        emit WriterProposed(writer, effectiveAt);
    }

    /// @inheritdoc IScoreV3
    function commitWriter(address writer) external override onlyOwner {
        WriterProposal memory p = pendingWriters[writer];
        if (!p.exists) revert NoProposal();
        if (block.timestamp < p.effectiveAt) revert TimelockNotExpired();
        delete pendingWriters[writer];
        writers[writer] = true;
        emit WriterCommitted(writer);
    }

    /// @inheritdoc IScoreV3
    /// @dev Revocation is immediate for all writes (including new streams). Historical streams
    /// continue settling custody via best-effort score hooks and emit ScoreUpdateFailed on rejection.
    function removeWriter(address writer) external override onlyOwner {
        delete writers[writer];
        delete pendingWriters[writer];
        emit WriterRemoved(writer);
    }

    /// @inheritdoc IScoreV3
    function initAgent(uint256 agentId) external override onlyWriter nonReentrant {
        if (initialized[agentId]) return;
        address account = registry.ownerOf(agentId);
        if (account == address(0)) revert ZeroAddress();
        uint256 baseline = INITIAL_SCORE;
        bool imported;
        if (address(scoreV2) != address(0) && scoreV2.initialized(account)) {
            baseline = scoreV2.scores(account);
            if (baseline > MAX_SCORE) baseline = MAX_SCORE;
            imported = true;
        }
        initialized[agentId] = true;
        _scores[agentId] = baseline;
        emit AgentInitialized(agentId, account, baseline, imported);
    }

    /// @inheritdoc IScoreV3
    function recordHeartbeat(uint256 agentId, uint256 streamId, address funder, uint256 lockedUsdc, bool countable)
        external override onlyWriter
    {
        _requireInitialized(agentId);
        uint256 points;
        if (countable && lockedUsdc >= 1_000_000) {
            uint256 day = block.timestamp / 1 days;
            uint256 daily = dailyStreamPoints[agentId][streamId][day];
            uint256 lifetime = funderPoints[agentId][funder];
            points = lockedUsdc < 100_000_000 ? 1 : (lockedUsdc < 1_000_000_000 ? 2 : 3);
            if (points > DAILY_STREAM_CAP - daily) points = DAILY_STREAM_CAP - daily;
            if (points > LIFETIME_FUNDER_CAP - lifetime) points = LIFETIME_FUNDER_CAP - lifetime;
            // Consume nominal points even at 1000: farming cannot bank future recovery.
            dailyStreamPoints[agentId][streamId][day] = daily + points;
            funderPoints[agentId][funder] = lifetime + points;
            _increase(agentId, points);
        }
        emit HeartbeatRecorded(agentId, streamId, funder, lockedUsdc, countable, points, _scores[agentId]);
    }

    /// @inheritdoc IScoreV3
    function recordTimeout(uint256 agentId, uint256 streamUsdc) external override onlyWriter {
        _requireInitialized(agentId);
        _decrease(agentId, streamUsdc >= 1_000_000 ? 100 : 25);
        ++_stats[agentId].failedStreams;
        emit TimeoutRecorded(agentId, streamUsdc, _scores[agentId]);
    }

    /// @inheritdoc IScoreV3
    function recordMilestone(uint256 agentId, address funder, uint256 bps, bool passed) external override onlyWriter {
        _requireInitialized(agentId);
        if (bps > 10_000) revert InvalidBps();
        if (passed) {
            uint256 points = 15 * bps / 10_000;
            _increaseCapped(agentId, funder, points == 0 ? 1 : points);
            ++_stats[agentId].milestonesPassed;
        } else {
            _decrease(agentId, 5 + 20 * bps / 10_000);
            ++_stats[agentId].milestonesFailed;
        }
        emit MilestoneRecorded(agentId, bps, passed, _scores[agentId]);
    }

    /// @inheritdoc IScoreV3
    function recordDispute(uint256 agentId, bool lost) external override onlyWriter {
        _requireInitialized(agentId);
        if (lost) {
            _decrease(agentId, 20);
            ++_stats[agentId].disputesLost;
        } else {
            _increase(agentId, 10);
            ++_stats[agentId].disputesWon;
        }
        emit DisputeRecorded(agentId, lost, _scores[agentId]);
    }

    /// @inheritdoc IScoreV3
    function recordSuccess(uint256 agentId, address funder) external override onlyWriter {
        _requireInitialized(agentId);
        _increaseCapped(agentId, funder, 25);
        ++_stats[agentId].successfulStreams;
        emit SuccessRecorded(agentId, _scores[agentId]);
    }

    /// @inheritdoc IScoreV3
    function scoreOf(uint256 agentId) external view override returns (uint256) {
        return _scores[agentId];
    }

    /// @inheritdoc IScoreV3
    function tierOf(uint256 agentId) external view override returns (string memory) {
        uint256 value = _scores[agentId];
        if (value < 300) return "Bronze";
        if (value < 600) return "Silver";
        if (value < 800) return "Gold";
        return "Elite";
    }

    /// @inheritdoc IScoreV3
    function statsOf(uint256 agentId) external view override returns (Stats memory) {
        return _stats[agentId];
    }

    function _requireInitialized(uint256 agentId) internal view {
        if (!initialized[agentId]) revert AgentNotInitialized(agentId);
    }

    function _increaseCapped(uint256 agentId, address funder, uint256 points) internal {
        uint256 remaining = LIFETIME_FUNDER_CAP - funderPoints[agentId][funder];
        if (points > remaining) points = remaining;
        funderPoints[agentId][funder] += points;
        _increase(agentId, points);
    }

    function _increase(uint256 agentId, uint256 points) internal {
        uint256 value = _scores[agentId] + points;
        _scores[agentId] = value > MAX_SCORE ? MAX_SCORE : value;
    }

    function _decrease(uint256 agentId, uint256 points) internal {
        uint256 value = _scores[agentId];
        _scores[agentId] = points >= value ? 0 : value - points;
    }
}
