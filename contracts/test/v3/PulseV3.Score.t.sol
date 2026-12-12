// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {
    PulseV3Base, PulseScoreV3, IScoreV3, IRegistryV3, StreamParams, MilestoneInput, StreamStatus, ITaskV3
} from "./PulseV3.Base.t.sol";

contract MockScoreV2 {
    mapping(address => uint256) public scores;
    mapping(address => bool) public initialized;

    function set(address who, uint256 s) external {
        scores[who] = s;
        initialized[who] = true;
    }
}

/// @dev (F) score: heartbeat caps, self-funded rules, timeout / milestone penalties, tiers, writers.
///      This contract is made an extra writer on the shared PulseScoreV3 so rules can be hit directly.
contract PulseV3ScoreTest is PulseV3Base {
    uint256 internal constant U = 1_000_000;

    function setUp() public override {
        super.setUp();
        vm.prank(owner);
        score.proposeWriter(address(this));
        vm.warp(vm.getBlockTimestamp() + ADMIN_DELAY);
        vm.prank(owner);
        score.commitWriter(address(this));
        score.initAgent(agentId);
        _registerVerifier(verifier, 10_000_000);
    }

    function _hb(uint256 sid, address f, uint256 locked) internal {
        score.recordHeartbeat(agentId, sid, f, locked, true);
    }

    function _funderN(uint256 i) internal pure returns (address) {
        return address(uint160(0xF000 + i));
    }

    // ── init / legacy import ─────────────────────────────────────────────────

    function test_Init_DefaultAndIdempotentAndWriterOnly() public {
        assertEq(score.scoreOf(agentId), 400);
        assertTrue(score.initialized(agentId));
        score.recordTimeout(agentId, U);
        score.initAgent(agentId); // idempotent: does not reset
        assertEq(score.scoreOf(agentId), 300);
        vm.prank(stranger);
        vm.expectRevert(PulseScoreV3.NotAuthorized.selector);
        score.initAgent(agentId);
        vm.expectRevert(abi.encodeWithSelector(IRegistryV3Errors.UnknownAgent.selector, 99));
        score.initAgent(99);
    }

    function test_Init_ImportsLegacyScoreClamped() public {
        MockScoreV2 v2 = new MockScoreV2();
        PulseScoreV3 s = new PulseScoreV3(owner, IRegistryV3(address(registry)), address(v2), ADMIN_DELAY, address(this));
        address[] memory w = new address[](1);
        w[0] = address(this);
        s.bootstrapWriters(w);
        v2.set(agent, 750);
        s.initAgent(agentId);
        assertEq(s.scoreOf(agentId), 750);

        vm.prank(stranger);
        uint256 id2 = registry.registerAgent(bytes32("strangerbot"), "u", bytes32(0), 0, address(0));
        v2.set(stranger, 5000);
        s.initAgent(id2);
        assertEq(s.scoreOf(id2), 1000, "clamped to the maximum");

        vm.prank(keeper);
        uint256 id3 = registry.registerAgent(bytes32("keeperbot"), "u", bytes32(0), 0, address(0));
        s.initAgent(id3); // legacy not initialised -> default
        assertEq(s.scoreOf(id3), 400);
    }

    function test_Record_RevertsForUninitialisedAgentAndNonWriter() public {
        vm.prank(stranger);
        uint256 id2 = registry.registerAgent(bytes32("strangerbot"), "u", bytes32(0), 0, address(0));
        vm.expectRevert(abi.encodeWithSelector(PulseScoreV3.AgentNotInitialized.selector, id2));
        score.recordTimeout(id2, U);
        vm.expectRevert(abi.encodeWithSelector(PulseScoreV3.AgentNotInitialized.selector, id2));
        score.recordHeartbeat(id2, 1, funder, U, true);
        vm.startPrank(stranger);
        vm.expectRevert(PulseScoreV3.NotAuthorized.selector);
        score.recordTimeout(agentId, U);
        vm.expectRevert(PulseScoreV3.NotAuthorized.selector);
        score.recordSuccess(agentId, funder);
        vm.expectRevert(PulseScoreV3.NotAuthorized.selector);
        score.recordMilestone(agentId, funder, 100, true);
        vm.expectRevert(PulseScoreV3.NotAuthorized.selector);
        score.recordDispute(agentId, true);
        vm.expectRevert(PulseScoreV3.NotAuthorized.selector);
        score.recordHeartbeat(agentId, 1, funder, U, true);
        vm.stopPrank();
    }

    // ── heartbeat points and caps ────────────────────────────────────────────

    function test_Heartbeat_PointsBySizeAndCountableFlag() public {
        _hb(1, funder, U - 1);
        assertEq(score.scoreOf(agentId), 400, "below 1 USDC earns nothing");
        _hb(1, funder, U);
        assertEq(score.scoreOf(agentId), 401);
        _hb(1, funder, 99 * U);
        assertEq(score.scoreOf(agentId), 402);
        _hb(1, funder, 100 * U);
        assertEq(score.scoreOf(agentId), 404);
        _hb(1, funder, 999 * U);
        assertEq(score.scoreOf(agentId), 406);
        _hb(1, funder, 1000 * U);
        assertEq(score.scoreOf(agentId), 409);
        vm.expectEmit(true, true, true, true, address(score));
        emit PulseScoreV3.HeartbeatRecorded(agentId, 1, funder, 5 * U, false, 0, 409);
        score.recordHeartbeat(agentId, 1, funder, 5 * U, false); // not countable
        assertEq(score.scoreOf(agentId), 409);
    }

    function test_Heartbeat_DailyCapPerStream_ResetsNextUtcDay() public {
        vm.warp((vm.getBlockTimestamp() / 1 days + 1) * 1 days); // start of a UTC day
        for (uint256 i; i < 40; ++i) _hb(1, funder, 1000 * U); // 3 points each
        assertEq(score.scoreOf(agentId), 450, "stream/day cap is 50 points");
        assertEq(score.dailyStreamPoints(agentId, 1, vm.getBlockTimestamp() / 1 days), 50);
        // another stream the same day has its own daily cap (different funder, own lifetime cap)
        _hb(2, _funderN(1), 1000 * U);
        assertEq(score.scoreOf(agentId), 453);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        _hb(1, funder, 1000 * U);
        assertEq(score.scoreOf(agentId), 456, "a new day opens a new allowance");
    }

    function test_Heartbeat_PerFunderLifetimeCap300() public {
        // six streams of one funder, 50 each (on separate days) saturate the 300-point lifetime cap
        for (uint256 d; d < 6; ++d) {
            for (uint256 i; i < 20; ++i) _hb(100 + d, funder, 1000 * U);
            vm.warp(vm.getBlockTimestamp() + 1 days);
        }
        assertEq(score.funderPoints(agentId, funder), 300);
        assertEq(score.scoreOf(agentId), 700);
        _hb(200, funder, 1000 * U);
        assertEq(score.scoreOf(agentId), 700, "lifetime cap reached for this funder");
        // another funder is unaffected
        _hb(201, _funderN(7), 1000 * U);
        assertEq(score.scoreOf(agentId), 703);
        // success / milestone rewards share the same per-funder allowance
        score.recordSuccess(agentId, funder);
        assertEq(score.scoreOf(agentId), 703);
        assertEq(score.statsOf(agentId).successfulStreams, 1, "counter still moves");
        score.recordMilestone(agentId, funder, 10_000, true);
        assertEq(score.scoreOf(agentId), 703);
        assertEq(score.statsOf(agentId).milestonesPassed, 1);
    }

    function test_Heartbeat_PartialRemainderAtCap() public {
        for (uint256 i; i < 99; ++i) _hb(1, funder, 1000 * U); // 297 nominal, but daily cap 50 hits first
        assertEq(score.scoreOf(agentId), 450);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        for (uint256 i; i < 99; ++i) _hb(1, funder, 1000 * U);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        for (uint256 i; i < 99; ++i) _hb(1, funder, 1000 * U);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        for (uint256 i; i < 99; ++i) _hb(1, funder, 1000 * U);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        for (uint256 i; i < 99; ++i) _hb(1, funder, 1000 * U);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        for (uint256 i; i < 99; ++i) _hb(1, funder, 1000 * U);
        assertEq(score.funderPoints(agentId, funder), 300);
        assertEq(score.scoreOf(agentId), 700);
    }

    function test_Score_NeverExceeds1000_AndNominalCapsStillConsumed() public {
        for (uint256 i; i < 30; ++i) score.recordSuccess(agentId, _funderN(i)); // +25 each, saturates
        assertEq(score.scoreOf(agentId), 1000);
        assertEq(keccak256(bytes(score.tierOf(agentId))), keccak256("Elite"));
        _hb(1, funder, 1000 * U);
        assertEq(score.scoreOf(agentId), 1000);
        assertEq(score.funderPoints(agentId, funder), 3, "farming at the ceiling banks no future headroom");
    }

    // ── penalties / rewards ──────────────────────────────────────────────────

    function test_Timeout_PenaltyBySizeAndFloorAtZero() public {
        score.recordTimeout(agentId, U);
        assertEq(score.scoreOf(agentId), 300);
        score.recordTimeout(agentId, U - 1);
        assertEq(score.scoreOf(agentId), 275);
        score.recordTimeout(agentId, 50 * U);
        assertEq(score.scoreOf(agentId), 175);
        score.recordTimeout(agentId, 50 * U);
        assertEq(score.scoreOf(agentId), 75);
        score.recordTimeout(agentId, 50 * U);
        assertEq(score.scoreOf(agentId), 0, "floored, no underflow");
        score.recordTimeout(agentId, U);
        assertEq(score.scoreOf(agentId), 0);
        assertEq(score.statsOf(agentId).failedStreams, 6, "six recordTimeout calls above");
    }

    function test_Milestone_RewardAndPenaltyFormulas() public {
        score.recordMilestone(agentId, funder, 10_000, true);
        assertEq(score.scoreOf(agentId), 415);
        score.recordMilestone(agentId, _funderN(1), 1, true);
        assertEq(score.scoreOf(agentId), 416, "minimum reward is 1");
        score.recordMilestone(agentId, _funderN(2), 5000, true);
        assertEq(score.scoreOf(agentId), 423);
        score.recordMilestone(agentId, funder, 10_000, false);
        assertEq(score.scoreOf(agentId), 398, "failed full milestone: -25");
        score.recordMilestone(agentId, funder, 0, false);
        assertEq(score.scoreOf(agentId), 393, "failed zero-weight milestone: -5");
        assertEq(score.statsOf(agentId).milestonesPassed, 3);
        assertEq(score.statsOf(agentId).milestonesFailed, 2);
        vm.expectRevert(PulseScoreV3.InvalidBps.selector);
        score.recordMilestone(agentId, funder, 10_001, true);
    }

    function test_Dispute_AndSuccess_AndTiers() public {
        score.recordDispute(agentId, true);
        assertEq(score.scoreOf(agentId), 380);
        score.recordDispute(agentId, false);
        assertEq(score.scoreOf(agentId), 390);
        assertEq(score.statsOf(agentId).disputesLost, 1);
        assertEq(score.statsOf(agentId).disputesWon, 1);
        // tiers: Bronze <300, Silver <600, Gold <800, Elite
        assertEq(keccak256(bytes(score.tierOf(agentId))), keccak256("Silver"));
        score.recordTimeout(agentId, U);
        score.recordTimeout(agentId, 1);
        assertEq(score.scoreOf(agentId), 265);
        assertEq(keccak256(bytes(score.tierOf(agentId))), keccak256("Bronze"));
        for (uint256 i; i < 14; ++i) score.recordSuccess(agentId, _funderN(i)); // 265 + 350 = 615
        assertEq(keccak256(bytes(score.tierOf(agentId))), keccak256("Gold"));
        for (uint256 i; i < 8; ++i) score.recordSuccess(agentId, _funderN(100 + i)); // 815
        assertEq(keccak256(bytes(score.tierOf(agentId))), keccak256("Elite"));
    }

    // ── writer management ────────────────────────────────────────────────────

    function test_Writers_TimelockedAddInstantRemove() public {
        address w = makeAddr("newWriter");
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        score.proposeWriter(w);
        vm.startPrank(owner);
        vm.expectRevert(PulseScoreV3.NoProposal.selector);
        score.commitWriter(w);
        vm.expectRevert(PulseScoreV3.ZeroAddress.selector);
        score.proposeWriter(address(0));
        score.proposeWriter(w);
        vm.expectRevert(PulseScoreV3.TimelockNotExpired.selector);
        score.commitWriter(w);
        vm.warp(vm.getBlockTimestamp() + ADMIN_DELAY - 1);
        vm.expectRevert(PulseScoreV3.TimelockNotExpired.selector);
        score.commitWriter(w);
        vm.warp(vm.getBlockTimestamp() + 1);
        score.commitWriter(w);
        vm.stopPrank();
        assertTrue(score.writers(w));
        vm.prank(w);
        score.recordTimeout(agentId, U);
        vm.prank(owner);
        score.removeWriter(w);
        vm.prank(w);
        vm.expectRevert(PulseScoreV3.NotAuthorized.selector);
        score.recordTimeout(agentId, U);
        // a removed writer's pending proposal is gone as well
        vm.prank(owner);
        score.proposeWriter(w);
        vm.prank(owner);
        score.removeWriter(w);
        vm.warp(vm.getBlockTimestamp() + ADMIN_DELAY);
        vm.prank(owner);
        vm.expectRevert(PulseScoreV3.NoProposal.selector);
        score.commitWriter(w);
        // the owner itself is not a writer
        vm.prank(owner);
        vm.expectRevert(PulseScoreV3.NotAuthorized.selector);
        score.recordTimeout(agentId, U);
    }

    // ── through the stream: daily cap ────────────────────────────────────────

    function test_Stream_DailyHeartbeatCapEnforcedEndToEnd() public {
        vm.warp((vm.getBlockTimestamp() / 1 days + 1) * 1 days);
        vm.prank(funder);
        uint256 sid = stream.proposeStream(StreamParams(agentId, 10 * U, 1 days, MODE, 10_000, 0));
        vm.prank(agent);
        stream.acceptStream(sid);
        uint256 before = score.scoreOf(agentId);
        for (uint256 i; i < 60; ++i) {
            vm.warp(vm.getBlockTimestamp() + HB_INTERVAL);
            vm.prank(agent);
            stream.sendHeartbeat(sid, bytes32(i));
        }
        assertEq(score.scoreOf(agentId) - before, 50, "1 point each, capped at 50 per stream and day");
        assertEq(score.funderPoints(agentId, funder), 50);
    }

    // ── through the stream: self-funded ──────────────────────────────────────

    function test_Self_HeartbeatEarnsNothingButIsStillRecorded() public {
        uint256 sid = _selfStream(10 * U, DURATION);
        assertTrue(stream.selfFunded(sid));
        vm.warp(vm.getBlockTimestamp() + HB_INTERVAL);
        vm.expectEmit(true, true, true, false, address(score));
        emit PulseScoreV3.HeartbeatRecorded(agentId, sid, agent, 0, false, 0, 400);
        vm.prank(agent);
        stream.sendHeartbeat(sid, bytes32(0));
        assertEq(score.scoreOf(agentId), 400);
        assertEq(score.funderPoints(agentId, agent), 0);
    }

    function test_Self_CleanCompletionEarnsNoSuccessPoints_ButFundedDoes() public {
        uint256 sid = _selfStream(TOTAL, DURATION);
        vm.warp(vm.getBlockTimestamp() + DURATION);
        vm.prank(agent);
        stream.settleStream(sid);
        assertEq(score.scoreOf(agentId), 400);
        assertEq(score.statsOf(agentId).successfulStreams, 0);

        uint256 sid2 = _activeDefault();
        vm.warp(vm.getBlockTimestamp() + DURATION);
        vm.prank(agent);
        stream.settleStream(sid2);
        assertEq(score.scoreOf(agentId), 425);
        assertEq(score.statsOf(agentId).successfulStreams, 1);
    }

    function test_Self_TimeoutFailureIsStillRecorded() public {
        uint256 sid = _selfStream(10 * U, DURATION);
        _warpTimeout(sid);
        vm.prank(keeper);
        stream.cancelTimedOutStream(sid);
        assertEq(score.scoreOf(agentId), 300);
        assertEq(score.statsOf(agentId).failedStreams, 1);
    }

    function test_Self_MilestoneFailureRecordedButPassEarnsNothing() public {
        vm.prank(agent);
        (uint256 sid, uint256 tid) =
            stream.proposeStreamWithTask(_taskParams(4000, 10 * U, 2 days), verifier, true, _ms2());
        assertTrue(stream.selfFunded(sid));
        assertEq(uint256(stream.getStream(sid).status), uint256(StreamStatus.Active));
        _finishMilestone(tid, 0, true);
        assertEq(score.scoreOf(agentId), 400, "no reward for self-funded pass");
        assertEq(score.statsOf(agentId).milestonesPassed, 0);
        assertEq(_pend(agent), 3 * U, "but the tranche is still paid");
        vm.warp(task.getMilestone(tid, 1).submitBy + 1);
        task.finalizeMissed(tid, 1);
        assertEq(score.scoreOf(agentId), 385, "failure still costs score");
        assertEq(score.statsOf(agentId).milestonesFailed, 1);
    }

    function test_Funded_MilestonePassAndFailAdjustScore() public {
        (, uint256 tid) = _activeTask(verifier, true);
        _finishMilestone(tid, 0, true); // 50% -> +7
        assertEq(score.scoreOf(agentId), 407);
        _finishMilestone(tid, 1, false); // 50% -> -15
        assertEq(score.scoreOf(agentId), 392);
        assertEq(score.statsOf(agentId).milestonesPassed, 1);
        assertEq(score.statsOf(agentId).milestonesFailed, 1);
    }

    function test_Funded_TimeoutPenaltyBySize() public {
        uint256 sid = _active(10 * U, DURATION);
        _warpTimeout(sid);
        vm.prank(keeper);
        stream.cancelTimedOutStream(sid);
        assertEq(score.scoreOf(agentId), 300);
    }
}

interface IRegistryV3Errors {
    error UnknownAgent(uint256 agentId);
}
