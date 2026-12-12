// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {
    PulseV3Base, PulseTaskV3, PulseVerifierRegistry, MilestoneStatus, ITaskV3, IStreamV3, StreamStatus
} from "./PulseV3.Base.t.sol";

/// @dev (E) task + verifier, part 2: silence/equivocation slashing, evidence window, missed milestones, closeTask.
contract PulseV3TaskSlashTest is PulseV3Base {
    function setUp() public override {
        super.setUp();
        _registerVerifier(verifier, 10_000_000);
    }

    function _acc() internal returns (uint256 sid, uint256 tid) {
        (sid, tid) = _activeTask(verifier, true);
    }

    function _m(uint256 tid, uint256 idx) internal view returns (ITaskV3.Milestone memory) {
        return task.getMilestone(tid, idx);
    }

    function _equivSig(uint256 tid, uint256 idx, bool passed, bytes32 nonce, uint256 pk)
        internal view returns (bytes memory, uint64)
    {
        uint64 dl = uint64(vm.getBlockTimestamp() + 1 days);
        return (_verdictSig(pk, tid, idx, OUT, passed, bytes32(0), dl, nonce), dl);
    }

    // ── silence slashing needs acceptance ────────────────────────────────────

    function test_Silence_WithoutAcceptanceNoSlash() public {
        (, uint256 tid) = _acc();
        _submit(tid, 0);
        vm.warp(_m(tid, 0).verdictBy + 1);
        task.finalizeMissed(tid, 0);
        assertEq(uint256(_m(tid, 0).status), uint256(MilestoneStatus.Appealed));
        assertFalse(_m(tid, 0).finalized);
        assertEq(verifiers.bondOf(verifier), 10_000_000, "no slash without acceptance");
        assertEq(verifiers.pendingPayouts(funder), 0);
    }

    function test_Silence_AfterAcceptanceSlashesToFunderAndEscalates() public {
        (, uint256 tid) = _acc();
        vm.prank(verifier);
        task.acceptVerification(tid);
        _submit(tid, 0);
        vm.warp(_m(tid, 0).verdictBy + 1);

        vm.expectEmit(true, true, true, true, address(task));
        emit PulseTaskV3.VerifierSilence(tid, 0, verifier, SILENCE_SLASH);
        vm.prank(stranger);
        task.finalizeMissed(tid, 0);

        assertEq(verifiers.bondOf(verifier), 10_000_000 - SILENCE_SLASH);
        assertEq(verifiers.pendingPayouts(funder), SILENCE_SLASH);
        assertEq(uint256(_m(tid, 0).status), uint256(MilestoneStatus.Appealed));
        assertEq(task.appealedAt(tid, 0), vm.getBlockTimestamp());
        assertEq(verifiers.openObligations(verifier), 1, "m0 obligation released");
        assertGt(task.evidenceEnds(tid, 0), vm.getBlockTimestamp());
        // a second call cannot slash again (no longer Submitted)
        vm.expectRevert(PulseTaskV3.WrongStatus.selector);
        task.finalizeMissed(tid, 0);
        // funder can claim the slash from the verifier registry
        vm.prank(funder);
        verifiers.claimPayout();
        assertEq(_bal(funder), 1_000_000_000 - 10_000_000 + SILENCE_SLASH);
    }

    function test_Silence_SelfVerifierIsNeverSlashed() public {
        (, uint256 tid) = _activeTask(funder, false); // funder verifies own task
        _submit(tid, 0);
        vm.prank(funder);
        task.acceptVerification(tid);
        vm.warp(_m(tid, 0).verdictBy + 1);
        task.finalizeMissed(tid, 0);
        assertEq(verifiers.pendingPayouts(funder), 0);
        assertEq(verifiers.openObligations(funder), 0);
    }

    function test_FinalizeMissed_PendingAfterSubmitBy_FailsAndRefundsTranche() public {
        (, uint256 tid) = _acc();
        uint256 sb = _m(tid, 0).submitBy;
        vm.warp(sb);
        vm.expectRevert(PulseTaskV3.DeadlineNotPassed.selector); // boundary: not yet past
        task.finalizeMissed(tid, 0);
        vm.warp(sb + 1);
        uint256 fb = _pend(funder);
        vm.expectEmit(true, true, false, true, address(task));
        emit PulseTaskV3.MilestoneFinal(tid, 0, false, MilestoneStatus.Missed);
        task.finalizeMissed(tid, 0);
        assertEq(uint256(_m(tid, 0).status), uint256(MilestoneStatus.Missed));
        assertTrue(_m(tid, 0).finalized);
        assertEq(_pend(funder) - fb, 3_000_000);
        assertEq(score.scoreOf(agentId), 385, "failed milestone of 50%: -(5+10)");
        assertEq(score.statsOf(agentId).milestonesFailed, 1);
        vm.expectRevert(PulseTaskV3.WrongStatus.selector);
        task.finalizeMissed(tid, 0);
        vm.expectRevert(PulseTaskV3.DeadlineNotPassed.selector); // m1 still has time
        task.finalizeMissed(tid, 1);
    }

    function test_FinalizeMissed_SubmittedBeforeVerdictByAndWrongStatusRevert() public {
        (, uint256 tid) = _acc();
        _submit(tid, 0);
        vm.expectRevert(PulseTaskV3.DeadlineNotPassed.selector);
        task.finalizeMissed(tid, 0);
        _attest(tid, 0, true);
        vm.expectRevert(PulseTaskV3.WrongStatus.selector); // Passed
        task.finalizeMissed(tid, 0);
        vm.expectRevert(PulseTaskV3.MilestoneIndexOutOfRange.selector);
        task.finalizeMissed(tid, 5);
        vm.expectRevert(abi.encodeWithSelector(PulseTaskV3.UnknownTask.selector, 99));
        task.finalizeMissed(99, 0);
    }

    // ── equivocation ─────────────────────────────────────────────────────────

    function test_Equivocation_RequiresAcceptance() public {
        (, uint256 tid) = _acc(); // verifier never attested nor accepted
        (bytes memory sig, uint64 dl) = _equivSig(tid, 0, false, bytes32(uint256(77)), verifierPk);
        vm.expectRevert(PulseTaskV3.NotAuthorized.selector);
        task.slashEquivocation(tid, 0, OUT, false, bytes32(0), dl, bytes32(uint256(77)), sig);
    }

    function test_Equivocation_SlashesOnceAndEscalatesToAppeal() public {
        _setArbiter();
        (, uint256 tid) = _acc();
        _submit(tid, 0);
        _attest(tid, 0, true); // acceptance happens here
        (bytes memory sig, uint64 dl) = _equivSig(tid, 0, false, bytes32(uint256(77)), verifierPk);
        bytes32 n = bytes32(uint256(77));

        vm.expectEmit(true, true, true, true, address(task));
        emit PulseTaskV3.EquivocationProven(tid, 0, verifier, false, bytes32(0), dl, n, EQUIV_SLASH);
        vm.prank(stranger);
        task.slashEquivocation(tid, 0, OUT, false, bytes32(0), dl, n, sig);

        assertEq(verifiers.bondOf(verifier), 10_000_000 - EQUIV_SLASH);
        assertEq(verifiers.pendingPayouts(funder), EQUIV_SLASH);
        assertEq(uint256(_m(tid, 0).status), uint256(MilestoneStatus.Appealed));
        assertTrue(task.equivocationSlashed(tid, 0));

        // once per milestone, regardless of nonce
        (bytes memory sig2,) = _equivSig(tid, 0, false, bytes32(uint256(78)), verifierPk);
        vm.expectRevert(PulseTaskV3.AlreadySlashed.selector);
        task.slashEquivocation(tid, 0, OUT, false, bytes32(0), dl, bytes32(uint256(78)), sig2);
        assertEq(verifiers.bondOf(verifier), 10_000_000 - EQUIV_SLASH);

        // the arbiter then decides the escalated milestone
        vm.prank(arbiter);
        task.resolveAppeal(tid, 0, true);
        assertEq(_pend(agent), 3_000_000);
    }

    function test_Equivocation_Reverts() public {
        (, uint256 tid) = _acc();
        _submit(tid, 0);
        _attest(tid, 0, true);
        uint64 dl = uint64(vm.getBlockTimestamp() + 1 days);
        bytes32 n = bytes32(uint256(77));
        bytes memory good = _verdictSig(verifierPk, tid, 0, OUT, false, bytes32(0), dl, n);

        // same verdict is not conflicting
        bytes memory same = _verdictSig(verifierPk, tid, 0, OUT, true, bytes32(0), dl, n);
        vm.expectRevert(PulseTaskV3.NotConflicting.selector);
        task.slashEquivocation(tid, 0, OUT, true, bytes32(0), dl, n, same);
        // wrong output hash
        vm.expectRevert(PulseTaskV3.OutputHashMismatch.selector);
        task.slashEquivocation(tid, 0, keccak256("other"), false, bytes32(0), dl, n, good);
        // signature by a non-verifier
        bytes memory forged = _verdictSig(funderPk, tid, 0, OUT, false, bytes32(0), dl, n);
        vm.expectRevert(PulseTaskV3.InvalidSignature.selector);
        task.slashEquivocation(tid, 0, OUT, false, bytes32(0), dl, n, forged);
        // signed fields differ from the submitted ones
        vm.expectRevert(PulseTaskV3.InvalidSignature.selector);
        task.slashEquivocation(tid, 0, OUT, false, bytes32(0), dl, bytes32(uint256(78)), good);
        // milestone without a recorded verdict
        vm.expectRevert(PulseTaskV3.NoRecordedVerdict.selector);
        task.slashEquivocation(tid, 1, OUT, false, bytes32(0), dl, n, good);
        assertEq(verifiers.bondOf(verifier), 10_000_000, "nothing was slashed");
    }

    function test_Equivocation_SelfVerifierCannotBeSlashed() public {
        (, uint256 tid) = _activeTask(funder, false);
        _submit(tid, 0);
        uint64 dl = uint64(vm.getBlockTimestamp() + 1 days);
        bytes memory s1 = _verdictSig(funderPk, tid, 0, OUT, true, bytes32(0), dl, bytes32(uint256(1)));
        task.attest(tid, 0, OUT, true, bytes32(0), dl, bytes32(uint256(1)), s1);
        bytes memory s2 = _verdictSig(funderPk, tid, 0, OUT, false, bytes32(0), dl, bytes32(uint256(2)));
        vm.expectRevert(PulseTaskV3.NotAuthorized.selector);
        task.slashEquivocation(tid, 0, OUT, false, bytes32(0), dl, bytes32(uint256(2)), s2);
    }

    function test_Equivocation_AllowedAfterFinalityButDoesNotUndoIt() public {
        (, uint256 tid) = _acc();
        _finishMilestone(tid, 0, true);
        assertEq(_pend(agent), 3_000_000);
        (bytes memory sig, uint64 dl) = _equivSig(tid, 0, false, bytes32(uint256(77)), verifierPk);
        task.slashEquivocation(tid, 0, OUT, false, bytes32(0), dl, bytes32(uint256(77)), sig);
        assertEq(verifiers.pendingPayouts(funder), EQUIV_SLASH);
        assertEq(uint256(_m(tid, 0).status), uint256(MilestoneStatus.Passed), "final verdict untouched");
        assertEq(_pend(agent), 3_000_000);
    }

    // ── evidence window ──────────────────────────────────────────────────────

    function test_EvidenceWindow_BlocksBondWithdrawalUntilItCloses() public {
        (, uint256 tid) = _acc();
        vm.prank(verifier);
        task.acceptVerification(tid);
        vm.prank(verifier);
        vm.expectRevert(PulseVerifierRegistry.OutstandingObligations.selector);
        verifiers.requestWithdraw();

        _finishMilestone(tid, 0, true);
        _finishMilestone(tid, 1, true);
        assertEq(verifiers.openObligations(verifier), 0);
        uint256 su = verifiers.slashableUntil(verifier);
        assertEq(su, vm.getBlockTimestamp() + EVIDENCE);

        vm.prank(verifier);
        verifiers.requestWithdraw();
        uint256 wa = verifiers.info(verifier).withdrawAt;
        assertGt(wa, su, "exit is pushed past the evidence window");

        // conflicting evidence still slashes while the verifier is unbonding
        (bytes memory sig, uint64 dl) = _equivSig(tid, 0, false, bytes32(uint256(77)), verifierPk);
        task.slashEquivocation(tid, 0, OUT, false, bytes32(0), dl, bytes32(uint256(77)), sig);
        assertEq(verifiers.bondOf(verifier), 10_000_000 - EQUIV_SLASH);

        vm.warp(su); // still inside (<=)
        vm.prank(verifier);
        vm.expectRevert(PulseVerifierRegistry.WithdrawalNotReady.selector);
        verifiers.withdraw();
        vm.warp(wa);
        vm.prank(verifier);
        verifiers.withdraw();
        assertEq(verifiers.pendingPayouts(verifier), 10_000_000 - EQUIV_SLASH);
        assertEq(verifiers.bondOf(verifier), 0);
    }

    function test_EvidenceWindow_ProofRejectedAfterTheWindow() public {
        (, uint256 tid) = _acc();
        _finishMilestone(tid, 0, true);
        uint256 ends = task.evidenceEnds(tid, 0);
        (bytes memory sig, uint64 dl) = _equivSig(tid, 0, false, bytes32(uint256(77)), verifierPk);
        vm.warp(ends + 1);
        vm.expectRevert(PulseTaskV3.DeadlinePassed.selector);
        task.slashEquivocation(tid, 0, OUT, false, bytes32(0), dl, bytes32(uint256(77)), sig);
        vm.warp(ends);
        task.slashEquivocation(tid, 0, OUT, false, bytes32(0), dl, bytes32(uint256(77)), sig); // inclusive boundary
        assertEq(verifiers.pendingPayouts(funder), EQUIV_SLASH);
    }

    function test_Slash_OnlyTheTaskContractMaySlash_AndAccrualIsBounded() public {
        (, uint256 tid) = _acc();
        vm.prank(verifier);
        task.acceptVerification(tid);
        _submit(tid, 0);
        vm.warp(_m(tid, 0).verdictBy + 1);
        task.finalizeMissed(tid, 0); // slashes 1 USDC
        assertEq(verifiers.bondOf(verifier), 9_000_000);
        // slashing only callable by the task
        vm.prank(stranger);
        vm.expectRevert(PulseVerifierRegistry.NotAuthorized.selector);
        verifiers.slash(verifier, 1, stranger);
    }

    // ── closeTask ────────────────────────────────────────────────────────────

    function test_Close_OverdueAreMissedFailures_FutureAreCancelled() public {
        (uint256 sid, uint256 tid) = _acc();
        vm.prank(verifier);
        task.acceptVerification(tid);
        vm.warp(_m(tid, 0).submitBy + 1); // m0 overdue, m1 not yet due
        vm.prank(funder);
        stream.triggerReclaim(sid);

        assertEq(uint256(_m(tid, 0).status), uint256(MilestoneStatus.Missed));
        assertTrue(_m(tid, 0).finalized);
        assertEq(uint256(_m(tid, 1).status), uint256(MilestoneStatus.Cancelled));
        assertTrue(_m(tid, 1).finalized);
        assertFalse(task.getTask(tid).active);
        assertEq(score.statsOf(agentId).milestonesFailed, 1, "overdue pending counts against the agent");
        assertEq(score.scoreOf(agentId), 385);

        IStreamV3.Tranche[] memory tr = stream.getTranches(sid);
        assertTrue(tr[0].resolved);
        assertFalse(tr[0].passed);
        assertTrue(tr[1].resolved);
        assertEq(stream.trancheRefunded(sid), 6_000_000);
        assertEq(stream.totalUnresolvedTranches(), 0);
        assertEq(verifiers.openObligations(verifier), 0, "both obligations released");
        assertEq(_bal(address(stream)), stream.accountedBalance());
    }

    function test_Close_TimeoutPathAlsoFailsOverdueMilestones() public {
        (uint256 sid, uint256 tid) = _acc();
        vm.warp(_m(tid, 0).submitBy + 1);
        vm.prank(keeper);
        stream.cancelTimedOutStream(sid);
        assertEq(uint256(_m(tid, 0).status), uint256(MilestoneStatus.Missed));
        assertEq(uint256(_m(tid, 1).status), uint256(MilestoneStatus.Cancelled));
        // timeout -100 then missed milestone -15 (order inside the call: milestone first, then timeout)
        assertEq(score.scoreOf(agentId), 400 - 15 - 100);
        assertEq(score.statsOf(agentId).failedStreams, 1);
        assertEq(_bal(address(stream)), stream.accountedBalance());
    }

    function test_Close_SubmittedWorkSurvivesReclaim() public {
        (uint256 sid, uint256 tid) = _acc();
        _submit(tid, 0);
        _submit(tid, 1);
        _attest(tid, 0, true); // verdict in challenge window, not final
        vm.prank(funder);
        stream.triggerReclaim(sid);
        assertEq(uint256(_m(tid, 0).status), uint256(MilestoneStatus.Passed));
        assertEq(uint256(_m(tid, 1).status), uint256(MilestoneStatus.Submitted));
        assertEq(stream.trancheRefunded(sid), 0, "submitted tranches stay escrowed");
        assertEq(stream.totalUnresolvedTranches(), 6_000_000);
        assertEq(uint256(_st(sid).status), uint256(StreamStatus.Reclaimed));
        uint256 earnedPay = _pend(agent);

        // no new deliverables on a closed task
        vm.prank(agent);
        vm.expectRevert(PulseTaskV3.TaskClosed.selector);
        task.submitDeliverable(tid, 1, OUT, "x");

        vm.warp(vm.getBlockTimestamp() + CHALLENGE);
        task.finalize(tid, 0);
        assertEq(_pend(agent), earnedPay + 3_000_000);
        _attest(tid, 1, true); // late verdicts still land (before verdictBy)
        vm.warp(vm.getBlockTimestamp() + CHALLENGE);
        task.finalize(tid, 1);
        assertEq(_pend(agent), earnedPay + 6_000_000);
        assertEq(stream.totalUnresolvedTranches(), 0);
        assertEq(task.approvedBps(tid), 10_000);
        assertEq(_bal(address(stream)), stream.accountedBalance());
    }

    function test_Close_SubmittedButSilentVerifierStillEscalatesAfterReclaim() public {
        (uint256 sid, uint256 tid) = _acc();
        _submit(tid, 0);
        vm.prank(funder);
        stream.triggerReclaim(sid);
        vm.warp(_m(tid, 0).verdictBy + 1);
        task.finalizeMissed(tid, 0);
        assertEq(uint256(_m(tid, 0).status), uint256(MilestoneStatus.Appealed));
        vm.warp(vm.getBlockTimestamp() + APPEAL_WINDOW);
        task.resolveExpiredAppeal(tid, 0); // no verdict recorded -> failure
        assertEq(uint256(_m(tid, 0).status), uint256(MilestoneStatus.Failed));
        assertEq(stream.trancheRefunded(sid), 3_000_000 + 3_000_000);
    }

    function test_Close_OnlyTheStreamMayClose_AndOnlyOnce() public {
        (, uint256 tid) = _acc();
        vm.prank(funder);
        vm.expectRevert(PulseTaskV3.NotAuthorized.selector);
        task.closeTask(tid);
        vm.prank(address(stream));
        task.closeTask(tid); // direct, as the stream: legal and guarded against a second close
        vm.prank(address(stream));
        vm.expectRevert(PulseTaskV3.TaskClosed.selector);
        task.closeTask(tid);
    }

    /// @dev With the verifier having accepted while the stream was Active, tranches resolve after settle.
    function test_Settle_AfterVerifierAcceptance_TranchesResolveLater() public {
        (uint256 sid, uint256 tid) = _acc();
        vm.prank(verifier);
        task.acceptVerification(tid);
        vm.warp(vm.getBlockTimestamp() + 6 hours);
        vm.prank(agent);
        stream.settleStream(sid);
        assertEq(uint256(_st(sid).status), uint256(StreamStatus.Completed));
        assertTrue(task.getTask(tid).active, "settle never closes the task");
        assertEq(stream.totalUnresolvedTranches(), 6_000_000);
        _finishMilestone(tid, 0, true);
        assertEq(stream.totalUnresolvedTranches(), 3_000_000);
        assertEq(stream.unresolvedTrancheAmount(sid), 3_000_000);
        assertEq(_bal(address(stream)), stream.accountedBalance());
    }

    /// @dev PINS CURRENT BEHAVIOUR of a SUSPECTED CONTRACT BUG (reported to the main agent): the build
    ///      spec says "Outstanding tranches stay with the task and resolve later", but a verifier that
    ///      has not yet accepted cannot attest once the stream is no longer Active, because
    ///      attest() implicitly calls _acceptVerification (PulseTaskV3.sol:243 -> :426 WrongStatus).
    ///      A valid, correctly signed verdict on delivered work is therefore rejected after settle, and
    ///      the tranche can only fall through finalizeMissed -> resolveExpiredAppeal to the FUNDER.
    ///      If the contract is fixed, this test must be inverted (attest succeeds, tranche to agent).
    function test_Settle_UnacceptedVerifierCanAttestAfterSettle() public {
        (uint256 sid, uint256 tid) = _acc();
        vm.warp(vm.getBlockTimestamp() + 6 hours);
        vm.prank(agent);
        stream.settleStream(sid);
        assertEq(uint256(_st(sid).status), uint256(StreamStatus.Completed));
        assertTrue(task.getTask(tid).active, "settle never closes the task");
        assertEq(stream.totalUnresolvedTranches(), 6_000_000);

        _submit(tid, 0);
        uint64 dl = uint64(vm.getBlockTimestamp() + 1 days);
        bytes memory sig = _verdictSig(verifierPk, tid, 0, OUT, true, bytes32(0), dl, bytes32(uint256(1)));
        // the verdict is recorded even though the verifier never accepted and the stream has ended
        task.attest(tid, 0, OUT, true, bytes32(0), dl, bytes32(uint256(1)), sig);
        assertFalse(task.verifierAccepted(tid), "recording a verdict after settle does not create obligations");
        assertEq(verifiers.openObligations(verifier), 0);

        // after the challenge window the tranche is finalized and PAID to the agent
        uint256 agentBefore = _pend(agent);
        vm.warp(_m(tid, 0).challengeEnds + 1);
        task.finalize(tid, 0);
        assertEq(_pend(agent) - agentBefore, 3_000_000);
        assertEq(verifiers.bondOf(verifier), 10_000_000, "no slash");
    }

    // ── proposals that never started ─────────────────────────────────────────

    /// @dev The agent cannot deliver work before it accepts the stream, so a cancellable proposal never holds
    ///      a submitted tranche that could be stuck.
    function test_Submit_BeforeAcceptanceReverts() public {
        (, uint256 tid) = _proposeTask(4000, 10_000_000, 2 days, verifier, true, _ms2());
        vm.prank(agent);
        vm.expectRevert(PulseTaskV3.WrongStatus.selector);
        task.submitDeliverable(tid, 0, OUT, "ipfs://out");
    }

    /// @dev Even after the milestone deadlines have passed, the funder can cancel a never-accepted proposal and
    ///      gets every tranche back; nothing is scored as missed because nothing ever started.
    function test_CancelProposal_AfterDeadlinesRefundsEverything() public {
        (uint256 sid, uint256 tid) = _proposeTask(4000, 10_000_000, 2 days, verifier, true, _ms2());
        vm.warp(_m(tid, 1).submitBy + 1);
        uint256 before = _pend(funder);
        vm.prank(funder);
        stream.cancelProposal(sid);
        assertEq(_pend(funder) - before, 10_000_000, "liveness part plus both tranches");
        assertEq(stream.totalUnresolvedTranches(), 0);
        assertEq(uint256(_m(tid, 0).status), uint256(MilestoneStatus.Cancelled));
        assertEq(uint256(_m(tid, 1).status), uint256(MilestoneStatus.Cancelled));
        assertFalse(task.getTask(tid).active);
    }
}
