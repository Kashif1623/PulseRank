// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {PulseReceipts} from "./PulseReceipts.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import {IRegistryV3, IVerifierRegistry, ITaskV3, IStreamV3, MilestoneInput, MilestoneStatus, StreamStatus} from "./IPulseV3.sol";

/// @title PulseTaskV3
/// @notice Output-bound verifier verdicts, challenges, and exactly-once stream callbacks.
/// @dev No tokens are held here. Slashes credit the funder's pull payout in the verifier
///      registry. Task.active means not closed by the stream, not that milestones remain.
contract PulseTaskV3 is ITaskV3, Ownable2Step, EIP712, ReentrancyGuard {
    uint256 public constant MAX_MILESTONES = 20;
    bytes32 public constant VERDICT_TYPEHASH = keccak256(
        "Verdict(uint256 taskId,uint256 idx,bytes32 outputHash,bool passed,bytes32 evidenceHash,uint64 deadline,bytes32 nonce)"
    );

    IRegistryV3 public immutable registry;
    IVerifierRegistry public immutable verifiers;
    uint256 public immutable challengeWindow;
    uint256 public immutable equivocationEvidenceWindow;
    mapping(uint256 => mapping(uint256 => uint256)) public evidenceEnds;
    uint256 public immutable appealResolutionWindow;
    mapping(uint256 => bool) public override verifierAccepted;
    mapping(uint256 => mapping(uint256 => uint64)) public override appealedAt;
    mapping(uint256 => mapping(uint256 => bool)) private _obligationReleased;
    uint256 public immutable adminDelay;
    uint256 public immutable silenceSlash;
    uint256 public immutable equivocationSlash;
    address public bootstrapper;
    address public stream;
    address public arbiter;
    uint256 public nextTaskId = 1;

    struct ArbiterProposal {
        address arbiter;
        uint256 effectiveAt;
    }
    ArbiterProposal public pendingArbiter;

    mapping(uint256 => Task) private _tasks;
    mapping(uint256 => Milestone[]) private _milestones;
    mapping(uint256 => mapping(uint256 => Verdict)) private _verdicts;
    /// @notice Whether objective equivocation has already been punished for this milestone.
    mapping(uint256 => mapping(uint256 => bool)) public equivocationSlashed;

    error ZeroAddress();
    error InvalidDelay();
    error NotAuthorized();
    error StreamAlreadySet();
    error NoProposal();
    error TimelockNotExpired();
    error UnknownTask(uint256 taskId);
    error TaskClosed();
    error MilestoneIndexOutOfRange();
    error InvalidMilestoneCount();
    error InvalidBpsSum();
    error InvalidDeadline();
    error VerifierNotActive();
    error WrongStatus();
    error DeadlinePassed();
    error DeadlineNotPassed();
    error SignatureExpired();
    error InvalidSignature();
    error OutputHashMismatch();
    error ChallengeWindowClosed();
    error ChallengeWindowOpen();
    error NoRecordedVerdict();
    error NotConflicting();
    error AlreadySlashed();
    error RenounceDisabled();

    event TaskConfigured(address indexed registry, address indexed verifiers, uint256 challengeWindow, uint256 adminDelay, uint256 silenceSlash, uint256 equivocationSlash, address bootstrapper);
    event StreamBootstrapped(address indexed bootstrapper, address indexed stream);
    event ArbiterProposed(address indexed arbiter, uint256 effectiveAt);
    event ArbiterCommitted(address indexed arbiter);
    event VerificationAccepted(uint256 indexed taskId, address indexed verifier);
    event EvidenceWindowConfigured(uint256 evidenceWindow);
    event EvidenceWindowStarted(uint256 indexed taskId, uint256 indexed idx, uint256 evidenceEnds);
    event TaskCreated(uint256 indexed taskId, address indexed funder, uint256 indexed agentId, address verifier, bool requireRegisteredVerifier, uint256 milestoneCount);
    event MilestoneCreated(uint256 indexed taskId, uint256 indexed idx, bytes32 specHash, string specURI, uint16 bps, uint64 submitBy, uint64 verdictBy);
    event DeliverableSubmitted(uint256 indexed taskId, uint256 indexed idx, bytes32 outputHash, string outputURI);
    event VerdictRecorded(uint256 indexed taskId, uint256 indexed idx, bytes32 outputHash, bool passed, bytes32 evidenceHash, uint64 deadline, bytes32 nonce, uint64 challengeEnds);
    event MilestoneAppealed(uint256 indexed taskId, uint256 indexed idx, address indexed caller);
    event AppealResolved(uint256 indexed taskId, uint256 indexed idx, bool passed);
    event MilestoneFinal(uint256 indexed taskId, uint256 indexed idx, bool passed, MilestoneStatus status);
    event VerifierSilence(uint256 indexed taskId, uint256 indexed idx, address indexed verifier, uint256 requestedSlash);
    event EquivocationProven(uint256 indexed taskId, uint256 indexed idx, address indexed verifier, bool passed, bytes32 evidenceHash, uint64 deadline, bytes32 nonce, uint256 requestedSlash);
    event MilestoneCancelled(uint256 indexed taskId, uint256 indexed idx);
    event TaskClosedByStream(uint256 indexed taskId);

    modifier onlyStream() {
        if (msg.sender != stream) revert NotAuthorized();
        _;
    }

    /// @notice Configure immutable dependencies, time windows, slash requests and bootstrap authority.
    /// @dev A zero bootstrapper disables wiring. Registry slashes are capped by remaining bond.
    ///      The arbiter starts unset and must be installed through propose/commit.
    constructor(
        address initialOwner,
        IRegistryV3 registry_,
        IVerifierRegistry verifiers_,
        uint256 challengeWindow_,
        uint256 adminDelay_,
        uint256 silenceSlash_,
        uint256 equivocationSlash_,
        address bootstrapper_,
        uint256 appealResolutionWindow_,
        uint256 equivocationEvidenceWindow_
    ) Ownable(initialOwner) EIP712("PulseRank Task", "1") {
        if (address(registry_) == address(0) || address(verifiers_) == address(0)) revert ZeroAddress();
        if (adminDelay_ > 30 days || challengeWindow_ > 30 days) revert InvalidDelay();
        registry = registry_;
        verifiers = verifiers_;
        if (appealResolutionWindow_ < 7 days || appealResolutionWindow_ > 60 days) revert InvalidDelay();
        appealResolutionWindow = appealResolutionWindow_;
        if (equivocationEvidenceWindow_ < 1 days || equivocationEvidenceWindow_ > 60 days
            || equivocationEvidenceWindow_ != verifiers_.equivocationEvidenceWindow()) revert InvalidDelay();
        equivocationEvidenceWindow = equivocationEvidenceWindow_;
        challengeWindow = challengeWindow_;
        adminDelay = adminDelay_;
        silenceSlash = silenceSlash_;
        equivocationSlash = equivocationSlash_;
        bootstrapper = bootstrapper_;
        emit TaskConfigured(address(registry_), address(verifiers_), challengeWindow_, adminDelay_, silenceSlash_, equivocationSlash_, bootstrapper_);
        emit EvidenceWindowConfigured(equivocationEvidenceWindow_);
    }

    /// @notice Ownership renunciation is permanently disabled.
    function renounceOwnership() public view override onlyOwner {
        revert RenounceDisabled();
    }

    /// @inheritdoc ITaskV3
    function bootstrapStream(address stream_) external override {
        if (msg.sender != bootstrapper) revert NotAuthorized();
        if (stream != address(0)) revert StreamAlreadySet();
        if (stream_ == address(0)) revert ZeroAddress();
        bootstrapper = address(0);
        stream = stream_;
        emit StreamBootstrapped(msg.sender, stream_);
    }

    /// @inheritdoc ITaskV3
    function proposeArbiter(address arbiter_) external override onlyOwner {
        if (arbiter_ == address(0)) revert ZeroAddress();
        uint256 effectiveAt = block.timestamp + adminDelay;
        pendingArbiter = ArbiterProposal(arbiter_, effectiveAt);
        emit ArbiterProposed(arbiter_, effectiveAt);
    }

    /// @inheritdoc ITaskV3
    function commitArbiter() external override onlyOwner {
        ArbiterProposal memory p = pendingArbiter;
        if (p.arbiter == address(0)) revert NoProposal();
        if (block.timestamp < p.effectiveAt) revert TimelockNotExpired();
        arbiter = p.arbiter;
        delete pendingArbiter;
        emit ArbiterCommitted(p.arbiter);
    }

    /// @inheritdoc ITaskV3
    function createTask(
        address funder,
        uint256 agentId,
        address verifier,
        bool requireRegisteredVerifier,
        MilestoneInput[] calldata ms
    ) external override onlyStream nonReentrant returns (uint256 taskId) {
        if (funder == address(0) || verifier == address(0)) revert ZeroAddress();
        // Validate identity existence without revoking authority on existing inactive profiles.
        registry.ownerOf(agentId);
        if (verifier != funder && requireRegisteredVerifier && !verifiers.isActive(verifier)) revert VerifierNotActive();
        uint256 count = ms.length;
        if (count == 0 || count > MAX_MILESTONES) revert InvalidMilestoneCount();
        uint256 bpsSum;
        for (uint256 i; i < count; ++i) {
            if (ms[i].submitBy <= block.timestamp || ms[i].verdictBy <= ms[i].submitBy) revert InvalidDeadline();
            bpsSum += ms[i].bps;
        }
        if (bpsSum != 10_000) revert InvalidBpsSum();

        taskId = nextTaskId++;
        _tasks[taskId] = Task(funder, agentId, verifier, requireRegisteredVerifier, true, _timestamp64(block.timestamp), count, arbiter);
        emit TaskCreated(taskId, funder, agentId, verifier, requireRegisteredVerifier, count);
        for (uint256 i; i < count; ++i) {
            MilestoneInput calldata input = ms[i];
            _milestones[taskId].push(Milestone({
                specHash: input.specHash,
                specURI: input.specURI,
                bps: input.bps,
                submitBy: input.submitBy,
                verdictBy: input.verdictBy,
                outputHash: bytes32(0),
                outputURI: "",
                status: MilestoneStatus.Pending,
                challengeEnds: 0,
                finalized: false
            }));
            emit MilestoneCreated(taskId, i, input.specHash, input.specURI, input.bps, input.submitBy, input.verdictBy);
        }
    }

    /// @inheritdoc ITaskV3
    function acceptVerification(uint256 taskId) external override nonReentrant {
        Task storage t = _activeTask(taskId);
        if (msg.sender != t.verifier) revert NotAuthorized();
        if (IStreamV3(stream).taskStreamStatus(address(this), taskId) != StreamStatus.Active) revert WrongStatus();
        _acceptVerification(taskId, t);
    }

    /// @inheritdoc ITaskV3
    function submitDeliverable(uint256 taskId, uint256 idx, bytes32 outputHash, string calldata uri)
        external override nonReentrant
    {
        Task storage t = _activeTask(taskId);
        Milestone storage m = _milestone(taskId, idx);
        if (!registry.isAuthorizedFor(t.agentId, msg.sender)) revert NotAuthorized();
        if (m.finalized || m.status != MilestoneStatus.Pending) revert WrongStatus();
        if (block.timestamp >= m.submitBy) revert DeadlinePassed();
        // Work can only be delivered once the agent has accepted the stream: a proposal the funder can still
        // cancel must never hold submitted work whose tranche could not be settled afterwards.
        StreamStatus st = IStreamV3(stream).taskStreamStatus(address(this), taskId);
        if (st == StreamStatus.Proposed || st == StreamStatus.Cancelled) revert WrongStatus();
        m.outputHash = outputHash;
        m.outputURI = uri;
        m.status = MilestoneStatus.Submitted;
        emit DeliverableSubmitted(taskId, idx, outputHash, uri);
    }

    /// @inheritdoc ITaskV3
    function attest(
        uint256 taskId, uint256 idx, bytes32 outputHash, bool passed,
        bytes32 evidenceHash, uint64 deadline, bytes32 nonce, bytes calldata sig
    ) external override nonReentrant {
        Task storage t = _task(taskId);
        Milestone storage m = _milestone(taskId, idx);
        if (m.finalized || m.status != MilestoneStatus.Submitted) revert WrongStatus();
        if (block.timestamp >= m.verdictBy) revert DeadlinePassed();
        if (block.timestamp > deadline) revert SignatureExpired();
        if (outputHash != m.outputHash) revert OutputHashMismatch();
        _checkSignature(t.verifier, taskId, idx, outputHash, passed, evidenceHash, deadline, nonce, sig);
        // A verifier that signs while the stream is Active accepts the task (and locks its bond obligations).
        // After the stream has ended a verdict is still recorded so submitted work can be paid: a verifier that
        // never accepted carries no bond obligation, and its signature still has to match the exact output hash.
        if (!verifierAccepted[taskId] && IStreamV3(stream).taskStreamStatus(address(this), taskId) == StreamStatus.Active) {
            _acceptVerification(taskId, t);
        }
        _verdicts[taskId][idx] = Verdict(true, passed, evidenceHash, deadline, nonce);
        m.challengeEnds = _timestamp64(block.timestamp + challengeWindow);
        m.status = passed ? MilestoneStatus.Passed : MilestoneStatus.Failed;
        emit VerdictRecorded(taskId, idx, outputHash, passed, evidenceHash, deadline, nonce, m.challengeEnds);
        if (challengeWindow == 0) _finalize(taskId, idx, m, passed);
    }

    /// @inheritdoc ITaskV3
    function appeal(uint256 taskId, uint256 idx) external override nonReentrant {
        Task storage t = _task(taskId);
        Milestone storage m = _milestone(taskId, idx);
        if (msg.sender != t.funder && !registry.isAuthorizedFor(t.agentId, msg.sender)) revert NotAuthorized();
        _requireUnfinalizedVerdict(m);
        if (block.timestamp >= m.challengeEnds) revert ChallengeWindowClosed();
        m.status = MilestoneStatus.Appealed;
        appealedAt[taskId][idx] = _timestamp64(block.timestamp);
        emit MilestoneAppealed(taskId, idx, msg.sender);
    }

    /// @inheritdoc ITaskV3
    function resolveAppeal(uint256 taskId, uint256 idx, bool passed) external override nonReentrant {
        if (msg.sender != _task(taskId).arbiter) revert NotAuthorized();
        Milestone storage m = _milestone(taskId, idx);
        if (m.finalized || m.status != MilestoneStatus.Appealed) revert WrongStatus();
        m.status = passed ? MilestoneStatus.Passed : MilestoneStatus.Failed;
        emit AppealResolved(taskId, idx, passed);
        _finalize(taskId, idx, m, passed);
    }

    /// @inheritdoc ITaskV3
    function resolveExpiredAppeal(uint256 taskId, uint256 idx) external override nonReentrant {
        _task(taskId);
        Milestone storage m = _milestone(taskId, idx);
        if (m.finalized || m.status != MilestoneStatus.Appealed) revert WrongStatus();
        if (block.timestamp < uint256(appealedAt[taskId][idx]) + appealResolutionWindow) revert DeadlineNotPassed();
        Verdict storage original = _verdicts[taskId][idx];
        bool passed = original.recorded && original.passed;
        m.status = passed ? MilestoneStatus.Passed : MilestoneStatus.Failed;
        emit AppealResolved(taskId, idx, passed);
        _finalize(taskId, idx, m, passed, PulseReceipts.TrancheOutcome.ExpiredAppeal);
    }

    /// @inheritdoc ITaskV3
    function finalize(uint256 taskId, uint256 idx) external override nonReentrant {
        _task(taskId);
        Milestone storage m = _milestone(taskId, idx);
        _requireUnfinalizedVerdict(m);
        if (block.timestamp < m.challengeEnds) revert ChallengeWindowOpen();
        _finalize(taskId, idx, m, m.status == MilestoneStatus.Passed);
    }

    /// @inheritdoc ITaskV3
    function finalizeMissed(uint256 taskId, uint256 idx) external override nonReentrant {
        Task storage t = _task(taskId);
        Milestone storage m = _milestone(taskId, idx);
        if (m.finalized) revert WrongStatus();
        if (m.status == MilestoneStatus.Pending) {
            if (block.timestamp <= m.submitBy) revert DeadlineNotPassed();
            m.status = MilestoneStatus.Missed;
            _finalize(taskId, idx, m, false);
        } else if (m.status == MilestoneStatus.Submitted) {
            if (block.timestamp <= m.verdictBy) revert DeadlineNotPassed();
            m.status = MilestoneStatus.Appealed;
            appealedAt[taskId][idx] = _timestamp64(block.timestamp);
            emit MilestoneAppealed(taskId, idx, msg.sender);
            uint256 requestedSlash = verifierAccepted[taskId] && t.verifier != t.funder ? silenceSlash : 0;
            emit VerifierSilence(taskId, idx, t.verifier, requestedSlash);
            if (requestedSlash != 0) verifiers.slash(t.verifier, requestedSlash, t.funder);
            _releaseObligation(taskId, idx);
        } else {
            revert WrongStatus();
        }
    }

    /// @inheritdoc ITaskV3
    /// @dev Expiration limits accepting a verdict, not proving historical equivocation.
    ///      Proof remains admissible during the evidence window after release, including after closure,
    ///      but cannot undo finality.
    ///      Each milestone can be slashed for equivocation only once, regardless of nonce.
    function slashEquivocation(
        uint256 taskId, uint256 idx, bytes32 outputHash, bool passed,
        bytes32 evidenceHash, uint64 deadline, bytes32 nonce, bytes calldata sig
    ) external override nonReentrant {
        Task storage t = _task(taskId);
        Milestone storage m = _milestone(taskId, idx);
        Verdict storage original = _verdicts[taskId][idx];
        if (!verifierAccepted[taskId] || t.verifier == t.funder) revert NotAuthorized();
        uint256 ends = evidenceEnds[taskId][idx];
        if (ends != 0 && block.timestamp > ends) revert DeadlinePassed();
        if (!original.recorded) revert NoRecordedVerdict();
        if (outputHash != m.outputHash) revert OutputHashMismatch();
        if (passed == original.passed) revert NotConflicting();
        if (equivocationSlashed[taskId][idx]) revert AlreadySlashed();
        _checkSignature(t.verifier, taskId, idx, outputHash, passed, evidenceHash, deadline, nonce, sig);
        equivocationSlashed[taskId][idx] = true;
        if (!m.finalized && m.status != MilestoneStatus.Appealed) {
            m.status = MilestoneStatus.Appealed;
            appealedAt[taskId][idx] = _timestamp64(block.timestamp);
            emit MilestoneAppealed(taskId, idx, msg.sender);
        }
        _releaseObligation(taskId, idx);
        emit EquivocationProven(taskId, idx, t.verifier, passed, evidenceHash, deadline, nonce, equivocationSlash);
        verifiers.slash(t.verifier, equivocationSlash, t.funder);
    }

    /// @inheritdoc ITaskV3
    function closeTask(uint256 taskId) external override onlyStream nonReentrant returns (uint256 cancelled) {
        Task storage t = _activeTask(taskId);
        t.active = false;
        bool neverStarted = IStreamV3(stream).taskStreamStatus(address(this), taskId) == StreamStatus.Cancelled;
        for (uint256 i; i < t.milestoneCount; ++i) {
            Milestone storage m = _milestones[taskId][i];
            if (!m.finalized && m.status == MilestoneStatus.Pending) {
                // A cancelled proposal never started, so nothing can be missed: cancel and refund every tranche.
                if (!neverStarted && block.timestamp > m.submitBy) {
                    m.status = MilestoneStatus.Missed;
                    _finalize(taskId, i, m, false);
                } else {
                    m.status = MilestoneStatus.Cancelled;
                    m.finalized = true;
                    cancelled |= uint256(1) << i;
                    _releaseObligation(taskId, i);
                    emit MilestoneCancelled(taskId, i);
                }
            }
        }
        emit TaskClosedByStream(taskId);
    }

    /// @inheritdoc ITaskV3
    function getTask(uint256 taskId) external view override returns (Task memory) {
        return _task(taskId);
    }

    /// @inheritdoc ITaskV3
    function getMilestone(uint256 taskId, uint256 idx) external view override returns (Milestone memory) {
        _task(taskId);
        return _milestone(taskId, idx);
    }

    /// @inheritdoc ITaskV3
    function getMilestones(uint256 taskId) external view override returns (Milestone[] memory) {
        _task(taskId);
        return _milestones[taskId];
    }

    /// @inheritdoc ITaskV3
    function approvedBps(uint256 taskId) external view override returns (uint256 bps) {
        Task storage t = _task(taskId);
        for (uint256 i; i < t.milestoneCount; ++i) {
            Milestone storage m = _milestones[taskId][i];
            if (m.finalized && m.status == MilestoneStatus.Passed) bps += m.bps;
        }
    }

    /// @inheritdoc ITaskV3
    function verdictOf(uint256 taskId, uint256 idx) external view override returns (Verdict memory) {
        _task(taskId);
        _milestone(taskId, idx);
        return _verdicts[taskId][idx];
    }

    function _task(uint256 taskId) internal view returns (Task storage t) {
        t = _tasks[taskId];
        if (t.funder == address(0)) revert UnknownTask(taskId);
    }

    function _activeTask(uint256 taskId) internal view returns (Task storage t) {
        t = _task(taskId);
        if (!t.active) revert TaskClosed();
    }

    function _milestone(uint256 taskId, uint256 idx) internal view returns (Milestone storage m) {
        if (idx >= _milestones[taskId].length) revert MilestoneIndexOutOfRange();
        return _milestones[taskId][idx];
    }

    function _requireUnfinalizedVerdict(Milestone storage m) internal view {
        if (m.finalized || (m.status != MilestoneStatus.Passed && m.status != MilestoneStatus.Failed)) revert WrongStatus();
    }

    function _acceptVerification(uint256 taskId, Task storage t) internal {
        if (verifierAccepted[taskId]) return;
        if (IStreamV3(stream).taskStreamStatus(address(this), taskId) != StreamStatus.Active) revert WrongStatus();
        if (t.verifier != t.funder && t.requireRegisteredVerifier && !verifiers.isActive(t.verifier)) {
            revert VerifierNotActive();
        }
        verifierAccepted[taskId] = true;
        if (t.verifier != t.funder) {
            verifiers.lockObligation(t.verifier, t.milestoneCount);
            for (uint256 i; i < t.milestoneCount; ++i) {
                if (_milestones[taskId][i].finalized || _obligationReleased[taskId][i]) {
                    _obligationReleased[taskId][i] = true;
                    verifiers.unlockObligation(t.verifier, 1);
                }
            }
        }
        emit VerificationAccepted(taskId, t.verifier);
    }

    function _releaseObligation(uint256 taskId, uint256 idx) internal {
        if (_obligationReleased[taskId][idx]) return;
        _obligationReleased[taskId][idx] = true;
        evidenceEnds[taskId][idx] = block.timestamp + equivocationEvidenceWindow;
        emit EvidenceWindowStarted(taskId, idx, evidenceEnds[taskId][idx]);
        Task storage t = _tasks[taskId];
        if (verifierAccepted[taskId] && t.verifier != t.funder) {
            verifiers.unlockObligation(t.verifier, 1);
        }
    }

    function _finalize(uint256 taskId, uint256 idx, Milestone storage m, bool passed) internal {
        PulseReceipts.TrancheOutcome outcome = m.status == MilestoneStatus.Missed
            ? PulseReceipts.TrancheOutcome.Missed
            : (passed ? PulseReceipts.TrancheOutcome.Passed : PulseReceipts.TrancheOutcome.Failed);
        _finalize(taskId, idx, m, passed, outcome);
    }

    function _finalize(uint256 taskId, uint256 idx, Milestone storage m, bool passed,
        PulseReceipts.TrancheOutcome outcome) internal
    {
        if (m.finalized) revert WrongStatus();
        m.finalized = true;
        if (m.status != MilestoneStatus.Missed) {
            m.status = passed ? MilestoneStatus.Passed : MilestoneStatus.Failed;
        }
        // Finality and status are observable before either registry or stream interaction.
        _releaseObligation(taskId, idx);
        emit MilestoneFinal(taskId, idx, passed, m.status);
        IStreamV3(stream).onMilestoneFinalWithOutcome(taskId, idx, passed, outcome);
    }

    function _checkSignature(
        address verifier, uint256 taskId, uint256 idx, bytes32 outputHash, bool passed,
        bytes32 evidenceHash, uint64 deadline, bytes32 nonce, bytes calldata sig
    ) internal view {
        bytes32 structHash = keccak256(abi.encode(
            VERDICT_TYPEHASH, taskId, idx, outputHash, passed, evidenceHash, deadline, nonce
        ));
        if (!SignatureChecker.isValidSignatureNow(verifier, _hashTypedDataV4(structHash), sig)) revert InvalidSignature();
    }

    function _timestamp64(uint256 value) internal pure returns (uint64) {
        if (value > type(uint64).max) revert InvalidDeadline();
        return uint64(value);
    }
}
