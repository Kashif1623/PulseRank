// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {
    PulseV3Base, PulseStreamV3, PulsePolicy, PulseModuleRegistry, PulseScoreV3, PulseTaskV3, IRegistryV3,
    IVerifierRegistry, IStreamV3, ModuleStub, MilestoneInput, StreamStatus
} from "./PulseV3.Base.t.sol";

/// @dev Policy bounds + timelocks, and the "published rules never change under a running stream" property
///      for both policy changes and module swaps.
contract PulseV3SnapshotTest is PulseV3Base {
    uint256 internal constant BIG = 10_000_000;
    uint64 internal constant LONG = 7 days;

    // ── helpers ──────────────────────────────────────────────────────────────

    function _expectBadPolicy(PulsePolicy.Policy memory p) internal {
        vm.prank(owner);
        vm.expectRevert(PulsePolicy.InvalidPolicy.selector);
        policy.proposePolicy(p);
    }

    function _swapModule(bytes32 slot, address m) internal {
        vm.prank(owner);
        modules.proposeModule(slot, m);
        skip(ADMIN_DELAY);
        vm.prank(owner);
        modules.commitModule(slot);
    }

    function _deployScore2() internal returns (PulseScoreV3 s2) {
        s2 = new PulseScoreV3(owner, IRegistryV3(address(registry)), address(0), ADMIN_DELAY, address(this));
        address[] memory w = new address[](1);
        w[0] = address(stream);
        s2.bootstrapWriters(w);
    }

    // ── policy bounds ────────────────────────────────────────────────────────

    function test_PolicyBounds_EachFieldRejectedJustPastItsLimit() public {
        PulsePolicy.Policy memory p = _newPolicy(1001, 0, 0, 0, 0);
        _expectBadPolicy(p);
        p = _newPolicy(0, 5001, 0, 0, 0);
        _expectBadPolicy(p);
        p = _newPolicy(0, 0, 1_000_001, 0, 0);
        _expectBadPolicy(p);
        p = _newPolicy(0, 0, 0, 0, 2001);
        _expectBadPolicy(p);
        p = _newPolicy(0, 0, 0, policy.MAX_AMOUNT() + 1, 0);
        _expectBadPolicy(p);
        p = _newPolicy(0, 0, 0, 0, 0);
        p.minStreamAmount = 199_999;
        _expectBadPolicy(p);
        p = _newPolicy(0, 0, 0, 0, 0);
        p.minStreamAmount = policy.MAX_AMOUNT() + 1;
        _expectBadPolicy(p);
        p = _newPolicy(0, 0, 0, 0, 0);
        p.minDuration = 0;
        _expectBadPolicy(p);
        p = _newPolicy(0, 0, 0, 0, 0);
        p.minDuration = 100;
        p.maxDuration = 99;
        _expectBadPolicy(p);
        p = _newPolicy(0, 0, 0, 0, 0);
        p.maxDuration = 365 days + 1;
        _expectBadPolicy(p);
    }

    function test_PolicyBounds_ExactLimitsAreAccepted() public {
        PulsePolicy.Policy memory p = PulsePolicy.Policy(1000, 5000, 1_000_000, 5_000_000, 2000, 200_000, 1, 365 days);
        uint256 id = _setPolicy(p);
        assertEq(id, 2);
        PulsePolicy.Policy memory got = policy.getPolicy(2);
        assertEq(got.penaltyBps, 1000);
        assertEq(got.keeperBountyBps, 5000);
        assertEq(got.keeperFixedFee, 1_000_000);
        assertEq(got.bondBps, 2000);
    }

    function test_PolicyTimelock_NonOwnerNoProposalAndEarlyCommitRevert() public {
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        policy.proposePolicy(_newPolicy(500, 4000, 0, 0, 0));
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        policy.commitPolicy();

        vm.prank(owner);
        vm.expectRevert(PulsePolicy.ProposalNotReady.selector);
        policy.commitPolicy(); // nothing proposed

        vm.prank(owner);
        policy.proposePolicy(_newPolicy(500, 4000, 0, 0, 0));
        skip(ADMIN_DELAY - 1);
        vm.prank(owner);
        vm.expectRevert(PulsePolicy.ProposalNotReady.selector);
        policy.commitPolicy();
        skip(1);
        vm.prank(owner);
        policy.commitPolicy();
        assertEq(policy.currentPolicyId(), 2);

        vm.prank(owner);
        vm.expectRevert(PulsePolicy.ProposalNotReady.selector);
        policy.commitPolicy(); // already consumed
    }

    function test_PolicyTimelock_ReproposalRestartsDelay_AndVersionOneIsImmutable() public {
        vm.prank(owner);
        policy.proposePolicy(_newPolicy(500, 4000, 0, 0, 0));
        skip(ADMIN_DELAY - 10);
        vm.prank(owner);
        policy.proposePolicy(_newPolicy(700, 4000, 0, 0, 0));
        skip(11); // would have matured the first proposal
        vm.prank(owner);
        vm.expectRevert(PulsePolicy.ProposalNotReady.selector);
        policy.commitPolicy();
        skip(ADMIN_DELAY);
        vm.prank(owner);
        policy.commitPolicy();
        assertEq(policy.getPolicy(2).penaltyBps, 700);
        assertEq(policy.getPolicy(1).penaltyBps, 0); // append-only history
    }

    // ── policy snapshot ──────────────────────────────────────────────────────

    function test_Snapshot_PolicyChange_NeverAltersARunningOrProposedStream() public {
        uint256 sActive = _active(BIG, LONG);
        uint256 sProposed = _propose(BIG, LONG);
        uint256 pid = _setPolicy(_newPolicy(500, 4000, 50_000, 1_000_000, 1000));
        assertEq(pid, 2);

        // the proposed stream is accepted AFTER the change: it keeps policy 1 (no bond)
        uint256 agentBefore = _bal(agent);
        vm.prank(agent);
        stream.acceptStream(sProposed);
        assertEq(_bal(agent), agentBefore);
        assertEq(_st(sProposed).policyId, 1);
        assertEq(_st(sProposed).agentBond, 0);
        assertEq(_st(sActive).policyId, 1);
        assertEq(_st(sActive).penaltyBps, 0);

        // a brand-new stream picks up policy 2 (bond = max(1 USDC floor, 10% of 10 USDC) = 1 USDC)
        uint256 sNew = _active(BIG, LONG);
        assertEq(_st(sNew).policyId, 2);
        assertEq(_st(sNew).penaltyBps, 500);
        assertEq(_st(sNew).keeperFixedFee, 50_000);
        assertEq(_st(sNew).agentBond, 1_000_000);
        assertEq(_bal(agent), agentBefore - 1_000_000);

        // old stream times out with the OLD rules: no penalty, no bounty, no fee
        _warpTimeout(sActive);
        uint256 funderBefore = _pend(funder);
        vm.prank(keeper);
        stream.cancelTimedOutStream(sActive);
        uint256 e = _earned(BIG, LONG, block.timestamp - _st(sActive).startTime);
        assertEq(_pend(keeper), 0);
        assertEq(_pend(funder) - funderBefore, BIG - e);
        assertEq(_pend(agent), e);
    }

    function test_Snapshot_StreamKeepsPenaltyAfterPolicyIsLoosenedToZero() public {
        _setPolicy(_newPolicy(500, 4000, 0, 0, 0));
        uint256 sid = _active(BIG, LONG);
        _setPolicy(_newPolicy(0, 4000, 0, 0, 0)); // policy 3: no penalty
        assertEq(_st(sid).penaltyBps, 500);
        _warpTimeout(sid);
        vm.prank(keeper);
        stream.cancelTimedOutStream(sid);
        uint256 e = _earned(BIG, LONG, block.timestamp - _st(sid).startTime);
        uint256 penalty = ((BIG - e) * 500) / 10_000;
        assertGt(penalty, 0);
        assertEq(_pend(keeper), (penalty * 4000) / 10_000);
    }

    function test_Snapshot_PolicyMinAmountAndDurationApplyToNewProposalsOnly() public {
        uint256 old = _propose(500_000, DURATION);
        PulsePolicy.Policy memory p = _newPolicy(0, 4000, 0, 0, 0);
        p.minStreamAmount = 1_000_000;
        p.minDuration = 3_600;
        p.maxDuration = 7_200;
        _setPolicy(p);

        vm.startPrank(funder);
        vm.expectRevert(PulseStreamV3.AmountTooLow.selector);
        stream.proposeStream(_p(999_999, DURATION));
        vm.expectRevert(PulseStreamV3.InvalidDuration.selector);
        stream.proposeStream(_p(TOTAL, 3_599));
        vm.expectRevert(PulseStreamV3.InvalidDuration.selector);
        stream.proposeStream(_p(TOTAL, 7_201));
        stream.proposeStream(_p(TOTAL, 3_600));
        stream.proposeStream(_p(TOTAL, 7_200));
        vm.stopPrank();

        // the already-proposed 0.5 USDC stream still activates under its snapshot
        vm.prank(agent);
        stream.acceptStream(old);
        assertEq(uint256(_st(old).status), uint256(StreamStatus.Active));
    }

    // ── module swaps ─────────────────────────────────────────────────────────

    function test_ModuleSwap_ScoreModule_OldStreamsKeepOldScoreContract() public {
        uint256 oldSid = _active(BIG, LONG);
        PulseScoreV3 score2 = _deployScore2();
        _swapModule(SCORE_SLOT, address(score2));
        uint256 newSid = _active(BIG, LONG);

        assertEq(_st(oldSid).scoreModule, address(score));
        assertEq(_st(oldSid).scoreVersion, 1);
        assertEq(_st(newSid).scoreModule, address(score2));
        assertEq(_st(newSid).scoreVersion, 2);
        assertEq(address(stream.scoreContract()), address(score2));
        assertEq(modules.moduleAt(SCORE_SLOT, 1).module, address(score)); // history preserved
        assertEq(modules.moduleAt(SCORE_SLOT, 2).module, address(score2));

        _warpTimeout(newSid);
        stream.cancelTimedOutStream(oldSid);
        assertEq(score.scoreOf(agentId), 300);
        assertEq(score2.scoreOf(agentId), 400); // untouched by the old stream
        stream.cancelTimedOutStream(newSid);
        assertEq(score2.scoreOf(agentId), 300);
        assertEq(score.scoreOf(agentId), 300); // untouched by the new stream
    }

    function test_ModuleSwap_DisputeModule_CallbackAuthorityFollowsTheSnapshot() public {
        uint256 oldSid = _active(BIG, LONG);
        ModuleStub stub2 = new ModuleStub();
        _swapModule(DISPUTE_SLOT, address(stub2));
        uint256 newSid = _active(BIG, LONG);
        assertEq(_st(oldSid).disputeModule, address(disputeStub));
        assertEq(_st(newSid).disputeModule, address(stub2));

        vm.expectRevert(PulseStreamV3.NotAuthorized.selector);
        stub2.fireFor(stream, oldSid, 1, true); // new module cannot act on the old stream
        vm.expectRevert(PulseStreamV3.NotAuthorized.selector);
        disputeStub.fireFor(stream, newSid, 1, true); // and vice versa
        disputeStub.fireFor(stream, oldSid, 2, true);
        stub2.fireFor(stream, newSid, 3, false);
        // V2.3 callback parity: authorization + event only, no score or escrow mutation
        assertEq(score.scoreOf(agentId), 400);
        assertEq(_bal(address(stream)), stream.accountedBalance());
    }

    function test_ModuleSwap_TaskModule_StreamsStayBoundToTheirOwnTask() public {
        // verifier == funder: no obligations. Deadlines are pushed out so the module-swap delay cannot expire them.
        uint64 t = uint64(block.timestamp);
        MilestoneInput[] memory late = new MilestoneInput[](2);
        late[0] = MilestoneInput(keccak256("s0"), "ipfs://s0", 5000, t + 3 days, t + 4 days);
        late[1] = MilestoneInput(keccak256("s1"), "ipfs://s1", 5000, t + 5 days, t + 6 days);
        (uint256 oldSid, uint256 oldTid) = _proposeTask(4000, BIG, 2 days, funder, false, late);
        vm.prank(agent);
        stream.acceptStream(oldSid);
        PulseTaskV3 task2 = new PulseTaskV3(
            owner, IRegistryV3(address(registry)), IVerifierRegistry(address(verifiers)), 0, ADMIN_DELAY,
            SILENCE_SLASH, EQUIV_SLASH, address(this), APPEAL_WINDOW, EVIDENCE
        );
        task2.bootstrapStream(address(stream));
        _swapModule(TASK_SLOT, address(task2));
        (uint256 newSid, uint256 newTid) = _proposeTask(4000, BIG, 2 days, funder, false, _ms2());
        vm.prank(agent);
        stream.acceptStream(newSid);

        assertEq(newTid, 1); // both tasks number from 1 ...
        assertEq(oldTid, 1);
        assertEq(stream.streamForTask(address(task), 1), oldSid); // ... yet bindings never collide
        assertEq(stream.streamForTask(address(task2), 1), newSid);
        assertEq(_st(oldSid).taskModule, address(task));
        assertEq(_st(newSid).taskModule, address(task2));
        assertEq(address(stream.taskContract()), address(task2));

        // new stream: challengeWindow == 0 -> attest finalizes immediately and pays the tranche
        vm.prank(agent);
        task2.submitDeliverable(newTid, 0, OUT, "ipfs://o");
        uint64 dl = uint64(block.timestamp + 1 days);
        bytes memory sig = _verdictSigFor(address(task2), funderPk, newTid, 0, OUT, true, bytes32(0), dl, bytes32(uint256(1)));
        task2.attest(newTid, 0, OUT, true, bytes32(0), dl, bytes32(uint256(1)), sig);
        assertEq(_pend(agent), 3_000_000); // 50% of the 60% milestone share of 10 USDC

        // old stream still resolves through the OLD task (challenge window applies)
        _submit(oldTid, 0);
        bytes memory sig1 = _verdictSig(funderPk, oldTid, 0, OUT, true, bytes32(0), dl, bytes32(uint256(1)));
        task.attest(oldTid, 0, OUT, true, bytes32(0), dl, bytes32(uint256(1)), sig1);
        assertEq(_pend(agent), 3_000_000); // not yet: challenge window open
        skip(CHALLENGE);
        task.finalize(oldTid, 0);
        assertEq(_pend(agent), 6_000_000);

        // a task cannot finalize milestones of the other task's stream
        vm.prank(address(task2));
        vm.expectRevert(PulseStreamV3.InvalidTask.selector);
        stream.onMilestoneFinal(oldTid + 1, 0, true);
        assertEq(uint256(_st(oldSid).status), uint256(StreamStatus.Active));
    }

    function test_ModuleSwap_ExtensionSlotAndBounds() public {
        bytes32 slot = keccak256("PROJECT");
        uint256 sid = _active(BIG, LONG);
        IStreamV3.Stream memory before_ = _st(sid);
        ModuleStub ext = new ModuleStub();
        _swapModule(slot, address(ext));
        (address m, uint256 v) = modules.currentModule(slot);
        assertEq(m, address(ext));
        assertEq(v, 1);
        IStreamV3.Stream memory after_ = _st(sid);
        assertEq(abi.encode(before_), abi.encode(after_)); // a new slot never touches a stream

        vm.startPrank(owner);
        vm.expectRevert(PulseModuleRegistry.InvalidSlot.selector);
        modules.proposeModule(bytes32(0), address(ext));
        vm.expectRevert(PulseModuleRegistry.InvalidModule.selector);
        modules.proposeModule(slot, makeAddr("eoa"));
        vm.expectRevert(PulseModuleRegistry.ProposalNotReady.selector);
        modules.commitModule(keccak256("NOTHING"));
        modules.proposeModule(slot, address(new ModuleStub()));
        vm.expectRevert(PulseModuleRegistry.ProposalNotReady.selector);
        modules.commitModule(slot);
        vm.stopPrank();

        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        modules.proposeModule(slot, address(ext));
        vm.expectRevert(PulseModuleRegistry.UnknownVersion.selector);
        modules.moduleAt(slot, 5);
    }
}
