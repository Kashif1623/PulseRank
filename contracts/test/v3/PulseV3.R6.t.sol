// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Vm} from "forge-std/Vm.sol";
import {PulseV3Base} from "./PulseV3.Base.t.sol";
import {PulseStreamV3} from "../../v3/PulseStreamV3.sol";
import {PulseStreamViews} from "../../v3/PulseStreamViews.sol";
import {StreamStatus} from "../../v3/IPulseV3.sol";

/// @dev R6: initial heartbeat at activation, heartbeat clock that stops at the stream's end,
///      permissionless settlement of fully elapsed streams, and the live agent status views.
contract PulseV3R6Test is PulseV3Base {
    PulseStreamViews internal views_;

    bytes32 internal constant MARKER = keccak256("pulserank.heartbeat.initial");
    bytes32 internal constant HB_TOPIC = keccak256("HeartbeatSent(uint256,uint256,uint256,bytes32)");
    uint256 internal constant BIG = 10_000_000; // 10 USDC: keeps >= 1 USDC unearned for score points

    function setUp() public override {
        super.setUp();
        views_ = PulseStreamViews(address(stream.streamViews()));
    }

    // ── helpers ──────────────────────────────────────────────────────────────

    /// @return n number of HeartbeatSent logs for the stream; first/last statusHash seen.
    function _hb(Vm.Log[] memory logs, uint256 sid) internal view returns (uint256 n, bytes32 firstHash, bytes32 lastHash, uint256 lastTs) {
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != address(stream) || logs[i].topics[0] != HB_TOPIC || logs[i].topics[1] != bytes32(sid)) continue;
            (uint256 ts,, bytes32 h) = abi.decode(logs[i].data, (uint256, uint256, bytes32));
            if (n == 0) firstHash = h;
            lastHash = h;
            lastTs = ts;
            n++;
        }
    }

    // ── initial heartbeat ────────────────────────────────────────────────────

    function test_FunderOnlyPropose_RecordsNoHeartbeat_AgentAccept_RecordsInitialOne() public {
        vm.recordLogs();
        uint256 sid = _propose(BIG, DURATION);
        (uint256 n,,,) = _hb(vm.getRecordedLogs(), sid);
        assertEq(n, 0, "a funder-only proposal is not proof of life");
        assertEq(uint256(_st(sid).status), uint256(StreamStatus.Proposed));

        vm.recordLogs();
        vm.prank(agent);
        stream.acceptStream(sid);
        (uint256 n2, bytes32 first,, uint256 ts) = _hb(vm.getRecordedLogs(), sid);
        assertEq(n2, 1);
        assertEq(first, MARKER);
        assertEq(ts, block.timestamp);
        assertEq(_st(sid).lastHeartbeat, block.timestamp);
        assertEq(score.scoreOf(agentId), 400, "the initial heartbeat earns no score point");
    }

    function test_OperatorAccept_AlsoCountsAsInitialHeartbeat() public {
        vm.prank(agent);
        registry.addOperator(agentId, operator);
        uint256 sid = _propose(BIG, DURATION);
        vm.recordLogs();
        vm.prank(operator);
        stream.acceptStream(sid);
        (uint256 n, bytes32 first,,) = _hb(vm.getRecordedLogs(), sid);
        assertEq(n, 1);
        assertEq(first, MARKER);
    }

    function test_SelfStreamPropose_RecordsInitialHeartbeat() public {
        vm.recordLogs();
        uint256 sid = _selfStream(BIG, DURATION);
        (uint256 n, bytes32 first,,) = _hb(vm.getRecordedLogs(), sid);
        assertEq(uint256(_st(sid).status), uint256(StreamStatus.Active));
        assertEq(n, 1);
        assertEq(first, MARKER);
    }

    function test_RegularHeartbeatAfterInitial_StillScoresAndKeepsInterval() public {
        uint256 sid = _active(BIG, DURATION);
        vm.prank(agent);
        vm.expectRevert(PulseStreamV3.HeartbeatTooEarly.selector);
        stream.sendHeartbeat(sid, bytes32("x"));
        skip(HB_INTERVAL);
        vm.recordLogs();
        vm.prank(agent);
        stream.sendHeartbeat(sid, bytes32("x"));
        (uint256 n, bytes32 first,,) = _hb(vm.getRecordedLogs(), sid);
        assertEq(n, 1);
        assertEq(first, bytes32("x"), "a regular heartbeat keeps its own status hash");
        assertEq(score.scoreOf(agentId), 401);
    }

    /// @dev Review fix: a funder that is the agent's payout address pays itself, so it earns no score point.
    function test_PayoutAddressFundingEarnsNoScorePoint() public {
        vm.prank(agent);
        registry.proposePayout(agentId, funder);
        skip(PAYOUT_DELAY + 1);
        vm.prank(agent);
        registry.commitPayout(agentId);
        uint256 sid = _active(BIG, DURATION);
        assertEq(stream.getStream(sid).payout, funder, "the stream pays out to the funder itself");
        skip(HB_INTERVAL);
        vm.prank(agent);
        stream.sendHeartbeat(sid, bytes32("x"));
        assertEq(score.scoreOf(agentId), 400, "self-dealing through the payout address earns nothing");
    }

    function test_AcceptCancelLoopsCannotFarmScore() public {
        for (uint256 i; i < 3; ++i) {
            uint256 sid = _active(BIG, DURATION);
            vm.prank(funder);
            stream.triggerReclaim(sid);
        }
        assertEq(score.scoreOf(agentId), 400);
    }

    function test_MarkerMatchesViews() public view {
        assertEq(views_.initialHeartbeatMarker(), MARKER);
    }

    // ── short streams (the "1 minute" limit) ─────────────────────────────────

    function test_ShortStream60s_ShowsOneHeartbeat_NoTimeoutAfterEnd_AnyoneSettles() public {
        vm.recordLogs();
        uint256 sid = _active(TOTAL, 60);
        (uint256 n, bytes32 first,,) = _hb(vm.getRecordedLogs(), sid);
        assertEq(n, 1);
        assertEq(first, MARKER);

        skip(60);
        vm.prank(agent);
        vm.expectRevert(PulseStreamV3.WrongStatus.selector); // finished stream: no more heartbeats (no post-end farming)
        stream.sendHeartbeat(sid, 0);

        skip(TIMEOUT_DELTA + 1 days);
        assertFalse(stream.isTimedOut(sid), "a finished stream is never timed out");
        vm.prank(keeper);
        vm.expectRevert(PulseStreamV3.StreamNotTimedOut.selector);
        stream.cancelTimedOutStream(sid);

        vm.prank(stranger); // fully elapsed: settlement is permissionless
        stream.settleStream(sid);
        assertEq(_pend(agent) + _pend(funder), TOTAL);
        assertApproxEqAbs(_pend(agent), TOTAL, 1);
        assertEq(score.scoreOf(agentId), 400, "no timeout loss and no success bonus for a short stream");
        assertEq(uint256(_st(sid).status), uint256(StreamStatus.Completed));
    }

    function test_Settle_StrangerBeforeEndReverts_AfterEndWorks_SecondSettleReverts() public {
        uint256 sid = _active(TOTAL, DURATION);
        skip(DURATION - 1);
        vm.prank(stranger);
        vm.expectRevert(PulseStreamV3.NotAuthorized.selector);
        stream.settleStream(sid);
        skip(1);
        vm.prank(stranger);
        stream.settleStream(sid);
        vm.prank(stranger);
        vm.expectRevert(PulseStreamV3.NotAuthorized.selector); // precedence kept: stranger on a non-active stream
        stream.settleStream(sid);
        vm.prank(funder);
        vm.expectRevert(PulseStreamV3.WrongStatus.selector);
        stream.settleStream(sid);
    }

    function test_Settle_StrangerOnProposedStreamStillNotAuthorized() public {
        uint256 sid = _propose(TOTAL, DURATION);
        vm.prank(stranger);
        vm.expectRevert(PulseStreamV3.NotAuthorized.selector);
        stream.settleStream(sid);
    }

    function test_TimeoutClockStopsExactlyAtEnd() public {
        uint64 dur = 2_000; // mode 1: deadline 900 s after the last heartbeat
        uint256 sid = _active(BIG, dur);
        uint256 t0 = vm.getBlockTimestamp(); // not block.timestamp: via_ir would re-read it after each warp
        vm.warp(t0 + 900);
        assertFalse(stream.isTimedOut(sid));
        vm.warp(t0 + 901);
        assertTrue(stream.isTimedOut(sid));
        vm.warp(t0 + dur - 1);
        assertTrue(stream.isTimedOut(sid));
        vm.warp(t0 + dur);
        assertFalse(stream.isTimedOut(sid));
    }

    function test_TimeoutStillWorksWhileRunning_ScoreLoss() public {
        uint256 sid = _active(BIG, LONG_DURATION);
        skip(TIMEOUT_DELTA);
        vm.prank(keeper);
        stream.cancelTimedOutStream(sid);
        assertEq(score.scoreOf(agentId), 300);
    }

    function test_PausedTimeIsNotCountedTowardsTheEnd() public {
        uint256 sid = _active(BIG, 2_000);
        skip(500);
        vm.prank(funder);
        stream.pauseStream(sid);
        skip(5_000); // long pause
        vm.prank(funder);
        stream.unpauseStream(sid);
        // 500 s of 2,000 s used: still running, not settle-able by strangers
        vm.prank(stranger);
        vm.expectRevert(PulseStreamV3.NotAuthorized.selector);
        stream.settleStream(sid);
    }

    function testFuzz_TimedOutNeverAfterEnd(uint32 durRaw, uint32 warpRaw) public {
        uint64 dur = uint64(bound(durRaw, 60, 30 days));
        uint256 w = bound(warpRaw, 0, uint256(dur) * 2 + 3 days);
        uint256 sid = _active(TOTAL, dur);
        skip(w);
        bool expected = w < dur && w > HB_INTERVAL + GRACE;
        assertEq(stream.isTimedOut(sid), expected);
    }

    // ── views ────────────────────────────────────────────────────────────────

    function test_Views_StreamCountMatchesForManySizes() public {
        assertEq(views_.agentStreamCount(agentId), 0);
        for (uint256 n = 1; n <= 9; ++n) {
            _propose(200_000, DURATION);
            assertEq(views_.agentStreamCount(agentId), n);
        }
    }

    function test_Views_IdleAgentAndUnknownAgent() public view {
        PulseStreamViews.AgentOverview memory o = views_.agentOverview(agentId, 20);
        assertEq(uint256(o.liveness), uint256(PulseStreamViews.Liveness.Idle));
        assertEq(o.totalStreams, 0);
        assertEq(o.runningStreams, 0);
        o = views_.agentOverview(999, 20);
        assertEq(o.totalStreams, 0);
    }

    function test_Views_LivenessProgression_AliveDueSoonAtRiskTimedOut_ThenIdle() public {
        uint256 sid = _active(BIG, LONG_DURATION);
        uint256 t0 = vm.getBlockTimestamp();
        PulseStreamViews.AgentOverview memory o = views_.agentOverview(agentId, 20);
        assertEq(uint256(o.liveness), uint256(PulseStreamViews.Liveness.Alive));
        assertEq(o.runningStreams, 1);
        assertEq(o.lastHeartbeatAt, t0);
        assertEq(o.nextDeadline, t0 + HB_INTERVAL + GRACE);
        assertEq(o.totalStreams, 1);
        assertEq(uint256(views_.streamLiveness(sid)), uint256(PulseStreamViews.Liveness.Alive));

        vm.warp(t0 + HB_INTERVAL - HB_INTERVAL / 5); // last 20% before the heartbeat is due
        assertEq(uint256(views_.agentOverview(agentId, 20).liveness), uint256(PulseStreamViews.Liveness.DueSoon));
        vm.warp(t0 + HB_INTERVAL + 1);
        assertEq(uint256(views_.agentOverview(agentId, 20).liveness), uint256(PulseStreamViews.Liveness.AtRisk));
        vm.warp(t0 + HB_INTERVAL + GRACE + 1);
        assertEq(uint256(views_.agentOverview(agentId, 20).liveness), uint256(PulseStreamViews.Liveness.TimedOut));

        vm.prank(agent); // a late heartbeat rescues it (v2.3 behaviour)
        stream.sendHeartbeat(sid, 0);
        o = views_.agentOverview(agentId, 20);
        assertEq(uint256(o.liveness), uint256(PulseStreamViews.Liveness.Alive));
        assertEq(o.lastHeartbeatAt, block.timestamp);

        vm.warp(block.timestamp + TIMEOUT_DELTA);
        vm.prank(keeper);
        stream.cancelTimedOutStream(sid);
        o = views_.agentOverview(agentId, 20);
        assertEq(uint256(o.liveness), uint256(PulseStreamViews.Liveness.Idle));
        assertEq(o.runningStreams, 0);
        assertEq(o.totalStreams, 1);
    }

    function test_Views_PausedAndAwaitingSettlementAreCountedSeparately() public {
        uint256 a = _active(BIG, DURATION);
        uint256 b = _active(BIG, 120);
        vm.prank(funder);
        stream.pauseStream(a);
        skip(121); // b has fully elapsed
        PulseStreamViews.AgentOverview memory o = views_.agentOverview(agentId, 20);
        assertEq(o.pausedStreams, 1);
        assertEq(o.awaitingSettlement, 1);
        assertEq(o.runningStreams, 0);
        assertEq(uint256(o.liveness), uint256(PulseStreamViews.Liveness.Idle));
        vm.prank(stranger);
        stream.settleStream(b);
        assertEq(views_.agentOverview(agentId, 20).awaitingSettlement, 0);
    }

    function test_Views_WorstStreamWinsAndRunningIdsAreNewestFirst() public {
        uint256 old = _active(BIG, LONG_DURATION);
        skip(TIMEOUT_DELTA); // `old` is now timed out
        uint256 fresh = _active(BIG, LONG_DURATION);
        PulseStreamViews.AgentOverview memory o = views_.agentOverview(agentId, 20);
        assertEq(o.runningStreams, 2);
        assertEq(uint256(o.liveness), uint256(PulseStreamViews.Liveness.TimedOut));
        uint256[] memory ids = views_.agentRunningStreams(agentId, 20);
        assertEq(ids.length, 2);
        assertEq(ids[0], fresh);
        assertEq(ids[1], old);
        assertEq(views_.agentOverview(agentId, 1).scanned, 1);
        assertEq(views_.agentOverview(agentId, 1).runningStreams, 1);
        assertEq(uint256(views_.agentOverview(agentId, 1).liveness), uint256(PulseStreamViews.Liveness.Alive));
    }

    function test_Views_ScanIsCapped() public view {
        assertEq(views_.MAX_SCAN(), 100);
        assertEq(views_.agentOverview(agentId, type(uint256).max).scanned, 0);
    }

    // ── review fixes (round 1) ───────────────────────────────────────────────

    /// @dev A funder must not be able to pause a finished stream to block public settlement.
    function test_PauseRevertsOnceStreamHasEnded_SettleStaysOpen() public {
        uint256 sid = _active(TOTAL, 600);
        uint256 t0 = vm.getBlockTimestamp();
        vm.warp(t0 + 599);
        vm.prank(funder);
        stream.pauseStream(sid); // still running: pausing is allowed
        vm.prank(funder);
        stream.unpauseStream(sid);
        uint256 t1 = vm.getBlockTimestamp();
        vm.warp(t1 + 600); // now clearly finished
        vm.prank(funder);
        vm.expectRevert(PulseStreamV3.WrongStatus.selector);
        stream.pauseStream(sid);
        vm.prank(stranger);
        stream.settleStream(sid);
        assertEq(uint256(_st(sid).status), uint256(StreamStatus.Completed));
    }

    /// @dev Regular heartbeats stop at the end of the stream, so a finished task stream cannot keep scoring.
    function test_HeartbeatAfterEndReverts_EvenWithLargeLockedAmount() public {
        uint256 sid = _active(BIG, 600);
        uint256 t0 = vm.getBlockTimestamp();
        vm.warp(t0 + 601);
        vm.prank(agent);
        vm.expectRevert(PulseStreamV3.WrongStatus.selector);
        stream.sendHeartbeat(sid, bytes32("late"));
        assertEq(score.scoreOf(agentId), 400);
    }

    /// @dev Adding the funder as the agent's operator AFTER activation must not unlock score points.
    function test_FunderAddedAsOperatorLater_StopsScoring() public {
        uint256 sid = _active(BIG, LONG_DURATION);
        uint256 t0 = vm.getBlockTimestamp();
        vm.warp(t0 + 301);
        vm.prank(agent);
        stream.sendHeartbeat(sid, bytes32("one"));
        assertEq(score.scoreOf(agentId), 401, "control: external funder scores");
        vm.prank(agent);
        registry.addOperator(agentId, funder); // the funder is now authorised for the agent
        uint256 t1 = vm.getBlockTimestamp();
        vm.warp(t1 + 301);
        vm.prank(agent);
        stream.sendHeartbeat(sid, bytes32("two"));
        assertEq(score.scoreOf(agentId), 401, "no further points once the funder controls the agent");
    }

    /// @dev The status view cannot be hidden by proposal spam: older pages stay reachable and merge correctly.
    function test_Views_PagingFindsRunningStreamBehindProposalSpam() public {
        uint256 running = _active(TOTAL, LONG_DURATION);
        for (uint256 i; i < 105; ++i) {
            uint256 sid = _propose(200_000, 600);
            vm.prank(funder);
            stream.cancelProposal(sid);
        }
        assertEq(views_.agentStreamCount(agentId), 106);
        PulseStreamViews.AgentOverview memory first = views_.agentOverview(agentId, 100);
        assertEq(first.scanned, 100);
        assertEq(first.runningStreams, 0, "the newest page alone does not see the running stream");
        assertEq(first.nextEnd, 6, "the page says there is older history to read");
        PulseStreamViews.AgentOverview memory second = views_.agentOverviewPage(agentId, first.nextEnd, 100);
        assertEq(second.scanned, 6);
        assertEq(second.runningStreams, 1);
        assertEq(second.nextEnd, 0, "history fully covered");
        assertEq(uint256(second.liveness), uint256(PulseStreamViews.Liveness.Alive));
        (uint256[] memory ids, uint256 nextEnd) = views_.agentRunningStreamsPage(agentId, first.nextEnd, 100);
        assertEq(ids.length, 1);
        assertEq(ids[0], running);
        assertEq(nextEnd, 0);
        assertEq(views_.agentRunningStreams(agentId, 100).length, 0, "newest page only");
    }

    /// @dev Merging pages with the documented rules reproduces the totals; `totalStreams` is kept once.
    function test_Views_MergedPagesFollowTheDocumentedRules() public {
        _active(TOTAL, LONG_DURATION);
        _active(TOTAL, LONG_DURATION);
        for (uint256 i; i < 7; ++i) {
            uint256 sid = _propose(200_000, 600);
            vm.prank(funder);
            stream.cancelProposal(sid);
        }
        uint256 end = type(uint256).max;
        uint256 running; uint256 scanned; uint256 total; uint256 pages;
        do {
            PulseStreamViews.AgentOverview memory p = views_.agentOverviewPage(agentId, end, 4);
            running += p.runningStreams;
            scanned += p.scanned;
            total = p.totalStreams; // keep once, do not sum
            end = p.nextEnd;
            ++pages;
        } while (end != 0);
        assertEq(pages, 3);
        assertEq(total, 9);
        assertEq(scanned, 9, "every stream is covered exactly once");
        assertEq(running, 2);
    }

    function test_Views_PageEndBeyondCountIsClipped() public {
        _active(TOTAL, LONG_DURATION);
        PulseStreamViews.AgentOverview memory o = views_.agentOverviewPage(agentId, 1_000_000, 5);
        assertEq(o.scanned, 1);
        assertEq(o.runningStreams, 1);
        assertEq(o.nextEnd, 0);
    }
}
