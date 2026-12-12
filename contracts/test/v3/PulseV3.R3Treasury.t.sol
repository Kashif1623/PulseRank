// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {PulseV3R3Base} from "./PulseV3.R3Base.t.sol";
import {PulseStreamV3, PulseTaskV3, PulseReceipts, IStreamV3, ITaskV3, StreamStatus, MilestoneStatus} from "./PulseV3.Base.t.sol";

/// @dev Review round 3 (2) per-stream treasury snapshot and (3) per-task arbiter snapshot.
contract PulseV3R3TreasuryTest is PulseV3R3Base {
    address internal treasury2 = makeAddr("treasury2");
    address internal arbiter2 = makeAddr("arbiter2");

    uint256 internal constant BIG = 10_000_000;
    uint64 internal constant LONG = 7 days;

    function setUp() public override {
        super.setUp();
        _registerVerifier(verifier, 10_000_000);
    }

    function _penaltyPolicy() internal {
        _setPolicy(_newPolicy(500, 4000, 0, 1_000_000, 0));
    }

    /// @dev Timeout split computed at the current block time against the stream's own snapshot.
    function _split(uint256 sid) internal view returns (uint256 e, uint256 unearned, uint256 penalty, uint256 bounty) {
        IStreamV3.Stream memory s = _st(sid);
        e = _earned(s.totalAmount, s.durationSecs, block.timestamp - s.startTime);
        unearned = s.totalAmount - e;
        penalty = (unearned * s.penaltyBps) / 10_000;
        bounty = (penalty * s.keeperBountyBps) / 10_000;
    }

    function _rulesWith(IStreamV3.Stream memory s, address t) internal pure returns (bytes32) {
        s.treasury = t;
        return keccak256(
            abi.encode(
                s.policyId, s.penaltyBps, s.keeperBountyBps, s.keeperFixedFee, s.agentBond, s.heartbeatInterval,
                s.gracePeriod, s.scoreModule, s.taskModule, s.disputeModule, s.receiptModule, s.scoreVersion,
                s.taskVersion, s.disputeVersion, s.receiptVersion, s.treasury
            )
        );
    }

    // ── (2) treasury snapshot ────────────────────────────────────────────────

    function test_Treasury_SnapshotIsStoredOnTheStream() public {
        uint256 s1 = _propose(TOTAL, DURATION);
        assertEq(_st(s1).treasury, address(0));
        _setTreasury(treasuryAddr);
        uint256 s2 = _propose(TOTAL, DURATION);
        _setTreasury(treasury2);
        uint256 s3 = _propose(TOTAL, DURATION);
        assertEq(_st(s1).treasury, address(0));
        assertEq(_st(s2).treasury, treasuryAddr);
        assertEq(_st(s3).treasury, treasury2);
        assertEq(stream.treasury(), treasury2);
    }

    function test_Treasury_UnsetAtProposal_StillFundsFunderOnTimeoutAfterTreasuryCommitted() public {
        _penaltyPolicy();
        uint256 sid = _propose(BIG, LONG);
        _setTreasury(treasuryAddr);
        vm.prank(agent);
        stream.acceptStream(sid); // accepted AFTER the commit: the snapshot is taken at proposal
        assertEq(_st(sid).treasury, address(0));
        _warpTimeout(sid);
        (uint256 e, uint256 unearned, uint256 penalty, uint256 bounty) = _split(sid);
        assertGt(penalty, 0);

        vm.prank(keeper);
        stream.cancelTimedOutStream(sid);

        assertEq(_pend(treasuryAddr), 0, "global treasury is not paid for a stream created without one");
        assertEq(_pend(keeper), bounty);
        assertEq(_pend(funder), unearned + (penalty - bounty));
        assertEq(_pend(agent), e + (1_000_000 - penalty));
        PulseReceipts.SettlementReceipt memory r = stream.settlementReceiptOf(sid);
        assertEq(r.funderRefund, unearned + (penalty - bounty));
        assertEq(r.penalty, penalty);
        _assertSolvent();
    }

    function test_Treasury_SetAtProposal_KeepsReceivingPenaltyAfterGlobalChange() public {
        _penaltyPolicy();
        _setTreasury(treasuryAddr);
        uint256 sid = _active(BIG, LONG);
        _setTreasury(treasury2);
        assertEq(stream.treasury(), treasury2);
        assertEq(_st(sid).treasury, treasuryAddr);
        _warpTimeout(sid);
        (uint256 e, uint256 unearned, uint256 penalty, uint256 bounty) = _split(sid);
        assertGt(penalty, 0);

        vm.prank(keeper);
        stream.cancelTimedOutStream(sid);

        assertEq(_pend(treasuryAddr), penalty - bounty, "penalty goes to the snapshotted treasury");
        assertEq(_pend(treasury2), 0, "the new global treasury gets nothing from the old stream");
        assertEq(_pend(funder), unearned, "no fold-back to the funder when a treasury was snapshotted");
        assertEq(_pend(keeper), bounty);
        assertEq(_pend(agent), e + (1_000_000 - penalty));
        assertEq(stream.settlementReceiptOf(sid).funderRefund, unearned);
        _assertSolvent();
        assertEq(_claim(treasuryAddr), penalty - bounty);
    }

    function test_Treasury_TwoStreamsSamePolicy_RouteIndependently() public {
        _penaltyPolicy();
        uint256 a = _active(BIG, LONG); // no treasury
        _setTreasury(treasuryAddr);
        uint256 b = _active(BIG, LONG); // treasuryAddr
        _warpTimeout(b);
        (, uint256 unearnedA, uint256 penaltyA, uint256 bountyA) = _split(a);
        (, uint256 unearnedB, uint256 penaltyB, uint256 bountyB) = _split(b);
        vm.startPrank(keeper);
        stream.cancelTimedOutStream(a);
        stream.cancelTimedOutStream(b);
        vm.stopPrank();
        assertEq(_pend(treasuryAddr), penaltyB - bountyB);
        assertEq(_pend(funder), unearnedA + (penaltyA - bountyA) + unearnedB);
        _assertSolvent();
    }

    function test_Treasury_FundingReceiptRulesHashCommitsToTheSnapshot() public {
        uint256 s1 = _propose(TOTAL, DURATION);
        _setTreasury(treasuryAddr);
        uint256 s2 = _propose(TOTAL, DURATION);
        uint256 s3 = _propose(TOTAL, DURATION);
        _setTreasury(treasury2);
        uint256 s4 = _propose(TOTAL, DURATION);

        PulseReceipts.FundingReceipt memory r1 = stream.fundingReceiptOf(s1);
        PulseReceipts.FundingReceipt memory r2 = stream.fundingReceiptOf(s2);
        PulseReceipts.FundingReceipt memory r3 = stream.fundingReceiptOf(s3);
        PulseReceipts.FundingReceipt memory r4 = stream.fundingReceiptOf(s4);

        // same policy + module snapshot; only the treasury differs
        assertTrue(r1.rulesHash != r2.rulesHash, "unset vs set");
        assertTrue(r2.rulesHash != r4.rulesHash, "treasury replaced");
        assertEq(r2.rulesHash, r3.rulesHash, "identical rules give an identical commitment");
        assertEq(r1.rulesHash, _rulesWith(_st(s1), address(0)));
        assertEq(r2.rulesHash, _rulesWith(_st(s1), treasuryAddr));
        assertEq(r4.rulesHash, _rulesWith(_st(s1), treasury2));
        // the committed hash flows into the stored EIP-712 digest
        assertEq(stream.fundingReceiptHash(s1), stream.receiptDigest(r1));
        assertEq(stream.fundingReceiptHash(s2), stream.receiptDigest(r2));
        // earlier receipts are untouched by the later treasury change
        assertEq(stream.fundingReceiptOf(s2).rulesHash, r2.rulesHash);
    }

    // ── (3) arbiter snapshot ─────────────────────────────────────────────────

    function _replaceArbiter(address a) internal {
        vm.prank(owner);
        task.proposeArbiter(a);
        skip(ADMIN_DELAY);
        vm.prank(owner);
        task.commitArbiter();
    }

    function _appealed(uint256 tid, uint256 idx) internal {
        _submit(tid, idx);
        _attest(tid, idx, false);
        vm.prank(funder);
        task.appeal(tid, idx);
    }

    function test_Arbiter_ReplacedAfterTaskCreation_OldTaskKeepsItsArbiter() public {
        _setArbiter();
        (, uint256 tid) = _activeTask(verifier, true);
        assertEq(task.getTask(tid).arbiter, arbiter);
        _appealed(tid, 0);

        vm.prank(owner);
        task.proposeArbiter(arbiter2);
        assertEq(task.getTask(tid).arbiter, arbiter, "a pending proposal changes nothing");
        skip(ADMIN_DELAY);
        vm.prank(owner);
        task.commitArbiter();
        assertEq(task.arbiter(), arbiter2);
        assertEq(task.getTask(tid).arbiter, arbiter, "committed replacement does not touch existing tasks");

        vm.prank(arbiter2);
        vm.expectRevert(PulseTaskV3.NotAuthorized.selector);
        task.resolveAppeal(tid, 0, true);
        vm.prank(owner);
        vm.expectRevert(PulseTaskV3.NotAuthorized.selector);
        task.resolveAppeal(tid, 0, true);

        vm.expectEmit(true, true, false, true, address(task));
        emit PulseTaskV3.AppealResolved(tid, 0, true);
        vm.prank(arbiter);
        task.resolveAppeal(tid, 0, true);
        assertEq(uint256(task.getMilestone(tid, 0).status), uint256(MilestoneStatus.Passed));
        assertEq(_pend(agent), 3_000_000);
    }

    function test_Arbiter_TaskCreatedAfterReplacement_UsesTheNewArbiter() public {
        _setArbiter();
        _replaceArbiter(arbiter2);
        (, uint256 tid) = _activeTask(verifier, true);
        assertEq(task.getTask(tid).arbiter, arbiter2);
        _appealed(tid, 0);

        vm.prank(arbiter);
        vm.expectRevert(PulseTaskV3.NotAuthorized.selector);
        task.resolveAppeal(tid, 0, true);

        vm.prank(arbiter2);
        task.resolveAppeal(tid, 0, false);
        assertEq(uint256(task.getMilestone(tid, 0).status), uint256(MilestoneStatus.Failed));
        assertEq(_pend(agent), 0);
        assertGe(_pend(funder), 3_000_000);
    }

    function test_Arbiter_TwoTasksCoexistWithDifferentArbiters() public {
        _setArbiter();
        (, uint256 tidOld) = _activeTask(verifier, true);
        _appealed(tidOld, 0); // before the replacement delay pushes past the milestone deadline
        _replaceArbiter(arbiter2);
        (, uint256 tidNew) = _activeTask(verifier, true);
        _appealed(tidNew, 0);

        vm.prank(arbiter);
        task.resolveAppeal(tidOld, 0, true);
        vm.prank(arbiter2);
        task.resolveAppeal(tidNew, 0, true);
        vm.prank(arbiter);
        vm.expectRevert(PulseTaskV3.NotAuthorized.selector);
        task.resolveAppeal(tidNew, 0, true);
        assertEq(_pend(agent), 6_000_000);
    }

    function test_Arbiter_TaskCreatedBeforeAnyArbiter_StaysUnresolvableUntilExpiry() public {
        (uint256 sid, uint256 tid) = _activeTask(verifier, true);
        assertEq(task.getTask(tid).arbiter, address(0));
        _appealed(tid, 0);
        _setArbiter(); // an arbiter installed later never gains authority over this task
        vm.prank(arbiter);
        vm.expectRevert(PulseTaskV3.NotAuthorized.selector);
        task.resolveAppeal(tid, 0, true);

        skip(APPEAL_WINDOW);
        task.resolveExpiredAppeal(tid, 0); // appeal liveness does not depend on the arbiter
        assertEq(uint256(task.getMilestone(tid, 0).status), uint256(MilestoneStatus.Failed));
        assertEq(uint256(stream.trancheReceiptOf(sid, 0).outcome), uint256(PulseReceipts.TrancheOutcome.ExpiredAppeal));
        assertGe(_pend(funder), 3_000_000);
    }
}
