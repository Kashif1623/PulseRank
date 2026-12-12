// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Vm} from "forge-std/Vm.sol";
import {PulseV3Base, PulseStreamV3, PulseRegistryV3, StreamParams, StreamStatus, IStreamV3} from "./PulseV3.Base.t.sol";

/// @dev (B) v2.3 parity, part 1: propose / accept / cancel / heartbeat / pause. Mirrors PulseStreamV2.Lifecycle.
contract PulseV3ParityLifecycleTest is PulseV3Base {
    // ── proposeStream ────────────────────────────────────────────────────────

    function test_Propose_HappyPath() public {
        uint256 funderBefore = _bal(funder);
        vm.expectEmit(true, true, true, true, address(stream));
        emit PulseStreamV3.StreamProposed(1, funder, agentId, TOTAL, DURATION, MODE, 10_000, 0);
        uint256 sid = _propose(TOTAL, DURATION);

        assertEq(sid, 1);
        assertEq(stream.nextStreamId(), 2);
        assertEq(funderBefore - _bal(funder), TOTAL);
        assertEq(_bal(address(stream)), TOTAL);

        IStreamV3.Stream memory s = _st(sid);
        assertEq(s.funder, funder);
        assertEq(s.agentId, agentId);
        assertEq(s.totalAmount, TOTAL);
        assertEq(s.durationSecs, DURATION);
        assertEq(s.ratePerSecX18, (TOTAL * 1e18) / DURATION);
        assertEq(s.mode, MODE);
        assertEq(s.livenessTotal, TOTAL);
        assertEq(s.milestoneTotal, 0);
        assertEq(uint256(s.status), uint256(StreamStatus.Proposed));
        assertEq(stream.agentStreams(agentId, 0), sid);
        assertEq(stream.funderStreams(funder, 0), sid);
    }

    function test_Propose_IncrementsIds() public {
        uint256 a = _propose(TOTAL, DURATION);
        uint256 b = _propose(TOTAL, DURATION);
        assertEq(b, a + 1);
    }

    function test_Propose_RevertsUnknownAgent() public {
        StreamParams memory p = _p(TOTAL, DURATION);
        p.agentId = 99;
        vm.prank(funder);
        vm.expectRevert(abi.encodeWithSelector(PulseRegistryV3.UnknownAgent.selector, 99));
        stream.proposeStream(p);
    }

    function test_Propose_RevertsAmountTooLow() public {
        vm.prank(funder);
        vm.expectRevert(PulseStreamV3.AmountTooLow.selector);
        stream.proposeStream(_p(199_999, DURATION));
    }

    function test_Propose_MinAmountAccepted() public {
        uint256 sid = _propose(200_000, DURATION);
        assertEq(_st(sid).totalAmount, 200_000);
    }

    function test_Propose_RevertsInvalidDuration() public {
        vm.prank(funder);
        vm.expectRevert(PulseStreamV3.InvalidDuration.selector);
        stream.proposeStream(_p(TOTAL, 0));
        vm.prank(funder);
        vm.expectRevert(PulseStreamV3.InvalidDuration.selector);
        stream.proposeStream(_p(TOTAL, uint64(365 days + 1)));
    }

    function test_Propose_RevertsInvalidMode() public {
        StreamParams memory p = _p(TOTAL, DURATION);
        p.mode = 0;
        vm.prank(funder);
        vm.expectRevert(PulseStreamV3.InvalidMode.selector);
        stream.proposeStream(p);
        p.mode = 4;
        vm.prank(funder);
        vm.expectRevert(PulseStreamV3.InvalidMode.selector);
        stream.proposeStream(p);
    }

    function test_Propose_RevertsWithoutAllowance() public {
        vm.prank(stranger);
        usdc.approve(address(stream), 0);
        vm.prank(stranger);
        vm.expectRevert();
        stream.proposeStream(_p(TOTAL, DURATION));
    }

    function test_Propose_PlainStreamRequiresFullLiveness() public {
        StreamParams memory p = _p(TOTAL, DURATION);
        p.livenessBps = 9_999;
        vm.prank(funder);
        vm.expectRevert(PulseStreamV3.InvalidBps.selector);
        stream.proposeStream(p);
    }

    function test_Propose_RevertsForDeactivatedAgent() public {
        vm.prank(agent);
        registry.deactivate(agentId);
        vm.prank(funder);
        vm.expectRevert(PulseStreamV3.AgentInactive.selector);
        stream.proposeStream(_p(TOTAL, DURATION));
    }

    // ── acceptStream / cancelProposal ────────────────────────────────────────

    function test_Accept_ActivatesAndInitialisesScore() public {
        uint256 sid = _propose(TOTAL, DURATION);
        assertFalse(score.initialized(agentId));
        skip(50);
        vm.expectEmit(true, true, false, false, address(stream));
        emit PulseStreamV3.StreamActivated(sid, agent, agent, block.timestamp, 300, 600, false);
        vm.prank(agent);
        stream.acceptStream(sid);
        IStreamV3.Stream memory s = _st(sid);
        assertEq(uint256(s.status), uint256(StreamStatus.Active));
        assertEq(s.startTime, block.timestamp);
        assertEq(s.lastHeartbeat, block.timestamp);
        assertEq(s.payout, agent);
        assertEq(s.heartbeatInterval, 300);
        assertEq(s.gracePeriod, 600);
        assertTrue(score.initialized(agentId));
        assertEq(score.scoreOf(agentId), 400);
    }

    function test_Accept_RevertsNotAgent() public {
        uint256 sid = _propose(TOTAL, DURATION);
        vm.prank(funder);
        vm.expectRevert(PulseStreamV3.NotAuthorized.selector);
        stream.acceptStream(sid);
    }

    function test_Accept_RevertsWrongStatus_Cancelled() public {
        uint256 sid = _propose(TOTAL, DURATION);
        vm.prank(funder);
        stream.cancelProposal(sid);
        vm.prank(agent);
        vm.expectRevert(PulseStreamV3.WrongStatus.selector);
        stream.acceptStream(sid);
    }

    function test_Accept_TwiceReverts() public {
        uint256 sid = _activeDefault();
        vm.prank(agent);
        vm.expectRevert(PulseStreamV3.WrongStatus.selector);
        stream.acceptStream(sid);
    }

    function test_Accept_UnknownStreamReverts() public {
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(PulseStreamV3.UnknownStream.selector, 42));
        stream.acceptStream(42);
    }

    function test_Cancel_HappyPath() public {
        uint256 sid = _propose(TOTAL, DURATION);
        vm.expectEmit(true, false, false, false, address(stream));
        emit PulseStreamV3.StreamCancelled(sid);
        vm.prank(funder);
        stream.cancelProposal(sid);
        assertEq(uint256(_st(sid).status), uint256(StreamStatus.Cancelled));
        assertEq(_pend(funder), TOTAL);
    }

    function test_Cancel_RevertsNotFunder() public {
        uint256 sid = _propose(TOTAL, DURATION);
        vm.prank(agent);
        vm.expectRevert(PulseStreamV3.NotAuthorized.selector);
        stream.cancelProposal(sid);
    }

    function test_Cancel_TwiceRevertsAndPaysOnce() public {
        uint256 sid = _propose(TOTAL, DURATION);
        vm.startPrank(funder);
        stream.cancelProposal(sid);
        vm.expectRevert(PulseStreamV3.WrongStatus.selector);
        stream.cancelProposal(sid);
        vm.stopPrank();
        assertEq(_pend(funder), TOTAL);
    }

    function test_Cancel_RevertsWrongStatus_Active() public {
        uint256 sid = _activeDefault();
        vm.prank(funder);
        vm.expectRevert(PulseStreamV3.WrongStatus.selector);
        stream.cancelProposal(sid);
    }

    // ── sendHeartbeat: interval rules ────────────────────────────────────────

    function test_Heartbeat_HappyPath() public {
        uint256 sid = _activeDefault();
        skip(HB_INTERVAL);
        vm.expectEmit(true, false, false, true, address(stream));
        emit PulseStreamV3.HeartbeatSent(sid, block.timestamp, _earned(TOTAL, DURATION, HB_INTERVAL), bytes32("ok"));
        vm.prank(agent);
        stream.sendHeartbeat(sid, bytes32("ok"));
        IStreamV3.Stream memory s = _st(sid);
        assertEq(s.lastHeartbeat, block.timestamp);
        assertEq(s.earnedAmount, (s.ratePerSecX18 * HB_INTERVAL) / 1e18);
    }

    function test_Heartbeat_RevertsNotAgent() public {
        uint256 sid = _activeDefault();
        skip(HB_INTERVAL);
        vm.prank(funder);
        vm.expectRevert(PulseStreamV3.NotAuthorized.selector);
        stream.sendHeartbeat(sid, 0);
    }

    function test_Heartbeat_RevertsWrongStatus_Proposed() public {
        uint256 sid = _propose(TOTAL, DURATION);
        vm.prank(agent);
        vm.expectRevert(PulseStreamV3.WrongStatus.selector);
        stream.sendHeartbeat(sid, 0);
    }

    function test_Heartbeat_RevertsTooEarlyOneSecondBefore() public {
        uint256 sid = _activeDefault();
        skip(HB_INTERVAL - 1);
        vm.prank(agent);
        vm.expectRevert(PulseStreamV3.HeartbeatTooEarly.selector);
        stream.sendHeartbeat(sid, 0);
    }

    function test_Heartbeat_SecondOneNeedsAFullInterval() public {
        uint256 sid = _activeDefault();
        skip(HB_INTERVAL);
        vm.startPrank(agent);
        stream.sendHeartbeat(sid, 0);
        vm.expectRevert(PulseStreamV3.HeartbeatTooEarly.selector);
        stream.sendHeartbeat(sid, 0);
        skip(HB_INTERVAL - 1);
        vm.expectRevert(PulseStreamV3.HeartbeatTooEarly.selector);
        stream.sendHeartbeat(sid, 0);
        skip(1);
        stream.sendHeartbeat(sid, 0);
        vm.stopPrank();
        assertEq(_st(sid).lastHeartbeat, block.timestamp);
    }

    function test_Heartbeat_OperatorMayHeartbeat_RemovedOperatorMayNot() public {
        vm.prank(agent);
        registry.addOperator(agentId, operator);
        uint256 sid = _activeDefault();
        skip(HB_INTERVAL);
        vm.prank(operator);
        stream.sendHeartbeat(sid, 0);
        vm.prank(agent);
        registry.removeOperator(agentId, operator);
        skip(HB_INTERVAL);
        vm.prank(operator);
        vm.expectRevert(PulseStreamV3.NotAuthorized.selector);
        stream.sendHeartbeat(sid, 0);
    }

    // ── late-heartbeat rescue (no timeout check on heartbeat) ────────────────

    function test_LateHeartbeat_RescuesTimedOutStreamUntilReclaimWins() public {
        uint256 sid = _activeDefault();
        _warpTimeout(sid);
        assertTrue(stream.isTimedOut(sid));

        vm.prank(agent);
        stream.sendHeartbeat(sid, 0); // accepted although overdue
        assertFalse(stream.isTimedOut(sid));
        assertEq(uint256(_st(sid).status), uint256(StreamStatus.Active));

        vm.expectRevert(PulseStreamV3.StreamNotTimedOut.selector);
        stream.cancelTimedOutStream(sid);
        assertEq(score.statsOf(agentId).failedStreams, 0);
    }

    function test_LateHeartbeat_ReclaimFirstThenHeartbeatReverts() public {
        uint256 sid = _activeDefault();
        _warpTimeout(sid);
        vm.prank(keeper);
        stream.cancelTimedOutStream(sid);
        vm.prank(agent);
        vm.expectRevert(PulseStreamV3.WrongStatus.selector);
        stream.sendHeartbeat(sid, 0);
    }

    // ── pause / unpause ──────────────────────────────────────────────────────

    function test_Pause_Unpause_HappyPath() public {
        uint256 sid = _activeDefault();
        skip(100);
        vm.expectEmit(true, false, false, true, address(stream));
        emit PulseStreamV3.StreamPaused(sid, block.timestamp);
        vm.prank(funder);
        stream.pauseStream(sid);
        IStreamV3.Stream memory s = _st(sid);
        assertEq(uint256(s.status), uint256(StreamStatus.Paused));
        assertEq(s.pausedAt, block.timestamp);

        skip(500);
        vm.expectEmit(true, false, false, true, address(stream));
        emit PulseStreamV3.StreamUnpaused(sid, 500);
        vm.prank(funder);
        stream.unpauseStream(sid);
        s = _st(sid);
        assertEq(uint256(s.status), uint256(StreamStatus.Active));
        assertEq(s.pausedAt, 0);
        assertEq(s.pausedDuration, 500);
        assertEq(s.lastHeartbeat, block.timestamp);
    }

    function test_Pause_RevertsNotFunder() public {
        uint256 sid = _activeDefault();
        vm.prank(agent);
        vm.expectRevert(PulseStreamV3.NotAuthorized.selector);
        stream.pauseStream(sid);
    }

    function test_Pause_RevertsWrongStatus_Proposed() public {
        uint256 sid = _propose(TOTAL, DURATION);
        vm.prank(funder);
        vm.expectRevert(PulseStreamV3.WrongStatus.selector);
        stream.pauseStream(sid);
    }

    function test_Unpause_RevertsNotFunder() public {
        uint256 sid = _activeDefault();
        vm.prank(funder);
        stream.pauseStream(sid);
        vm.prank(agent);
        vm.expectRevert(PulseStreamV3.NotAuthorized.selector);
        stream.unpauseStream(sid);
    }

    function test_Unpause_RevertsWrongStatus_Active() public {
        uint256 sid = _activeDefault();
        vm.prank(funder);
        vm.expectRevert(PulseStreamV3.WrongStatus.selector);
        stream.unpauseStream(sid);
    }

    function test_Paused_HeartbeatReverts_NoTimeoutWhilePaused() public {
        uint256 sid = _activeDefault();
        vm.prank(funder);
        stream.pauseStream(sid);
        _warpTimeout(sid);
        assertFalse(stream.isTimedOut(sid));
        vm.prank(agent);
        vm.expectRevert(PulseStreamV3.WrongStatus.selector);
        stream.sendHeartbeat(sid, 0);
        vm.prank(keeper);
        vm.expectRevert(PulseStreamV3.WrongStatus.selector);
        stream.cancelTimedOutStream(sid);
    }

    function test_Unpause_ResetsTimeoutClock() public {
        uint256 sid = _activeDefault();
        vm.prank(funder);
        stream.pauseStream(sid);
        skip(5 days);
        vm.prank(funder);
        stream.unpauseStream(sid);
        assertFalse(stream.isTimedOut(sid));
        skip(HB_INTERVAL + GRACE);
        assertFalse(stream.isTimedOut(sid));
        skip(1);
        assertTrue(stream.isTimedOut(sid));
    }

    // ── claimPayout (pull) ───────────────────────────────────────────────────

    function test_Claim_HappyPath() public {
        uint256 sid = _propose(TOTAL, DURATION);
        vm.prank(funder);
        stream.cancelProposal(sid);
        uint256 before = _bal(funder);
        vm.expectEmit(true, false, false, true, address(stream));
        emit PulseStreamV3.PayoutClaimed(funder, TOTAL);
        vm.prank(funder);
        stream.claimPayout();
        assertEq(_bal(funder) - before, TOTAL);
        assertEq(_pend(funder), 0);
        assertEq(_bal(address(stream)), 0);
    }

    function test_Claim_RevertsNoPayoutAndSecondClaim() public {
        vm.prank(stranger);
        vm.expectRevert(PulseStreamV3.NoPayout.selector);
        stream.claimPayout();
        uint256 sid = _propose(TOTAL, DURATION);
        vm.startPrank(funder);
        stream.cancelProposal(sid);
        stream.claimPayout();
        vm.expectRevert(PulseStreamV3.NoPayout.selector);
        stream.claimPayout();
        vm.stopPrank();
    }

    // ── v2-style views ───────────────────────────────────────────────────────

    function test_Views_PartiesAndAliases() public {
        uint256 sid = _propose(TOTAL, DURATION);
        (address f, address a) = stream.getStreamParties(sid);
        assertEq(f, funder);
        assertEq(a, agent);
        assertEq(stream.streams(sid).funder, funder);
        assertEq(stream.streamViews().streams(sid).totalAmount, TOTAL);
        (f, a) = stream.streamViews().getStreamParties(sid);
        assertEq(f, funder);
        assertEq(a, agent);
        vm.expectRevert(abi.encodeWithSelector(PulseStreamV3.UnknownStream.selector, 77));
        stream.getStream(77);
        assertFalse(stream.isTimedOut(77));
        assertFalse(stream.isTimedOut(sid)); // Proposed streams are never timed out
    }
}
