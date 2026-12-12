// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {
    PulseV3Base, PulseStreamV3, PulseTaskV3, Mock1271Wallet, MilestoneInput, MilestoneStatus, ITaskV3, IStreamV3,
    StreamStatus, StreamParams
} from "./PulseV3.Base.t.sol";

/// @dev (E) task + verifier, part 1: creation, deliverables, output-bound EIP-712 verdicts, challenge, appeal.
contract PulseV3TaskVerdictTest is PulseV3Base {
    function setUp() public override {
        super.setUp();
        _registerVerifier(verifier, 10_000_000);
    }

    function _acc() internal returns (uint256 sid, uint256 tid) {
        (sid, tid) = _activeTask(verifier, true);
    }

    function _ms(uint256 idx, uint256 tid) internal view returns (ITaskV3.Milestone memory) {
        return task.getMilestone(tid, idx);
    }

    // ── creation ─────────────────────────────────────────────────────────────

    function test_Create_OnlyTheStreamMayCreateTasks() public {
        vm.prank(stranger);
        vm.expectRevert(PulseTaskV3.NotAuthorized.selector);
        task.createTask(funder, agentId, verifier, false, _ms2());
    }

    function test_Create_HappyPath_TaskAndTranches() public {
        (uint256 sid, uint256 tid) = _proposeTask(4000, 10_000_000, 2 days, verifier, true, _ms2());
        ITaskV3.Task memory t = task.getTask(tid);
        assertEq(t.funder, funder);
        assertEq(t.agentId, agentId);
        assertEq(t.verifier, verifier);
        assertTrue(t.requireRegisteredVerifier);
        assertTrue(t.active);
        assertEq(t.milestoneCount, 2);
        assertEq(task.getMilestones(tid).length, 2);
        assertEq(_ms(0, tid).bps, 5000);
        assertEq(uint256(_ms(0, tid).status), uint256(MilestoneStatus.Pending));
        assertEq(_st(sid).taskId, tid);
        assertEq(stream.streamForTask(address(task), tid), sid);
        IStreamV3.Tranche[] memory tr = stream.getTranches(sid);
        assertEq(tr.length, 2);
        assertEq(tr[0].amount, 3_000_000);
        assertEq(tr[1].amount, 3_000_000);
        assertEq(stream.totalUnresolvedTranches(), 6_000_000);
        assertEq(stream.totalLivenessEscrow(), 4_000_000);
        assertEq(_bal(address(stream)), 10_000_000);
        assertFalse(task.verifierAccepted(tid));
    }

    function test_Create_LastTrancheAbsorbsRounding() public {
        MilestoneInput[] memory ms = new MilestoneInput[](3);
        uint64 t = uint64(block.timestamp);
        ms[0] = MilestoneInput(bytes32("a"), "a", 3333, t + 1 days, t + 2 days);
        ms[1] = MilestoneInput(bytes32("b"), "b", 3333, t + 1 days, t + 2 days);
        ms[2] = MilestoneInput(bytes32("c"), "c", 3334, t + 1 days, t + 2 days);
        (uint256 sid,) = _proposeTask(4000, 10_000_001, 2 days, verifier, false, ms);
        IStreamV3.Tranche[] memory tr = stream.getTranches(sid);
        uint256 sum = tr[0].amount + tr[1].amount + tr[2].amount;
        assertEq(sum, _st(sid).milestoneTotal);
        assertEq(_st(sid).milestoneTotal + _st(sid).livenessTotal, 10_000_001);
        assertEq(tr[2].amount, _st(sid).milestoneTotal - tr[0].amount - tr[1].amount);
    }

    function test_Create_Validation() public {
        StreamParams memory p = _taskParams(4000, 10_000_000, 2 days);
        MilestoneInput[] memory none = new MilestoneInput[](0);
        vm.startPrank(funder);
        vm.expectRevert(PulseStreamV3.InvalidMilestoneCount.selector);
        stream.proposeStreamWithTask(p, verifier, false, none);
        vm.expectRevert(PulseStreamV3.InvalidMilestoneCount.selector);
        stream.proposeStreamWithTask(p, verifier, false, new MilestoneInput[](21));

        MilestoneInput[] memory bad = _ms2();
        bad[1].bps = 4000; // sums to 9000
        vm.expectRevert(PulseTaskV3.InvalidBpsSum.selector);
        stream.proposeStreamWithTask(p, verifier, false, bad);

        bad = _ms2();
        bad[0].submitBy = uint64(block.timestamp); // not in the future
        vm.expectRevert(PulseTaskV3.InvalidDeadline.selector);
        stream.proposeStreamWithTask(p, verifier, false, bad);

        bad = _ms2();
        bad[0].verdictBy = bad[0].submitBy; // verdict must be strictly later
        vm.expectRevert(PulseTaskV3.InvalidDeadline.selector);
        stream.proposeStreamWithTask(p, verifier, false, bad);

        vm.expectRevert(PulseTaskV3.ZeroAddress.selector);
        stream.proposeStreamWithTask(p, address(0), false, _ms2());

        vm.expectRevert(PulseTaskV3.VerifierNotActive.selector);
        stream.proposeStreamWithTask(p, stranger, true, _ms2()); // unregistered but registration required

        p.livenessBps = 10_000; // a task stream must keep a milestone share
        vm.expectRevert(PulseStreamV3.InvalidBps.selector);
        stream.proposeStreamWithTask(p, verifier, false, _ms2());
        vm.stopPrank();
    }

    function test_Create_SelfVerifierAndUnregisteredAllowedWhenNotRequired() public {
        (, uint256 t1) = _proposeTask(4000, 10_000_000, 2 days, stranger, false, _ms2());
        assertEq(task.getTask(t1).verifier, stranger);
        (, uint256 t2) = _proposeTask(4000, 10_000_000, 2 days, funder, true, _ms2()); // funder as own verifier
        assertEq(task.getTask(t2).verifier, funder);
    }

    // ── deliverables ─────────────────────────────────────────────────────────

    function test_Submit_AgentAndOperator_StoresOutput() public {
        (, uint256 tid) = _acc();
        vm.prank(agent);
        registry.addOperator(agentId, operator);
        vm.expectEmit(true, true, false, true, address(task));
        emit PulseTaskV3.DeliverableSubmitted(tid, 0, OUT, "ipfs://out");
        vm.prank(operator);
        task.submitDeliverable(tid, 0, OUT, "ipfs://out");
        ITaskV3.Milestone memory m = _ms(0, tid);
        assertEq(m.outputHash, OUT);
        assertEq(m.outputURI, "ipfs://out");
        assertEq(uint256(m.status), uint256(MilestoneStatus.Submitted));
    }

    function test_Submit_Reverts() public {
        (, uint256 tid) = _acc();
        vm.prank(stranger);
        vm.expectRevert(PulseTaskV3.NotAuthorized.selector);
        task.submitDeliverable(tid, 0, OUT, "x");
        vm.prank(funder);
        vm.expectRevert(PulseTaskV3.NotAuthorized.selector);
        task.submitDeliverable(tid, 0, OUT, "x");
        vm.prank(agent);
        vm.expectRevert(PulseTaskV3.MilestoneIndexOutOfRange.selector);
        task.submitDeliverable(tid, 2, OUT, "x");
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(PulseTaskV3.UnknownTask.selector, 77));
        task.submitDeliverable(77, 0, OUT, "x");
        _submit(tid, 0);
        vm.prank(agent);
        vm.expectRevert(PulseTaskV3.WrongStatus.selector); // cannot swap the submitted output
        task.submitDeliverable(tid, 0, keccak256("other"), "y");
        vm.warp(_ms(1, tid).submitBy); // the deadline itself is already too late
        vm.prank(agent);
        vm.expectRevert(PulseTaskV3.DeadlinePassed.selector);
        task.submitDeliverable(tid, 1, OUT, "x");
    }

    // ── EIP-712 verdict bound to the exact output ────────────────────────────

    function test_Attest_Passed_FinalizesAfterChallengeWindow_PaysAgent() public {
        (uint256 sid, uint256 tid) = _acc();
        _submit(tid, 0);
        uint64 dl = uint64(block.timestamp + 1 days);
        bytes32 n = bytes32(uint256(7));
        bytes memory sig = _verdictSig(verifierPk, tid, 0, OUT, true, bytes32("ev"), dl, n);
        vm.expectEmit(true, true, false, true, address(task));
        emit PulseTaskV3.VerdictRecorded(tid, 0, OUT, true, bytes32("ev"), dl, n, uint64(block.timestamp + CHALLENGE));
        task.attest(tid, 0, OUT, true, bytes32("ev"), dl, n, sig); // anyone may relay
        ITaskV3.Milestone memory m = _ms(0, tid);
        assertEq(uint256(m.status), uint256(MilestoneStatus.Passed));
        assertEq(m.challengeEnds, block.timestamp + CHALLENGE);
        assertFalse(m.finalized);
        ITaskV3.Verdict memory v = task.verdictOf(tid, 0);
        assertTrue(v.recorded && v.passed);
        assertEq(v.evidenceHash, bytes32("ev"));
        assertTrue(task.verifierAccepted(tid)); // attesting counts as acceptance on an Active stream
        assertEq(_pend(agent), 0);

        vm.expectRevert(PulseTaskV3.ChallengeWindowOpen.selector);
        task.finalize(tid, 0);
        vm.warp(m.challengeEnds - 1);
        vm.expectRevert(PulseTaskV3.ChallengeWindowOpen.selector);
        task.finalize(tid, 0);
        vm.warp(m.challengeEnds);
        task.finalize(tid, 0);

        assertEq(_pend(agent), 3_000_000);
        assertEq(task.approvedBps(tid), 5000);
        assertTrue(stream.getTranches(sid)[0].resolved);
        assertTrue(stream.getTranches(sid)[0].passed);
        assertEq(score.scoreOf(agentId), 407); // 15 * 5000 / 10000 = 7
        assertEq(score.statsOf(agentId).milestonesPassed, 1);
        assertEq(stream.totalUnresolvedTranches(), 3_000_000);
        vm.expectRevert(PulseTaskV3.WrongStatus.selector);
        task.finalize(tid, 0); // exactly once
    }

    function test_Attest_Failed_RefundsTrancheToFunder() public {
        (, uint256 tid) = _acc();
        uint256 fb = _pend(funder);
        _submit(tid, 0);
        _attest(tid, 0, false);
        vm.warp(block.timestamp + CHALLENGE);
        task.finalize(tid, 0);
        assertEq(_pend(funder) - fb, 3_000_000);
        assertEq(_pend(agent), 0);
        assertEq(task.approvedBps(tid), 0);
        assertEq(score.scoreOf(agentId), 385); // -(5 + 20 * 5000 / 10000)
        assertEq(score.statsOf(agentId).milestonesFailed, 1);
    }

    function test_Attest_SignatureIsBoundToTheSubmittedOutput() public {
        (, uint256 tid) = _acc();
        _submit(tid, 0);
        uint64 dl = uint64(block.timestamp + 1 days);
        bytes32 n = bytes32(uint256(1));
        bytes32 other = keccak256("other output");
        // a verdict signed over another output cannot be attached to the submitted one
        bytes memory sigOther = _verdictSig(verifierPk, tid, 0, other, true, bytes32(0), dl, n);
        vm.expectRevert(PulseTaskV3.InvalidSignature.selector);
        task.attest(tid, 0, OUT, true, bytes32(0), dl, n, sigOther);
        // and presenting the other output is rejected outright
        vm.expectRevert(PulseTaskV3.OutputHashMismatch.selector);
        task.attest(tid, 0, other, true, bytes32(0), dl, n, sigOther);
        assertEq(uint256(_ms(0, tid).status), uint256(MilestoneStatus.Submitted));
    }

    function test_Attest_SignatureBindsEveryField() public {
        (, uint256 tid) = _acc();
        _submit(tid, 0);
        _submit(tid, 1);
        uint64 dl = uint64(block.timestamp + 1 days);
        bytes32 n = bytes32(uint256(1));
        bytes memory sig = _verdictSig(verifierPk, tid, 0, OUT, true, bytes32("ev"), dl, n);
        vm.expectRevert(PulseTaskV3.InvalidSignature.selector);
        task.attest(tid, 0, OUT, false, bytes32("ev"), dl, n, sig); // passed flipped
        vm.expectRevert(PulseTaskV3.InvalidSignature.selector);
        task.attest(tid, 0, OUT, true, bytes32("EV"), dl, n, sig); // evidence changed
        vm.expectRevert(PulseTaskV3.InvalidSignature.selector);
        task.attest(tid, 0, OUT, true, bytes32("ev"), dl, bytes32(uint256(2)), sig); // nonce changed
        vm.expectRevert(PulseTaskV3.InvalidSignature.selector);
        task.attest(tid, 1, OUT, true, bytes32("ev"), dl, n, sig); // other milestone, same output
        bytes memory wrong = _verdictSig(funderPk, tid, 0, OUT, true, bytes32("ev"), dl, n);
        vm.expectRevert(PulseTaskV3.InvalidSignature.selector);
        task.attest(tid, 0, OUT, true, bytes32("ev"), dl, n, wrong); // not the verifier
        vm.expectRevert(PulseTaskV3.InvalidSignature.selector);
        task.attest(tid, 0, OUT, true, bytes32("ev"), dl, n, hex"1234"); // garbage
        task.attest(tid, 0, OUT, true, bytes32("ev"), dl, n, sig); // the exact payload works
    }

    function test_Attest_TimingAndStatusReverts() public {
        (, uint256 tid) = _acc();
        uint64 dl = uint64(block.timestamp + 10 days);
        bytes32 n = bytes32(uint256(1));
        bytes memory sig = _verdictSig(verifierPk, tid, 0, OUT, true, bytes32(0), dl, n);
        vm.expectRevert(PulseTaskV3.WrongStatus.selector); // nothing submitted yet
        task.attest(tid, 0, OUT, true, bytes32(0), dl, n, sig);
        _submit(tid, 0);
        vm.expectRevert(PulseTaskV3.MilestoneIndexOutOfRange.selector);
        task.attest(tid, 5, OUT, true, bytes32(0), dl, n, sig);

        uint64 shortDl = uint64(block.timestamp + 100);
        bytes memory sigShort = _verdictSig(verifierPk, tid, 0, OUT, true, bytes32(0), shortDl, n);
        vm.warp(block.timestamp + 101);
        vm.expectRevert(PulseTaskV3.SignatureExpired.selector);
        task.attest(tid, 0, OUT, true, bytes32(0), shortDl, n, sigShort);

        vm.warp(_ms(0, tid).verdictBy);
        vm.expectRevert(PulseTaskV3.DeadlinePassed.selector); // verdictBy itself is too late
        task.attest(tid, 0, OUT, true, bytes32(0), dl, n, sig);
    }

    function test_Attest_SecondVerdictOnSameMilestoneReverts() public {
        (, uint256 tid) = _acc();
        _submit(tid, 0);
        _attest(tid, 0, true);
        uint64 dl = uint64(block.timestamp + 1 days);
        bytes memory sig = _verdictSig(verifierPk, tid, 0, OUT, false, bytes32(0), dl, bytes32(uint256(9)));
        vm.expectRevert(PulseTaskV3.WrongStatus.selector);
        task.attest(tid, 0, OUT, false, bytes32(0), dl, bytes32(uint256(9)), sig);
    }

    function test_Attest_Erc1271ContractVerifier() public {
        Mock1271Wallet wallet = new Mock1271Wallet(verifier);
        usdc.mint(address(wallet), 10_000_000);
        vm.startPrank(verifier);
        wallet.exec(address(usdc), abi.encodeCall(usdc.approve, (address(verifiers), type(uint256).max)));
        wallet.exec(address(verifiers), abi.encodeCall(verifiers.register, ("ipfs://wallet", 5_000_000)));
        vm.stopPrank();
        assertTrue(verifiers.isActive(address(wallet)));

        (, uint256 tid) = _activeTask(address(wallet), true);
        _submit(tid, 0);
        uint64 dl = uint64(block.timestamp + 1 days);
        bytes32 n = bytes32(uint256(5));
        bytes memory bad = _verdictSig(funderPk, tid, 0, OUT, true, bytes32(0), dl, n);
        vm.expectRevert(PulseTaskV3.InvalidSignature.selector);
        task.attest(tid, 0, OUT, true, bytes32(0), dl, n, bad);
        bytes memory sig = _verdictSig(verifierPk, tid, 0, OUT, true, bytes32(0), dl, n);
        task.attest(tid, 0, OUT, true, bytes32(0), dl, n, sig);
        assertEq(uint256(_ms(0, tid).status), uint256(MilestoneStatus.Passed));
        assertTrue(task.verifierAccepted(tid));
        assertEq(verifiers.openObligations(address(wallet)), 2);
    }

    // ── acceptance ───────────────────────────────────────────────────────────

    function test_Accept_OnlyVerifierAndOnlyOnActiveStream() public {
        (uint256 sid, uint256 tid) = _proposeTask(4000, 10_000_000, 2 days, verifier, true, _ms2());
        vm.prank(verifier);
        vm.expectRevert(PulseTaskV3.WrongStatus.selector); // stream still Proposed
        task.acceptVerification(tid);
        vm.prank(agent);
        stream.acceptStream(sid);
        vm.prank(stranger);
        vm.expectRevert(PulseTaskV3.NotAuthorized.selector);
        task.acceptVerification(tid);

        vm.prank(funder);
        stream.pauseStream(sid);
        vm.prank(verifier);
        vm.expectRevert(PulseTaskV3.WrongStatus.selector); // Paused is not Active
        task.acceptVerification(tid);
        vm.prank(funder);
        stream.unpauseStream(sid);

        vm.expectEmit(true, true, false, true, address(task));
        emit PulseTaskV3.VerificationAccepted(tid, verifier);
        vm.prank(verifier);
        task.acceptVerification(tid);
        assertTrue(task.verifierAccepted(tid));
        assertEq(verifiers.openObligations(verifier), 2);
        vm.prank(verifier);
        task.acceptVerification(tid); // idempotent: no double lock
        assertEq(verifiers.openObligations(verifier), 2);
    }

    function test_Accept_ClosedTaskCannotBeAccepted() public {
        (uint256 sid, uint256 tid) = _acc();
        vm.prank(funder);
        stream.triggerReclaim(sid);
        vm.prank(verifier);
        vm.expectRevert(PulseTaskV3.TaskClosed.selector);
        task.acceptVerification(tid);
    }

    function test_Accept_DeregisteredVerifierCannotAcceptWhenRegistrationRequired() public {
        (uint256 sid, uint256 tid) = _proposeTask(4000, 10_000_000, 2 days, verifier, true, _ms2());
        vm.prank(agent);
        stream.acceptStream(sid);
        vm.prank(verifier);
        verifiers.requestWithdraw(); // leaves the active set
        vm.prank(verifier);
        vm.expectRevert(PulseTaskV3.VerifierNotActive.selector);
        task.acceptVerification(tid);
    }

    // ── appeal / arbiter ─────────────────────────────────────────────────────

    function test_Arbiter_ProposeCommitTimelock() public {
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        task.proposeArbiter(arbiter);
        vm.startPrank(owner);
        vm.expectRevert(PulseTaskV3.ZeroAddress.selector);
        task.proposeArbiter(address(0));
        vm.expectRevert(PulseTaskV3.NoProposal.selector);
        task.commitArbiter();
        task.proposeArbiter(arbiter);
        vm.expectRevert(PulseTaskV3.TimelockNotExpired.selector);
        task.commitArbiter();
        vm.warp(block.timestamp + ADMIN_DELAY);
        task.commitArbiter();
        vm.stopPrank();
        assertEq(task.arbiter(), arbiter);
    }

    function test_Appeal_PartiesOnlyAndOnlyInsideTheWindow() public {
        (, uint256 tid) = _acc();
        _submit(tid, 0);
        vm.prank(funder);
        vm.expectRevert(PulseTaskV3.WrongStatus.selector); // no verdict yet
        task.appeal(tid, 0);
        _attest(tid, 0, false);
        vm.prank(stranger);
        vm.expectRevert(PulseTaskV3.NotAuthorized.selector);
        task.appeal(tid, 0);
        vm.prank(verifier);
        vm.expectRevert(PulseTaskV3.NotAuthorized.selector);
        task.appeal(tid, 0);

        uint256 ends = _ms(0, tid).challengeEnds;
        vm.warp(ends); // window closes at challengeEnds
        vm.prank(agent);
        vm.expectRevert(PulseTaskV3.ChallengeWindowClosed.selector);
        task.appeal(tid, 0);
        vm.warp(ends - 1);
        vm.prank(agent);
        task.appeal(tid, 0); // the agent contests a Failed verdict
        assertEq(uint256(_ms(0, tid).status), uint256(MilestoneStatus.Appealed));
        assertEq(task.appealedAt(tid, 0), block.timestamp);
        vm.warp(ends + 1);
        vm.expectRevert(PulseTaskV3.WrongStatus.selector); // appealed milestones cannot be finalized plainly
        task.finalize(tid, 0);
    }

    function test_ResolveAppeal_OnlyArbiter_OverridesVerdict() public {
        _setArbiter(); // before creating the task, so milestone deadlines are unaffected
        (, uint256 tid) = _acc();
        _submit(tid, 0);
        _submit(tid, 1);
        _attest(tid, 0, false);
        _attest(tid, 1, true);
        vm.prank(agent);
        task.appeal(tid, 0);
        vm.prank(funder);
        task.appeal(tid, 1);

        vm.prank(stranger);
        vm.expectRevert(PulseTaskV3.NotAuthorized.selector);
        task.resolveAppeal(tid, 0, true);
        vm.prank(owner);
        vm.expectRevert(PulseTaskV3.NotAuthorized.selector); // not even the owner
        task.resolveAppeal(tid, 0, true);

        vm.expectEmit(true, true, false, true, address(task));
        emit PulseTaskV3.AppealResolved(tid, 0, true);
        vm.prank(arbiter);
        task.resolveAppeal(tid, 0, true); // Failed -> Passed
        vm.prank(arbiter);
        task.resolveAppeal(tid, 1, false); // Passed -> Failed
        assertEq(_pend(agent), 3_000_000);
        assertEq(_pend(funder) >= 3_000_000, true);
        assertEq(uint256(_ms(0, tid).status), uint256(MilestoneStatus.Passed));
        assertEq(uint256(_ms(1, tid).status), uint256(MilestoneStatus.Failed));
        assertEq(task.approvedBps(tid), 5000);
        // the original signed verdicts stay readable
        assertFalse(task.verdictOf(tid, 0).passed);
        assertTrue(task.verdictOf(tid, 1).passed);
        vm.prank(arbiter);
        vm.expectRevert(PulseTaskV3.WrongStatus.selector);
        task.resolveAppeal(tid, 0, false); // already final
    }

    function test_ResolveAppeal_RequiresAnAppeal() public {
        _setArbiter();
        (, uint256 tid) = _acc();
        _submit(tid, 0);
        _attest(tid, 0, true);
        vm.prank(arbiter);
        vm.expectRevert(PulseTaskV3.WrongStatus.selector);
        task.resolveAppeal(tid, 0, false);
    }

    function test_ResolveExpiredAppeal_AppliesTheOriginalVerdict() public {
        (, uint256 tid) = _acc();
        _submit(tid, 0);
        _submit(tid, 1);
        _attest(tid, 0, true);
        _attest(tid, 1, false);
        vm.prank(funder);
        task.appeal(tid, 0);
        vm.prank(agent);
        task.appeal(tid, 1);
        uint256 fb = _pend(funder);

        vm.expectRevert(PulseTaskV3.DeadlineNotPassed.selector);
        task.resolveExpiredAppeal(tid, 0);
        vm.warp(block.timestamp + APPEAL_WINDOW - 1);
        vm.expectRevert(PulseTaskV3.DeadlineNotPassed.selector);
        task.resolveExpiredAppeal(tid, 0);
        vm.warp(block.timestamp + 1);
        task.resolveExpiredAppeal(tid, 0); // original Passed stands -> agent paid
        task.resolveExpiredAppeal(tid, 1); // original Failed stands -> funder refunded
        assertEq(_pend(agent), 3_000_000);
        assertEq(_pend(funder) - fb, 3_000_000);
        vm.expectRevert(PulseTaskV3.WrongStatus.selector);
        task.resolveExpiredAppeal(tid, 0);
    }

    function test_ResolveExpiredAppeal_NotAppealedReverts() public {
        (, uint256 tid) = _acc();
        _submit(tid, 0);
        _attest(tid, 0, true);
        vm.expectRevert(PulseTaskV3.WrongStatus.selector);
        task.resolveExpiredAppeal(tid, 0);
    }
}
