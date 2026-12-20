// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {PulseV3Base, PulseStreamV3, PulsePolicy, StreamParams, StreamStatus, IStreamV3} from "./PulseV3.Base.t.sol";

/// @dev (C) R1/R2 economics: penalty, bond-first slashing, keeper bounty / fixed fee, settlement of bonds.
contract PulseV3EconomicsTest is PulseV3Base {
    uint256 internal constant BIG = 10_000_000; // 10 USDC, 1h stream

    struct Nums {
        uint256 earned;
        uint256 unearned;
        uint256 penalty;
        uint256 bounty;
    }

    function _nums(uint256 total, uint16 penBps, uint16 bountyBps) internal pure returns (Nums memory n) {
        n.earned = _earned(total, DURATION, TIMEOUT_DELTA);
        n.unearned = total - n.earned;
        n.penalty = (n.unearned * penBps) / 10_000;
        n.bounty = (n.penalty * bountyBps) / 10_000;
    }

    function _timeout(uint256 sid) internal {
        _warpTimeout(sid);
        vm.prank(keeper);
        stream.cancelTimedOutStream(sid);
    }

    function _assertSolvent() internal view {
        assertEq(_bal(address(stream)), stream.accountedBalance());
        assertEq(stream.accountedBalance(), stream.streamViews().accountedBalance());
    }

    // ── penalty 0 / bond 0 (launch defaults) ─────────────────────────────────

    function test_Defaults_FunderGets100PercentOfUnearned_NoKeeperBounty() public {
        _setTreasury(treasuryAddr);
        uint256 sid = _active(BIG, DURATION);
        _timeout(sid);
        Nums memory n = _nums(BIG, 0, 4000);
        assertEq(_pend(agent), n.earned);
        assertEq(_pend(funder), n.unearned);
        assertEq(_pend(keeper), 0);
        assertEq(_pend(treasuryAddr), 0);
        _assertSolvent();
    }

    function test_Defaults_NoBondPulledAtAccept() public {
        uint256 before = _bal(agent);
        uint256 sid = _active(BIG, DURATION);
        assertEq(_bal(agent), before);
        assertEq(stream.totalBondEscrow(), 0);
        assertEq(_st(sid).agentBond, 0);
    }

    // ── penalty > 0, bond = 0 ────────────────────────────────────────────────

    function test_Penalty_WithTreasury_SplitsBountyAndTreasury() public {
        _setPolicy(_newPolicy(500, 4000, 0, 0, 0));
        _setTreasury(treasuryAddr);
        uint256 sid = _active(BIG, DURATION);
        assertEq(_st(sid).penaltyBps, 500);
        _timeout(sid);
        Nums memory n = _nums(BIG, 500, 4000);
        assertGt(n.penalty, 0);
        assertEq(_pend(agent), n.earned);
        assertEq(_pend(funder), n.unearned - n.penalty);
        assertEq(_pend(keeper), n.bounty);
        assertEq(_pend(treasuryAddr), n.penalty - n.bounty);
        assertEq(n.earned + n.unearned - n.penalty + n.bounty + n.penalty - n.bounty, BIG);
        _assertSolvent();
    }

    function test_Penalty_WithoutTreasury_RemainderFoldsBackToFunder() public {
        _setPolicy(_newPolicy(500, 4000, 0, 0, 0));
        uint256 sid = _active(BIG, DURATION);
        _timeout(sid);
        Nums memory n = _nums(BIG, 500, 4000);
        assertEq(_pend(keeper), n.bounty);
        assertEq(_pend(funder), n.unearned - n.bounty); // only the bounty leaves the funder
        assertEq(_pend(agent), n.earned);
        _assertSolvent();
    }

    function test_Penalty_ReflectedInEventsAndSettlementReceipt() public {
        _setPolicy(_newPolicy(500, 4000, 0, 0, 0));
        _setTreasury(treasuryAddr);
        uint256 sid = _active(BIG, DURATION);
        _warpTimeout(sid);
        Nums memory n = _nums(BIG, 500, 4000);
        vm.expectEmit(true, true, false, true, address(stream));
        emit PulseStreamV3.StreamTimedOut(sid, keeper, n.earned, n.penalty, 0, n.bounty, n.unearned - n.penalty);
        vm.prank(keeper);
        stream.cancelTimedOutStream(sid);
        assertEq(stream.settlementReceiptOf(sid).penalty, n.penalty);
    }

    /// @dev R6 (intended difference from v2.3): a fully accrued stream cannot be timed out any more, so there is
    ///      no keeper penalty path and no score loss; anyone may settle it and the agent receives everything.
    function test_Penalty_FullyEarnedStreamHasNothingToPenalise() public {
        _setPolicy(_newPolicy(1000, 5000, 0, 0, 0));
        uint256 sid = _active(BIG, DURATION);
        vm.warp(block.timestamp + DURATION + 1 days); // agent never heartbeats; stream fully accrued
        vm.prank(keeper);
        vm.expectRevert(PulseStreamV3.StreamNotTimedOut.selector);
        stream.cancelTimedOutStream(sid);
        vm.prank(keeper); // anyone may settle a fully elapsed stream
        stream.settleStream(sid);
        assertEq(_pend(keeper), 0);
        assertApproxEqAbs(_pend(agent), BIG, 1);
        assertEq(_pend(agent) + _pend(funder), BIG);
    }

    function test_Penalty_ZeroPolicyAgainAfterNonZero() public {
        _setPolicy(_newPolicy(500, 4000, 0, 0, 0));
        _setPolicy(_newPolicy(0, 4000, 0, 0, 0)); // back to zero for new streams
        uint256 sid = _active(BIG, DURATION);
        assertEq(_st(sid).policyId, 3);
        _timeout(sid);
        assertEq(_pend(keeper), 0);
        assertEq(_pend(funder), _nums(BIG, 0, 4000).unearned);
    }

    // ── bond: slashed first ──────────────────────────────────────────────────

    function test_Bond_PulledFromAcceptingAgent_ReturnedAtSettle() public {
        _setPolicy(_newPolicy(500, 4000, 0, 1_000_000, 0));
        uint256 sid = _propose(BIG, DURATION);
        uint256 before = _bal(agent);
        vm.prank(agent);
        stream.acceptStream(sid);
        assertEq(before - _bal(agent), 1_000_000);
        assertEq(stream.totalBondEscrow(), 1_000_000);
        assertEq(_st(sid).agentBond, 1_000_000);
        _assertSolvent();

        skip(DURATION);
        vm.prank(agent);
        stream.settleStream(sid);
        assertEq(stream.totalBondEscrow(), 0);
        assertApproxEqAbs(_pend(agent), BIG + 1_000_000, 1); // earned + bond back
        assertEq(_pend(agent) + _pend(funder), BIG + 1_000_000);
        _assertSolvent();
    }

    function test_Bond_PenaltySmallerThanBond_AllPaidFromBond() public {
        _setPolicy(_newPolicy(500, 4000, 0, 1_000_000, 0));
        _setTreasury(treasuryAddr);
        uint256 sid = _active(BIG, DURATION);
        _warpTimeout(sid);
        Nums memory n = _nums(BIG, 500, 4000);
        assertLt(n.penalty, 1_000_000);
        vm.expectEmit(true, true, false, true, address(stream));
        emit PulseStreamV3.StreamTimedOut(sid, keeper, n.earned, n.penalty, n.penalty, n.bounty, n.unearned);
        vm.prank(keeper);
        stream.cancelTimedOutStream(sid);
        assertEq(_pend(funder), n.unearned); // funder untouched by the penalty
        assertEq(_pend(agent), n.earned + 1_000_000 - n.penalty); // surplus bond comes back
        assertEq(_pend(keeper), n.bounty);
        assertEq(_pend(treasuryAddr), n.penalty - n.bounty);
        assertEq(stream.totalBondEscrow(), 0);
        _assertSolvent();
    }

    function test_Bond_PenaltyLargerThanBond_BondFirstThenFunderRefund() public {
        _setPolicy(_newPolicy(1000, 4000, 0, 100_000, 0));
        _setTreasury(treasuryAddr);
        uint256 sid = _active(BIG, DURATION);
        _warpTimeout(sid);
        Nums memory n = _nums(BIG, 1000, 4000);
        assertGt(n.penalty, 100_000);
        vm.prank(keeper);
        stream.cancelTimedOutStream(sid);
        assertEq(_pend(agent), n.earned); // bond fully consumed, nothing back
        assertEq(_pend(funder), n.unearned - (n.penalty - 100_000));
        assertEq(_pend(keeper), n.bounty);
        assertEq(_pend(treasuryAddr), n.penalty - n.bounty);
        _assertSolvent();
    }

    function test_Bond_NoTreasury_SlashedBondShareFlowsToFunder() public {
        _setPolicy(_newPolicy(500, 4000, 0, 1_000_000, 0));
        uint256 sid = _active(BIG, DURATION);
        _timeout(sid);
        Nums memory n = _nums(BIG, 500, 4000);
        assertEq(_pend(funder), n.unearned + n.penalty - n.bounty);
        assertEq(_pend(agent), n.earned + 1_000_000 - n.penalty);
        assertEq(_pend(keeper), n.bounty);
        _assertSolvent();
    }

    function test_Bond_ReturnedOnTriggerReclaimWithoutSlash() public {
        _setPolicy(_newPolicy(500, 4000, 0, 1_000_000, 0));
        uint256 sid = _active(BIG, DURATION);
        vm.prank(funder);
        stream.triggerReclaim(sid);
        assertEq(_pend(agent), 1_000_000);
        assertEq(_pend(funder), BIG);
        assertEq(_pend(keeper), 0);
        assertEq(stream.totalBondEscrow(), 0);
        _assertSolvent();
    }

    function test_Bond_BpsFloor_RequestedAboveFloorWins_BelowFloorIsRaised() public {
        _setPolicy(_newPolicy(0, 4000, 0, 100_000, 1000)); // max(100k, 10% of total)
        uint256 a = _propose(BIG, DURATION);
        assertEq(_st(a).agentBond, 1_000_000);
        StreamParams memory p = _p(BIG, DURATION);
        p.agentBond = 3_000_000; // funder-requested above floor
        vm.prank(funder);
        uint256 b = stream.proposeStream(p);
        assertEq(_st(b).agentBond, 3_000_000);
        p.agentBond = 5; // below floor: raised to floor
        vm.prank(funder);
        uint256 c = stream.proposeStream(p);
        assertEq(_st(c).agentBond, 1_000_000);
        StreamParams memory small = _p(200_000, DURATION);
        vm.prank(funder);
        uint256 d = stream.proposeStream(small);
        assertEq(_st(d).agentBond, 100_000); // bondMinAmount dominates for tiny streams
    }

    function test_Bond_FunderRequestedBondEvenWhenPolicyBondIsZero() public {
        StreamParams memory p = _p(BIG, DURATION);
        p.agentBond = 500_000;
        vm.prank(funder);
        uint256 sid = stream.proposeStream(p);
        uint256 before = _bal(agent);
        vm.prank(agent);
        stream.acceptStream(sid);
        assertEq(before - _bal(agent), 500_000);
        assertEq(stream.totalBondEscrow(), 500_000);
    }

    function test_Bond_AcceptWithoutFundsReverts() public {
        _setPolicy(_newPolicy(0, 4000, 0, 1_000_000, 0));
        uint256 sid = _propose(BIG, DURATION);
        vm.prank(agent);
        usdc.approve(address(stream), 0);
        vm.prank(agent);
        vm.expectRevert();
        stream.acceptStream(sid);
        assertEq(uint256(_st(sid).status), uint256(StreamStatus.Proposed));
    }

    function test_Bond_SelfStreamPullsBondFromFunderAtProposal() public {
        _setPolicy(_newPolicy(500, 4000, 0, 1_000_000, 0));
        uint256 before = _bal(agent);
        uint256 sid = _selfStream(BIG, DURATION);
        assertEq(before - _bal(agent), BIG + 1_000_000);
        assertEq(stream.totalBondEscrow(), 1_000_000);
        skip(DURATION);
        vm.prank(agent);
        stream.settleStream(sid);
        assertEq(_pend(agent), BIG + 1_000_000);
    }

    function test_Bond_CancelProposalNeverTouchedBond() public {
        _setPolicy(_newPolicy(500, 4000, 0, 1_000_000, 0));
        uint256 sid = _propose(BIG, DURATION);
        vm.prank(funder);
        stream.cancelProposal(sid);
        assertEq(_pend(funder), BIG);
        assertEq(stream.totalBondEscrow(), 0);
        _assertSolvent();
    }

    // ── fixed keeper fee ─────────────────────────────────────────────────────

    function test_FixedFee_PaidToKeeperFromFunderRefund_PenaltyZero() public {
        _setPolicy(_newPolicy(0, 4000, 50_000, 0, 0));
        uint256 sid = _active(BIG, DURATION);
        _timeout(sid);
        Nums memory n = _nums(BIG, 0, 4000);
        assertEq(_pend(keeper), 50_000);
        assertEq(_pend(funder), n.unearned - 50_000);
        assertEq(_pend(agent), n.earned); // never from earned funds
        _assertSolvent();
    }

    function test_FixedFee_CappedByRefund() public {
        _setPolicy(_newPolicy(0, 4000, 1_000_000, 0, 0));
        uint256 sid = _active(200_000, DURATION);
        _timeout(sid);
        uint256 e = _earned(200_000, DURATION, TIMEOUT_DELTA);
        assertEq(_pend(agent), e);
        assertEq(_pend(keeper), 200_000 - e); // cannot exceed the unearned part
        assertEq(_pend(funder), 0);
        _assertSolvent();
    }

    function test_FixedFee_NotChargedOnTriggerReclaimOrSettle() public {
        _setPolicy(_newPolicy(500, 4000, 50_000, 0, 0));
        uint256 a = _active(BIG, DURATION);
        vm.prank(funder);
        stream.triggerReclaim(a);
        assertEq(_pend(keeper), 0);
        assertEq(_pend(funder), BIG);
    }

    // ── fuzz: every combination conserves funds ──────────────────────────────

    function testFuzz_TimeoutPolicyConservation(
        uint256 total, uint16 penBps, uint16 bountyBps, uint256 fee, uint256 bondMin, uint256 extra, bool withTreasury
    ) public {
        total = bound(total, 200_000, 100_000_000);
        penBps = uint16(bound(penBps, 0, 1000));
        bountyBps = uint16(bound(bountyBps, 0, 5000));
        fee = bound(fee, 0, 1_000_000);
        bondMin = bound(bondMin, 0, 5_000_000);
        extra = bound(extra, 0, 3 days);
        _setPolicy(_newPolicy(penBps, bountyBps, fee, bondMin, 0));
        if (withTreasury) _setTreasury(treasuryAddr);
        uint256 sid = _active(total, LONG_DURATION); // R6: must still be running when it times out
        vm.warp(block.timestamp + TIMEOUT_DELTA + extra);
        vm.prank(keeper);
        stream.cancelTimedOutStream(sid);

        uint256 sum = _pend(agent) + _pend(funder) + _pend(keeper) + _pend(treasuryAddr);
        assertEq(sum, total + bondMin);
        assertGe(_pend(agent), _earned(total, LONG_DURATION, TIMEOUT_DELTA + extra)); // agent never below earned
        assertEq(stream.totalBondEscrow(), 0);
        assertEq(stream.totalLivenessEscrow(), 0);
        if (!withTreasury) assertEq(_pend(treasuryAddr), 0);
        _assertSolvent();
    }
}
