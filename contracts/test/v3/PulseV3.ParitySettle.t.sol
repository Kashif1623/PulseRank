// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Vm} from "forge-std/Vm.sol";
import {PulseV3Base, PulseStreamV3, PulseRegistryV3, StreamParams, StreamStatus, IStreamV3} from "./PulseV3.Base.t.sol";

/// @dev (B) v2.3 parity, part 2: settle / reclaim / timeout / self-stream / modes / payouts.
///      With default policy 1 (penalty 0, bond 0) every payout must equal the V2 expectation
///      for a V2 stream with no treasury configured (funder receives 100% of the unearned part).
contract PulseV3ParitySettleTest is PulseV3Base {
    // ── settleStream (Active only) ───────────────────────────────────────────

    function test_Settle_HalfElapsed_SplitsEarnedAndRefund() public {
        uint256 sid = _activeDefault();
        skip(DURATION / 2);
        vm.prank(funder);
        stream.settleStream(sid);
        IStreamV3.Stream memory s = _st(sid);
        assertEq(uint256(s.status), uint256(StreamStatus.Completed));
        assertEq(s.earnedAmount, _earned(TOTAL, DURATION, DURATION / 2));
        assertEq(_pend(agent), _earned(TOTAL, DURATION, DURATION / 2));
        assertEq(_pend(funder), TOTAL - _earned(TOTAL, DURATION, DURATION / 2));
    }

    function test_Settle_AgentCanSettle() public {
        uint256 sid = _activeDefault();
        skip(DURATION / 4);
        vm.prank(agent);
        stream.settleStream(sid);
        assertEq(uint256(_st(sid).status), uint256(StreamStatus.Completed));
        assertEq(_pend(agent) + _pend(funder), TOTAL);
    }

    function test_Settle_AfterFullDuration_AgentGetsAllButDust() public {
        uint256 sid = _activeDefault();
        skip(uint256(DURATION) * 5);
        vm.prank(funder);
        stream.settleStream(sid);
        assertLe(_pend(agent), TOTAL);
        assertGe(_pend(agent), TOTAL - 1);
        assertEq(_pend(agent) + _pend(funder), TOTAL);
    }

    function test_Settle_ZeroElapsed_FullRefundToFunder() public {
        uint256 sid = _activeDefault();
        vm.prank(funder);
        stream.settleStream(sid);
        assertEq(_pend(agent), 0);
        assertEq(_pend(funder), TOTAL);
    }

    function test_Settle_EmitsStreamCompleted() public {
        uint256 sid = _activeDefault();
        skip(DURATION / 2);
        uint256 e = _earned(TOTAL, DURATION, DURATION / 2);
        vm.expectEmit(true, false, false, true, address(stream));
        emit PulseStreamV3.StreamCompleted(sid, e, TOTAL - e, false);
        vm.prank(funder);
        stream.settleStream(sid);
    }

    function test_Settle_PayoutsClaimable() public {
        uint256 sid = _activeDefault();
        skip(DURATION / 2);
        vm.prank(funder);
        stream.settleStream(sid);
        uint256 before = _bal(agent);
        vm.prank(agent);
        stream.claimPayout();
        assertEq(_bal(agent) - before, _earned(TOTAL, DURATION, DURATION / 2));
    }

    function test_Settle_RevertsNonParticipant() public {
        uint256 sid = _activeDefault();
        vm.prank(stranger);
        vm.expectRevert(PulseStreamV3.NotAuthorized.selector);
        stream.settleStream(sid);
    }

    function test_Settle_TwiceRevertsNoDoubleCredit() public {
        uint256 sid = _activeDefault();
        skip(DURATION / 2);
        vm.prank(funder);
        stream.settleStream(sid);
        uint256 a = _pend(agent);
        uint256 f = _pend(funder);
        vm.prank(funder);
        vm.expectRevert(PulseStreamV3.WrongStatus.selector);
        stream.settleStream(sid);
        vm.prank(agent);
        vm.expectRevert(PulseStreamV3.WrongStatus.selector);
        stream.settleStream(sid);
        assertEq(_pend(agent), a);
        assertEq(_pend(funder), f);
    }

    function test_Settle_RevertsWrongStatus_Proposed() public {
        uint256 sid = _propose(TOTAL, DURATION);
        vm.prank(funder);
        vm.expectRevert(PulseStreamV3.WrongStatus.selector);
        stream.settleStream(sid);
        assertEq(_pend(funder), 0);
        assertEq(_bal(address(stream)), TOTAL);
    }

    function test_Settle_RevertsWrongStatus_Cancelled() public {
        uint256 sid = _propose(TOTAL, DURATION);
        vm.prank(funder);
        stream.cancelProposal(sid);
        vm.prank(funder);
        vm.expectRevert(PulseStreamV3.WrongStatus.selector);
        stream.settleStream(sid);
        assertEq(_pend(funder), TOTAL);
    }

    function test_Settle_RevertsWrongStatus_Reclaimed() public {
        uint256 sid = _activeDefault();
        skip(DURATION / 2);
        vm.prank(funder);
        stream.triggerReclaim(sid);
        vm.prank(agent);
        vm.expectRevert(PulseStreamV3.WrongStatus.selector);
        stream.settleStream(sid);
        assertEq(_pend(agent) + _pend(funder), TOTAL);
    }

    function test_Settle_RevertsWrongStatus_TimedOutReclaimed() public {
        uint256 sid = _activeDefault();
        _warpTimeout(sid);
        stream.cancelTimedOutStream(sid);
        vm.prank(funder);
        vm.expectRevert(PulseStreamV3.WrongStatus.selector);
        stream.settleStream(sid);
    }

    function test_Settle_RevertsWrongStatus_Paused() public {
        uint256 sid = _activeDefault();
        skip(100);
        vm.prank(funder);
        stream.pauseStream(sid);
        vm.prank(funder);
        vm.expectRevert(PulseStreamV3.WrongStatus.selector);
        stream.settleStream(sid);
        vm.prank(agent);
        vm.expectRevert(PulseStreamV3.WrongStatus.selector);
        stream.settleStream(sid);
        assertEq(_pend(agent) + _pend(funder), 0);
    }

    function test_Settle_PausedThenUnpaused_PausedTimeDoesNotAccrue() public {
        uint256 sid = _activeDefault();
        vm.prank(funder);
        stream.pauseStream(sid);
        skip(1000);
        vm.prank(funder);
        stream.unpauseStream(sid);
        skip(DURATION / 2);
        vm.prank(funder);
        stream.settleStream(sid);
        assertEq(_pend(agent), _earned(TOTAL, DURATION, DURATION / 2));
    }

    function test_Settle_UnknownStreamReverts() public {
        vm.prank(funder);
        vm.expectRevert(abi.encodeWithSelector(PulseStreamV3.UnknownStream.selector, 99));
        stream.settleStream(99);
    }

    function test_Settle_AfterSettle_OtherTerminalActionsRevert() public {
        uint256 sid = _activeDefault();
        vm.prank(funder);
        stream.settleStream(sid);
        vm.prank(funder);
        vm.expectRevert(PulseStreamV3.WrongStatus.selector);
        stream.triggerReclaim(sid);
        vm.expectRevert(PulseStreamV3.WrongStatus.selector);
        stream.cancelTimedOutStream(sid);
    }

    function test_Settle_FullDurationStream_RecordsSuccessForFundedAgent() public {
        uint256 sid = _activeDefault(); // 1 USDC, 1h, third-party funded
        skip(DURATION);
        vm.prank(agent);
        stream.settleStream(sid);
        assertEq(score.statsOf(agentId).successfulStreams, 1);
        assertEq(score.scoreOf(agentId), 425);
    }

    function test_Settle_EarlySettle_NoSuccessPoints() public {
        uint256 sid = _activeDefault();
        skip(DURATION - 1);
        vm.prank(agent);
        stream.settleStream(sid);
        assertEq(score.statsOf(agentId).successfulStreams, 0);
        assertEq(score.scoreOf(agentId), 400);
    }

    // ── triggerReclaim ───────────────────────────────────────────────────────

    function test_Reclaim_RevertsForStrangerAndKeeper() public {
        uint256 sid = _activeDefault();
        vm.prank(stranger);
        vm.expectRevert(PulseStreamV3.NotAuthorized.selector);
        stream.triggerReclaim(sid);
        vm.prank(keeper);
        vm.expectRevert(PulseStreamV3.NotAuthorized.selector);
        stream.triggerReclaim(sid);
    }

    function test_Reclaim_FunderAndAgentCanCall() public {
        uint256 a = _activeDefault();
        vm.prank(funder);
        stream.triggerReclaim(a);
        assertEq(uint8(_st(a).status), uint8(StreamStatus.Reclaimed));
        uint256 b = _activeDefault();
        vm.prank(agent);
        stream.triggerReclaim(b);
        assertEq(uint8(_st(b).status), uint8(StreamStatus.Reclaimed));
    }

    function test_Reclaim_EmitsStreamReclaimed() public {
        uint256 sid = _activeDefault();
        vm.expectEmit(true, true, false, true, address(stream));
        emit PulseStreamV3.StreamReclaimed(sid, funder, 0, TOTAL);
        vm.prank(funder);
        stream.triggerReclaim(sid);
    }

    function test_Reclaim_ZeroElapsed_AllToFunder() public {
        uint256 sid = _activeDefault();
        vm.prank(funder);
        stream.triggerReclaim(sid);
        assertEq(_pend(agent), 0);
        assertEq(_pend(funder), TOTAL);
    }

    function test_Reclaim_HalfElapsed_SplitMatchesAccrual() public {
        uint256 sid = _activeDefault();
        skip(DURATION / 2);
        vm.prank(agent);
        stream.triggerReclaim(sid);
        uint256 e = _earned(TOTAL, DURATION, DURATION / 2);
        assertEq(_pend(agent), e);
        assertEq(_pend(funder), TOTAL - e);
        assertApproxEqAbs(_pend(agent), TOTAL / 2, 1);
        // hard reclaim without timeout: no penalty, no score change, no failed stream
        assertEq(score.scoreOf(agentId), 400);
        assertEq(score.statsOf(agentId).failedStreams, 0);
    }

    function test_Reclaim_RevertsWrongStatus_CompletedAndTwice() public {
        uint256 sid = _activeDefault();
        vm.prank(funder);
        stream.settleStream(sid);
        vm.prank(funder);
        vm.expectRevert(PulseStreamV3.WrongStatus.selector);
        stream.triggerReclaim(sid);
        uint256 s2 = _activeDefault();
        vm.startPrank(funder);
        stream.triggerReclaim(s2);
        vm.expectRevert(PulseStreamV3.WrongStatus.selector);
        stream.triggerReclaim(s2);
        vm.stopPrank();
    }

    function test_Reclaim_WorksOnPausedStream() public {
        uint256 sid = _activeDefault();
        skip(600);
        vm.prank(funder);
        stream.pauseStream(sid);
        skip(5000);
        vm.prank(funder);
        stream.triggerReclaim(sid);
        assertEq(uint8(_st(sid).status), uint8(StreamStatus.Reclaimed));
        assertEq(_pend(agent), _earned(TOTAL, DURATION, 600)); // paused time never accrues
        assertEq(_pend(agent) + _pend(funder), TOTAL);
    }

    // ── cancelTimedOutStream (permissionless), penalty 0 ─────────────────────

    function test_Timeout_HappyPath_FunderGetsAllUnearned_NoBounty_NoTreasury() public {
        _setTreasury(treasuryAddr); // treasury set: with penalty 0 it must still receive nothing
        uint256 sid = _activeDefault();
        IStreamV3.Stream memory s0 = _st(sid);
        vm.warp(s0.startTime + DURATION / 2 + TIMEOUT_DELTA);
        uint256 elapsed = block.timestamp - s0.startTime;

        vm.prank(keeper);
        stream.cancelTimedOutStream(sid);

        IStreamV3.Stream memory s1 = _st(sid);
        assertEq(uint8(s1.status), uint8(StreamStatus.Reclaimed));
        uint256 e = _earned(TOTAL, DURATION, elapsed);
        assertEq(s1.earnedAmount, e);
        assertEq(_pend(agent), e);
        assertEq(_pend(funder), TOTAL - e); // 100% of unearned
        assertEq(_pend(keeper), 0); // no bounty at penalty 0
        assertEq(_pend(treasuryAddr), 0);
        assertEq(score.statsOf(agentId).failedStreams, 1);
        assertEq(score.scoreOf(agentId), 300); // -100 for a >= 1 USDC stream
    }

    function test_Timeout_SmallStreamTakesSmallerScoreHit() public {
        uint256 sid = _active(500_000, DURATION);
        _warpTimeout(sid);
        stream.cancelTimedOutStream(sid);
        assertEq(score.scoreOf(agentId), 375); // -25 for < 1 USDC
    }

    function test_Timeout_AnyoneCanCall() public {
        uint256 a = _activeDefault();
        _warpTimeout(a);
        vm.prank(stranger);
        stream.cancelTimedOutStream(a);
        assertEq(uint8(_st(a).status), uint8(StreamStatus.Reclaimed));
        uint256 b = _activeDefault();
        _warpTimeout(b);
        vm.prank(funder);
        stream.cancelTimedOutStream(b);
        assertEq(uint8(_st(b).status), uint8(StreamStatus.Reclaimed));
    }

    function test_Timeout_EmitsStreamTimedOut() public {
        uint256 sid = _activeDefault();
        _warpTimeout(sid);
        uint256 e = _earned(TOTAL, DURATION, block.timestamp - _st(sid).startTime);
        vm.expectEmit(true, true, false, true, address(stream));
        emit PulseStreamV3.StreamTimedOut(sid, keeper, e, 0, 0, 0, TOTAL - e);
        vm.prank(keeper);
        stream.cancelTimedOutStream(sid);
    }

    function test_Timeout_RevertsNotTimedOut_AtDeadlineBoundary() public {
        uint256 sid = _activeDefault();
        vm.prank(keeper);
        vm.expectRevert(PulseStreamV3.StreamNotTimedOut.selector);
        stream.cancelTimedOutStream(sid);
        IStreamV3.Stream memory s = _st(sid);
        vm.warp(s.lastHeartbeat + HB_INTERVAL + GRACE); // exactly the deadline: not yet
        vm.expectRevert(PulseStreamV3.StreamNotTimedOut.selector);
        stream.cancelTimedOutStream(sid);
        vm.warp(block.timestamp + 1);
        stream.cancelTimedOutStream(sid);
    }

    function test_Timeout_RevertsAfterReclaimedCompletedCancelledProposed() public {
        uint256 a = _activeDefault();
        _warpTimeout(a);
        stream.cancelTimedOutStream(a);
        vm.expectRevert(PulseStreamV3.WrongStatus.selector);
        stream.cancelTimedOutStream(a);

        uint256 b = _activeDefault();
        vm.prank(funder);
        stream.settleStream(b);
        _warpTimeout(b);
        vm.expectRevert(PulseStreamV3.WrongStatus.selector);
        stream.cancelTimedOutStream(b);

        uint256 c = _propose(TOTAL, DURATION);
        vm.expectRevert(PulseStreamV3.WrongStatus.selector);
        stream.cancelTimedOutStream(c);
        vm.prank(funder);
        stream.cancelProposal(c);
        vm.expectRevert(PulseStreamV3.WrongStatus.selector);
        stream.cancelTimedOutStream(c);
    }

    function testFuzz_Timeout_Conservation(uint256 total, uint256 extra) public {
        total = bound(total, 200_000, 500_000_000);
        extra = bound(extra, 0, 3 days);
        uint256 sid = _active(total, LONG_DURATION); // R6: must still be running when it times out
        vm.warp(block.timestamp + TIMEOUT_DELTA + extra);
        stream.cancelTimedOutStream(sid);
        assertEq(_pend(agent) + _pend(funder), total);
        assertEq(_pend(keeper), 0);
        assertEq(_pend(agent), _earned(total, LONG_DURATION, TIMEOUT_DELTA + extra));
    }

    function testFuzz_Settle_Conservation(uint256 total, uint256 elapsed) public {
        total = bound(total, 200_000, 500_000_000);
        elapsed = bound(elapsed, 0, 2 days);
        uint256 sid = _active(total, DURATION);
        skip(elapsed);
        vm.prank(funder);
        stream.settleStream(sid);
        assertEq(_pend(agent), _earned(total, DURATION, elapsed));
        assertEq(_pend(agent) + _pend(funder), total);
    }

    // ── self-stream auto-activation ──────────────────────────────────────────

    function test_SelfStream_CreatedActiveWithTimestamps() public {
        vm.warp(1_800_000_000);
        uint256 sid = _selfStream(TOTAL, DURATION);
        IStreamV3.Stream memory s = _st(sid);
        assertEq(uint256(s.status), uint256(StreamStatus.Active));
        assertEq(s.funder, agent);
        assertEq(s.startTime, block.timestamp);
        assertEq(s.lastHeartbeat, block.timestamp);
        assertEq(s.payout, agent);
        assertEq(s.ratePerSecX18, (TOTAL * 1e18) / DURATION);
        assertTrue(stream.selfFunded(sid));
    }

    function test_SelfStream_EscrowsUsdc() public {
        uint256 before = _bal(agent);
        _selfStream(TOTAL, DURATION);
        assertEq(before - _bal(agent), TOTAL);
        assertEq(_bal(address(stream)), TOTAL);
    }

    function test_SelfStream_EmitsProposedThenActivated_InOrder() public {
        vm.recordLogs();
        _selfStream(TOTAL, DURATION);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        int256 proposed = -1;
        int256 activated = -1;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != address(stream)) continue;
            if (logs[i].topics[0] == PulseStreamV3.StreamProposed.selector) proposed = int256(i);
            if (logs[i].topics[0] == PulseStreamV3.StreamActivated.selector) activated = int256(i);
        }
        assertGe(proposed, 0);
        assertGe(activated, 0);
        assertLt(proposed, activated);
    }

    function test_SelfStream_InitialisesScore() public {
        assertFalse(score.initialized(agentId));
        _selfStream(TOTAL, DURATION);
        assertTrue(score.initialized(agentId));
        assertEq(score.scoreOf(agentId), 400);
    }

    function test_SelfStream_AcceptAndCancelRevertWrongStatus() public {
        uint256 sid = _selfStream(TOTAL, DURATION);
        vm.prank(agent);
        vm.expectRevert(PulseStreamV3.WrongStatus.selector);
        stream.acceptStream(sid);
        vm.prank(agent);
        vm.expectRevert(PulseStreamV3.WrongStatus.selector);
        stream.cancelProposal(sid);
    }

    function test_SelfStream_HeartbeatAndSettleReturnEverythingToAgent() public {
        uint256 sid = _selfStream(TOTAL, DURATION);
        skip(HB_INTERVAL);
        vm.prank(agent);
        stream.sendHeartbeat(sid, 0);
        skip(DURATION);
        vm.prank(agent);
        stream.settleStream(sid);
        assertEq(_pend(agent), TOTAL);
    }

    function test_SelfStream_UnregisteredAgentStillReverts() public {
        StreamParams memory p = _p(TOTAL, DURATION);
        p.agentId = 123;
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(PulseRegistryV3.UnknownAgent.selector, 123));
        stream.proposeStream(p);
    }

    function test_NonSelfStream_StartsProposed() public {
        uint256 sid = _propose(TOTAL, DURATION);
        IStreamV3.Stream memory s = _st(sid);
        assertEq(uint256(s.status), uint256(StreamStatus.Proposed));
        assertEq(s.startTime, 0);
        assertEq(s.lastHeartbeat, 0);
        assertFalse(score.initialized(agentId));
        assertFalse(stream.selfFunded(sid));
    }

    function test_SelfStream_OperatorFundedIsAlsoSelf() public {
        vm.prank(agent);
        registry.addOperator(agentId, operator);
        usdc.mint(operator, TOTAL);
        vm.startPrank(operator);
        usdc.approve(address(stream), TOTAL);
        uint256 sid = stream.proposeStream(_p(TOTAL, DURATION));
        vm.stopPrank();
        assertEq(uint256(_st(sid).status), uint256(StreamStatus.Active));
        assertTrue(stream.selfFunded(sid));
    }

    // ── three heartbeat modes ────────────────────────────────────────────────

    function _modeStream(uint8 mode) internal returns (uint256 sid) {
        return _modeStreamFor(mode, DURATION);
    }

    function _modeStreamFor(uint8 mode, uint64 dur) internal returns (uint256 sid) {
        StreamParams memory p = _p(TOTAL, dur);
        p.mode = mode;
        vm.prank(funder);
        sid = stream.proposeStream(p);
        vm.prank(agent);
        stream.acceptStream(sid);
    }

    function test_Modes_SnapshotAtAccept() public {
        uint256[3] memory hb = [uint256(300), 1800, 3600];
        uint256[3] memory gr = [uint256(600), 1800, 7200];
        for (uint8 m = 1; m <= 3; ++m) {
            uint256 sid = _modeStream(m);
            IStreamV3.Stream memory s = _st(sid);
            assertEq(s.mode, m);
            assertEq(s.heartbeatInterval, hb[m - 1]);
            assertEq(s.gracePeriod, gr[m - 1]);
        }
    }

    function test_Modes_HeartbeatIntervalAndTimeoutBoundaries() public {
        uint256[3] memory hb = [uint256(300), 1800, 3600];
        uint256[3] memory gr = [uint256(600), 1800, 7200];
        for (uint8 m = 1; m <= 3; ++m) {
            uint256 sid = _modeStreamFor(m, LONG_DURATION); // R6: timeout only applies while the stream runs
            uint256 t0 = block.timestamp;
            vm.warp(t0 + hb[m - 1] - 1);
            vm.prank(agent);
            vm.expectRevert(PulseStreamV3.HeartbeatTooEarly.selector);
            stream.sendHeartbeat(sid, 0);
            uint256 t1 = t0 + hb[m - 1];
            vm.warp(t1);
            vm.prank(agent);
            stream.sendHeartbeat(sid, 0);
            // timeout is measured from the last heartbeat (explicit times: via_ir caches block.timestamp)
            vm.warp(t1 + hb[m - 1] + gr[m - 1]);
            assertFalse(stream.isTimedOut(sid));
            vm.warp(t1 + hb[m - 1] + gr[m - 1] + 1);
            assertTrue(stream.isTimedOut(sid));
            vm.warp(t1 + hb[m - 1] + gr[m - 1] + 2); // next iteration starts later
        }
    }

    function test_Modes_ConfigChangeIsTimelockedAndNeverTouchesRunningStreams() public {
        uint256 sid = _modeStream(1);
        vm.prank(owner);
        stream.proposeModeConfig(1, 900, 900);
        vm.prank(owner);
        vm.expectRevert(PulseStreamV3.TimelockNotExpired.selector);
        stream.commitModeConfig(1);
        vm.warp(block.timestamp + ADMIN_DELAY);
        vm.prank(owner);
        stream.commitModeConfig(1);
        (uint256 hb, uint256 gr) = stream.getModeConfig(1);
        assertEq(hb, 900);
        assertEq(gr, 900);
        // running stream keeps its snapshot; new stream gets the new numbers
        assertEq(_st(sid).heartbeatInterval, 300);
        assertEq(_st(sid).gracePeriod, 600);
        uint256 sid2 = _modeStream(1);
        assertEq(_st(sid2).heartbeatInterval, 900);
        assertEq(_st(sid2).gracePeriod, 900);
    }

    function test_Modes_ConfigBoundsAndAccess() public {
        vm.startPrank(owner);
        vm.expectRevert(PulseStreamV3.InvalidMode.selector);
        stream.proposeModeConfig(0, 300, 300);
        vm.expectRevert(PulseStreamV3.InvalidMode.selector);
        stream.proposeModeConfig(4, 300, 300);
        vm.expectRevert(PulseStreamV3.InvalidMode.selector);
        stream.proposeModeConfig(1, 299, 300);
        vm.expectRevert(PulseStreamV3.InvalidMode.selector);
        stream.proposeModeConfig(1, 3601, 300);
        vm.expectRevert(PulseStreamV3.InvalidMode.selector);
        stream.proposeModeConfig(1, 300, 299);
        vm.expectRevert(PulseStreamV3.InvalidMode.selector);
        stream.proposeModeConfig(1, 300, 7201);
        vm.expectRevert(PulseStreamV3.NoProposal.selector);
        stream.commitModeConfig(2);
        vm.stopPrank();
        vm.prank(stranger);
        vm.expectRevert();
        stream.proposeModeConfig(1, 300, 300);
    }

    // ── treasury timelock (v2.3 parity) ──────────────────────────────────────

    function test_Treasury_ProposeCommitTimelock() public {
        vm.prank(owner);
        stream.proposeTreasury(treasuryAddr);
        assertEq(stream.pendingTreasuryEffectiveAt(), block.timestamp + ADMIN_DELAY);
        assertEq(stream.streamViews().pendingTreasuryEffectiveAt(), block.timestamp + ADMIN_DELAY);
        vm.prank(owner);
        vm.expectRevert(PulseStreamV3.TimelockNotExpired.selector);
        stream.commitTreasury();
        vm.warp(block.timestamp + ADMIN_DELAY);
        vm.prank(owner);
        stream.commitTreasury();
        assertEq(stream.treasury(), treasuryAddr);
        vm.prank(owner);
        vm.expectRevert(PulseStreamV3.NoProposal.selector);
        stream.commitTreasury();
    }

    function test_Treasury_ZeroAndNonOwnerRevert() public {
        vm.prank(owner);
        vm.expectRevert(PulseStreamV3.ZeroAddress.selector);
        stream.proposeTreasury(address(0));
        vm.prank(stranger);
        vm.expectRevert();
        stream.proposeTreasury(treasuryAddr);
    }

    // ── dispute contract hook (v2.3 parity) ──────────────────────────────────

    function test_Dispute_CallbackFromCurrentSlotEmitsOnly() public {
        uint256 sid = _activeDefault();
        uint256 bal = _bal(address(stream));
        vm.expectEmit(true, false, false, true, address(stream));
        emit PulseStreamV3.DisputeCallbackExecuted(7, true);
        disputeStub.fire(stream, 7, true);
        // event-only: no escrow or score change
        assertEq(_bal(address(stream)), bal);
        assertEq(uint8(_st(sid).status), uint8(StreamStatus.Active));
        // stream-aware variant authorises against the stream's snapshotted module
        vm.expectEmit(true, false, false, true, address(stream));
        emit PulseStreamV3.DisputeCallbackExecuted(8, false);
        disputeStub.fireFor(stream, sid, 8, false);
    }

    function test_Dispute_CallbackFromStrangerReverts() public {
        uint256 sid = _activeDefault();
        vm.prank(stranger);
        vm.expectRevert(PulseStreamV3.NotAuthorized.selector);
        stream.resolveDisputeCallback(1, true);
        vm.prank(stranger);
        vm.expectRevert(PulseStreamV3.NotAuthorized.selector);
        stream.resolveDisputeCallback(sid, 1, true);
    }

    // ── pull payouts: exact credit/claim semantics ───────────────────────────

    function test_Payouts_ClaimPaysOnlyCallerAndOnlyOnce() public {
        uint256 sid = _activeDefault();
        skip(DURATION / 2);
        vm.prank(funder);
        stream.settleStream(sid);
        uint256 e = _earned(TOTAL, DURATION, DURATION / 2);
        uint256 funderBefore = _bal(funder);
        uint256 agentBefore = _bal(agent);
        vm.prank(agent);
        stream.claimPayout();
        assertEq(_bal(agent) - agentBefore, e);
        assertEq(_bal(funder), funderBefore); // funder untouched by the agent's claim
        assertEq(_pend(funder), TOTAL - e);
        vm.prank(agent);
        vm.expectRevert(PulseStreamV3.NoPayout.selector);
        stream.claimPayout();
        vm.prank(funder);
        stream.claimPayout();
        assertEq(_bal(funder) - funderBefore, TOTAL - e);
        assertEq(_bal(address(stream)), 0);
    }
}
