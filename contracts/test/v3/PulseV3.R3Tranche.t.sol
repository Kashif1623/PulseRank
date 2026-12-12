// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {PulseV3R3Base} from "./PulseV3.R3Base.t.sol";
import {PulseStreamV3, PulseReceipts, StreamStatus} from "./PulseV3.Base.t.sol";

/// @dev Review round 3 (4): cancelProposal receipt and per-tranche receipts (event, stored struct, stored hash,
///      digest helper) for pass / fail / missed / expired-appeal / cancelled, and their independence.
contract PulseV3R3TrancheTest is PulseV3R3Base {
    bytes32 internal constant DOMAIN_TH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 internal constant TRANCHE_TH = keccak256(
        "TrancheSettlementReceipt(uint256 streamId,uint256 idx,uint8 outcome,uint256 toAgent,uint256 toFunder,int256 scoreDelta,uint256 timestamp)"
    );
    uint8 internal constant PASSED = 0;
    uint8 internal constant FAILED = 1;
    uint8 internal constant MISSED = 2;
    uint8 internal constant EXPIRED = 3;
    uint8 internal constant CANCELLED = 4;

    function setUp() public override {
        super.setUp();
        _registerVerifier(verifier, 10_000_000);
    }

    // ── independent recomputation ────────────────────────────────────────────

    function _trDigest(PulseReceipts.TrancheReceipt memory r) internal view returns (bytes32) {
        bytes32 domain = keccak256(
            abi.encode(DOMAIN_TH, keccak256("PulseRank Receipt"), keccak256("1"), block.chainid, address(stream))
        );
        bytes32 sh = keccak256(abi.encode(TRANCHE_TH, r.streamId, r.idx, r.outcome, r.toAgent, r.toFunder, r.scoreDelta, r.timestamp));
        return keccak256(abi.encodePacked(hex"1901", domain, sh));
    }

    function _checkTranche(
        uint256 sid, uint256 idx, uint8 outcome, uint256 toAgent, uint256 toFunder, int256 delta, uint256 ts
    ) internal view {
        PulseReceipts.TrancheReceipt memory r = stream.trancheReceiptOf(sid, idx);
        assertEq(r.streamId, sid, "streamId");
        assertEq(r.idx, idx, "idx");
        assertEq(r.outcome, outcome, "outcome");
        assertEq(r.toAgent, toAgent, "toAgent");
        assertEq(r.toFunder, toFunder, "toFunder");
        assertEq(r.scoreDelta, delta, "scoreDelta");
        assertEq(r.timestamp, ts, "timestamp");
        bytes32 d = _trDigest(r);
        assertEq(stream.trancheReceiptHash(sid, idx), d, "stored hash is the EIP-712 digest");
        assertEq(stream.streamViews().receiptDigest(r), d, "digest helper agrees");
    }

    function _expectTr(uint256 sid, uint256 idx, uint8 outcome, uint256 toAgent, uint256 toFunder, int256 delta) internal {
        vm.expectEmit(true, true, false, true, address(stream));
        emit PulseStreamV3.TrancheSettlementReceipt(sid, idx, outcome, toAgent, toFunder, delta, block.timestamp);
    }

    // ── pass / fail ──────────────────────────────────────────────────────────

    function test_Tranche_Passed_EventStoredHashAndDigest() public {
        (uint256 sid, uint256 tid) = _activeTask(verifier, true);
        _submit(tid, 0);
        _attest(tid, 0, true);
        skip(CHALLENGE);
        _expectTr(sid, 0, PASSED, 3_000_000, 0, 7);
        task.finalize(tid, 0);
        _checkTranche(sid, 0, PASSED, 3_000_000, 0, 7, block.timestamp);
        assertEq(stream.trancheReceiptHash(sid, 1), bytes32(0), "sibling tranche still unresolved");
        assertEq(stream.trancheReceiptOf(sid, 1).timestamp, 0);
    }

    function test_Tranche_Failed_EventStoredHashAndDigest() public {
        (uint256 sid, uint256 tid) = _activeTask(verifier, true);
        _submit(tid, 1);
        _attest(tid, 1, false);
        skip(CHALLENGE);
        _expectTr(sid, 1, FAILED, 0, 3_000_000, -15);
        task.finalize(tid, 1);
        _checkTranche(sid, 1, FAILED, 0, 3_000_000, -15, block.timestamp);
    }

    function test_Tranche_Missed_EventStoredHashAndDigest() public {
        (uint256 sid, uint256 tid) = _activeTask(verifier, true);
        vm.warp(task.getMilestone(tid, 0).submitBy + 1);
        _expectTr(sid, 0, MISSED, 0, 3_000_000, -15);
        task.finalizeMissed(tid, 0);
        _checkTranche(sid, 0, MISSED, 0, 3_000_000, -15, block.timestamp);
        assertEq(_pend(funder), 3_000_000);
    }

    function test_Tranche_ExpiredAppeal_KeepsDistinctOutcomeAndOriginalVerdictAmounts() public {
        (uint256 sid, uint256 tid) = _activeTask(verifier, true);
        _submit(tid, 0);
        _submit(tid, 1);
        _attest(tid, 0, true);
        _attest(tid, 1, false);
        vm.prank(funder);
        task.appeal(tid, 0);
        vm.prank(agent);
        task.appeal(tid, 1);
        skip(APPEAL_WINDOW);

        _expectTr(sid, 0, EXPIRED, 3_000_000, 0, 7); // original verdict passed -> agent paid
        task.resolveExpiredAppeal(tid, 0);
        _expectTr(sid, 1, EXPIRED, 0, 3_000_000, -15); // original verdict failed -> funder refunded
        task.resolveExpiredAppeal(tid, 1);
        _checkTranche(sid, 0, EXPIRED, 3_000_000, 0, 7, block.timestamp);
        _checkTranche(sid, 1, EXPIRED, 0, 3_000_000, -15, block.timestamp);
        assertTrue(stream.trancheReceiptHash(sid, 0) != stream.trancheReceiptHash(sid, 1));
    }

    function test_Tranche_ArbiterResolvedAppealIsRecordedAsPassedOrFailed() public {
        _setArbiter();
        (uint256 sid, uint256 tid) = _activeTask(verifier, true);
        _submit(tid, 0);
        _attest(tid, 0, false);
        vm.prank(funder);
        task.appeal(tid, 0);
        _expectTr(sid, 0, PASSED, 3_000_000, 0, 7);
        vm.prank(arbiter);
        task.resolveAppeal(tid, 0, true);
        _checkTranche(sid, 0, PASSED, 3_000_000, 0, 7, block.timestamp);
    }

    // ── cancelled ────────────────────────────────────────────────────────────

    function test_Tranche_Cancelled_ByReclaimOfAnActiveTaskStream() public {
        (uint256 sid,) = _activeTask(verifier, true);
        skip(1000);
        _expectTr(sid, 0, CANCELLED, 0, 3_000_000, 0);
        _expectTr(sid, 1, CANCELLED, 0, 3_000_000, 0);
        vm.prank(funder);
        stream.triggerReclaim(sid);
        _checkTranche(sid, 0, CANCELLED, 0, 3_000_000, 0, block.timestamp);
        _checkTranche(sid, 1, CANCELLED, 0, 3_000_000, 0, block.timestamp);
        assertEq(stream.settlementReceiptOf(sid).unresolvedTranches, 0);
    }

    function test_Tranche_Reclaim_OverdueIsMissedAndFutureIsCancelled() public {
        (uint256 sid, uint256 tid) = _activeTask(verifier, true);
        vm.warp(task.getMilestone(tid, 0).submitBy + 1); // m0 overdue, m1 still in the future
        vm.prank(funder);
        stream.triggerReclaim(sid);
        _checkTranche(sid, 0, MISSED, 0, 3_000_000, -15, block.timestamp);
        _checkTranche(sid, 1, CANCELLED, 0, 3_000_000, 0, block.timestamp);
        assertEq(stream.totalUnresolvedTranches(), 0);
        assertEq(stream.trancheRefunded(sid), 6_000_000);
    }

    function test_CancelProposal_TaskStream_WritesCoreAndTrancheReceipts() public {
        (uint256 sid,) = _proposeTask(4000, 10_000_000, 2 days, verifier, true, _ms2());
        uint256 t = block.timestamp;
        _expectTr(sid, 0, CANCELLED, 0, 3_000_000, 0);
        _expectTr(sid, 1, CANCELLED, 0, 3_000_000, 0);
        vm.expectEmit(true, false, false, true, address(stream));
        emit PulseStreamV3.StreamSettlementReceipt(sid, uint8(StreamStatus.Cancelled), 0, 10_000_000, 0, 0, 0, t);
        vm.prank(funder);
        stream.cancelProposal(sid);

        PulseReceipts.SettlementReceipt memory r = stream.settlementReceiptOf(sid);
        assertEq(r.outcome, uint8(StreamStatus.Cancelled));
        assertEq(r.agentEarned, 0);
        assertEq(r.funderRefund, 10_000_000, "liveness + both cancelled tranches");
        assertEq(r.unresolvedTranches, 0);
        assertEq(r.timestamp, t);
        assertEq(stream.receiptDigest(r), stream.settlementReceiptHash(sid));
        _checkTranche(sid, 0, CANCELLED, 0, 3_000_000, 0, t);
        _checkTranche(sid, 1, CANCELLED, 0, 3_000_000, 0, t);
        assertEq(_pend(funder), 10_000_000);
        _assertSolvent();
    }

    function test_CancelProposal_ReceiptCannotBeWrittenTwice() public {
        uint256 sid = _propose(TOTAL, DURATION);
        vm.prank(funder);
        stream.cancelProposal(sid);
        bytes32 h = stream.settlementReceiptHash(sid);
        vm.prank(funder);
        vm.expectRevert(PulseStreamV3.WrongStatus.selector);
        stream.cancelProposal(sid);
        assertEq(stream.settlementReceiptHash(sid), h);
        assertEq(_pend(funder), TOTAL);
    }

    // ── independence of later receipts ───────────────────────────────────────

    function test_Tranche_LaterReceiptsNeverOverwriteCoreOrEachOther() public {
        (uint256 sid, uint256 tid) = _activeTask(verifier, true);
        skip(1000);
        vm.prank(funder);
        stream.settleStream(sid);
        PulseReceipts.SettlementReceipt memory core0 = stream.settlementReceiptOf(sid);
        bytes32 coreH = stream.settlementReceiptHash(sid);
        assertEq(core0.unresolvedTranches, 6_000_000);
        assertEq(stream.trancheReceiptHash(sid, 0), bytes32(0));
        assertEq(stream.trancheReceiptHash(sid, 1), bytes32(0));
        vm.expectRevert(PulseStreamV3.InvalidTranche.selector);
        stream.trancheReceiptOf(sid, 2);

        // tranche 0 resolves after the core settlement
        _submit(tid, 0);
        _attest(tid, 0, true);
        skip(CHALLENGE);
        task.finalize(tid, 0);
        bytes32 h0 = stream.trancheReceiptHash(sid, 0);
        assertTrue(h0 != bytes32(0));
        assertEq(stream.settlementReceiptHash(sid), coreH, "core receipt untouched by tranche 0");
        assertEq(stream.trancheReceiptHash(sid, 1), bytes32(0));

        // tranche 1 resolves later still
        vm.warp(task.getMilestone(tid, 1).submitBy + 1);
        task.finalizeMissed(tid, 1);
        bytes32 h1 = stream.trancheReceiptHash(sid, 1);
        assertTrue(h1 != bytes32(0) && h1 != h0);
        assertEq(stream.trancheReceiptHash(sid, 0), h0, "tranche 0 untouched by tranche 1");
        assertEq(stream.settlementReceiptHash(sid), coreH, "core receipt untouched by tranche 1");
        PulseReceipts.SettlementReceipt memory core1 = stream.settlementReceiptOf(sid);
        assertEq(core1.unresolvedTranches, 6_000_000, "point-in-time snapshot");
        assertEq(core1.agentEarned, core0.agentEarned);
        assertEq(core1.funderRefund, core0.funderRefund);
        _checkTranche(sid, 0, PASSED, 3_000_000, 0, 7, stream.trancheReceiptOf(sid, 0).timestamp);
        _checkTranche(sid, 1, MISSED, 0, 3_000_000, -15, block.timestamp);
    }

    function test_Tranche_DuplicateCallbackIsANoOpAndKeepsTheReceipt() public {
        (uint256 sid, uint256 tid) = _activeTask(verifier, true);
        _submit(tid, 0);
        _attest(tid, 0, true);
        skip(CHALLENGE);
        task.finalize(tid, 0);
        bytes32 h0 = stream.trancheReceiptHash(sid, 0);
        uint256 agentPend = _pend(agent);
        uint256 funderPend = _pend(funder);
        skip(1 days);

        vm.startPrank(address(task));
        stream.onMilestoneFinalWithOutcome(tid, 0, false, PulseReceipts.TrancheOutcome.Failed);
        stream.onMilestoneFinal(tid, 0, false);
        vm.stopPrank();

        assertEq(stream.trancheReceiptHash(sid, 0), h0, "first receipt wins");
        assertEq(uint256(stream.trancheReceiptOf(sid, 0).outcome), uint256(PASSED));
        assertEq(_pend(agent), agentPend);
        assertEq(_pend(funder), funderPend);

        vm.prank(stranger);
        vm.expectRevert(PulseStreamV3.InvalidTask.selector);
        stream.onMilestoneFinalWithOutcome(tid, 0, true, PulseReceipts.TrancheOutcome.Passed);
    }

    function test_Tranche_UnknownStreamReverts() public {
        vm.expectRevert(abi.encodeWithSelector(PulseStreamV3.UnknownStream.selector, 9));
        stream.trancheReceiptOf(9, 0);
    }

    function test_Tranche_DigestIsFieldAndChainBound() public {
        (uint256 sid, uint256 tid) = _activeTask(verifier, true);
        vm.warp(task.getMilestone(tid, 0).submitBy + 1);
        task.finalizeMissed(tid, 0);
        PulseReceipts.TrancheReceipt memory r = stream.trancheReceiptOf(sid, 0);
        bytes32 base = stream.streamViews().receiptDigest(r);
        r.toAgent += 1;
        assertTrue(stream.streamViews().receiptDigest(r) != base);
        r.toAgent -= 1;
        r.idx = 1;
        assertTrue(stream.streamViews().receiptDigest(r) != base);
        r.idx = 0;
        r.outcome = PASSED;
        assertTrue(stream.streamViews().receiptDigest(r) != base);
        r.outcome = MISSED;
        assertEq(stream.streamViews().receiptDigest(r), base);
        vm.chainId(999);
        assertTrue(stream.streamViews().receiptDigest(r) != base);
        assertEq(stream.streamViews().receiptDigest(r), _trDigest(r));
    }
}
