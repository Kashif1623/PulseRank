// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Vm} from "forge-std/Vm.sol";
import {PulseV3R3Base, ScoreBreaker} from "./PulseV3.R3Base.t.sol";
import {PulseStreamV3, PulseReceipts, StreamStatus} from "./PulseV3.Base.t.sol";
import {IScoreV3} from "../../v3/IPulseV3.sol";

/// @dev Review round 3 (1): score reporting never blocks custody. Variants of "score unavailable":
///      0 writer removed mid-life, 1 module reverts, 2 module burns gas, 3 module returns short garbage,
///      4 module reports an out-of-range score, 5 module code vanished mid-life.
contract PulseV3R3ScoreTest is PulseV3R3Base {
    function _pre(uint8 v) internal {
        if (v >= 1 && v <= 4) _swapModule(SCORE_SLOT, address(new ScoreBreaker(ScoreBreaker.Mode(v - 1))));
    }

    function _post(uint8 v) internal {
        if (v == 0) {
            vm.prank(owner);
            score.removeWriter(address(stream));
        } else if (v == 5) {
            vm.etch(address(score), hex"");
        }
    }

    /// @dev Write hooks fail in every variant except "out-of-range score" (its writes succeed silently).
    function _writeFails(uint8 v) internal pure returns (bool) {
        return v != 4;
    }

    /// @dev scoreOf is observable only for the removed-writer variant.
    function _readFails(uint8 v) internal pure returns (bool) {
        return v != 0;
    }

    function _expectWrite(Vm.Log[] memory l, uint256 sid, bytes4 sel, uint8 v) internal view {
        assertEq(_scoreFails(l, sid, sel), _writeFails(v) ? 1 : 0, "write hook failure signal");
    }

    function _expectRead(Vm.Log[] memory l, uint256 sid, uint8 v) internal view {
        bool seen = _scoreFails(l, sid, IScoreV3.scoreOf.selector) > 0;
        assertEq(seen, _readFails(v), "read failure signal");
    }

    // ── scenario A: heartbeat + full-duration settle ─────────────────────────

    function _heartbeatSettle(uint8 v) internal {
        _pre(v);
        uint256 sid = _active(TOTAL, DURATION);
        _post(v);

        skip(HB_INTERVAL);
        vm.recordLogs();
        vm.prank(agent);
        stream.sendHeartbeat(sid, bytes32("hb"));
        Vm.Log[] memory l = vm.getRecordedLogs();
        assertEq(_st(sid).lastHeartbeat, block.timestamp);
        _expectWrite(l, sid, IScoreV3.recordHeartbeat.selector, v);

        skip(DURATION - HB_INTERVAL);
        vm.recordLogs();
        vm.prank(funder);
        stream.settleStream(sid);
        l = vm.getRecordedLogs();
        _expectWrite(l, sid, IScoreV3.recordSuccess.selector, v);
        _expectRead(l, sid, v);

        assertEq(uint256(_st(sid).status), uint256(StreamStatus.Completed));
        uint256 e = _earned(TOTAL, DURATION, DURATION); // fixed-point accrual leaves 1 unit of dust for the funder
        assertEq(_pend(agent), e);
        assertEq(_pend(funder), TOTAL - e);
        assertEq(stream.settlementReceiptOf(sid).scoreChange, 0, "unavailable score never fabricates a delta");
        assertEq(_claim(agent), e);
        assertEq(_claim(funder), TOTAL - e);
        assertEq(_bal(address(stream)), 0);
        _assertSolvent();
    }

    function test_Score_HeartbeatSettle_WriterRemoved() public { _heartbeatSettle(0); }
    function test_Score_HeartbeatSettle_ModuleReverts() public { _heartbeatSettle(1); }
    function test_Score_HeartbeatSettle_ModuleBurnsGas() public { _heartbeatSettle(2); }
    function test_Score_HeartbeatSettle_ModuleReturnsGarbage() public { _heartbeatSettle(3); }
    function test_Score_HeartbeatSettle_ModuleReportsHugeScore() public { _heartbeatSettle(4); }
    function test_Score_HeartbeatSettle_ModuleCodeGone() public { _heartbeatSettle(5); }

    // ── scenario B: bonded accept + reclaim ──────────────────────────────────

    function _acceptReclaim(uint8 v) internal {
        _setPolicy(_newPolicy(0, 0, 0, 500_000, 0));
        _pre(v);
        uint256 sid = _propose(TOTAL, DURATION);
        vm.recordLogs();
        vm.prank(agent);
        stream.acceptStream(sid);
        Vm.Log[] memory l = vm.getRecordedLogs();
        // initAgent is rejected for variants 1-3 (writes revert) and only then
        assertEq(_scoreFails(l, sid, IScoreV3.initAgent.selector), (v >= 1 && v <= 3) ? 1 : 0, "init signal");
        assertEq(uint256(_st(sid).status), uint256(StreamStatus.Active));
        assertEq(stream.totalBondEscrow(), 500_000);
        _post(v);

        skip(1000);
        vm.recordLogs();
        vm.prank(funder);
        stream.triggerReclaim(sid);
        l = vm.getRecordedLogs();
        _expectRead(l, sid, v);

        uint256 e = _earned(TOTAL, DURATION, 1000);
        assertEq(_pend(agent), e + 500_000);
        assertEq(_pend(funder), TOTAL - e);
        assertEq(stream.totalBondEscrow(), 0);
        _assertSolvent();
        assertEq(_claim(agent), e + 500_000);
        assertEq(_claim(funder), TOTAL - e);
        assertEq(_bal(address(stream)), 0);
    }

    function test_Score_AcceptReclaim_WriterRemoved() public { _acceptReclaim(0); }
    function test_Score_AcceptReclaim_ModuleReverts() public { _acceptReclaim(1); }
    function test_Score_AcceptReclaim_ModuleBurnsGas() public { _acceptReclaim(2); }
    function test_Score_AcceptReclaim_ModuleReturnsGarbage() public { _acceptReclaim(3); }
    function test_Score_AcceptReclaim_ModuleReportsHugeScore() public { _acceptReclaim(4); }
    function test_Score_AcceptReclaim_ModuleCodeGone() public { _acceptReclaim(5); }

    // ── scenario C: keeper timeout with a real penalty ───────────────────────

    function _timeout(uint8 v) internal {
        _setPolicy(_newPolicy(500, 4000, 0, 1_000_000, 0));
        _pre(v);
        uint256 sid = _active(10_000_000, 7 days);
        _post(v);
        _warpTimeout(sid);

        uint256 e = _earned(10_000_000, 7 days, TIMEOUT_DELTA);
        uint256 unearned = 10_000_000 - e;
        uint256 penalty = (unearned * 500) / 10_000;
        uint256 bounty = (penalty * 4000) / 10_000;

        vm.recordLogs();
        vm.prank(keeper);
        stream.cancelTimedOutStream(sid);
        Vm.Log[] memory l = vm.getRecordedLogs();
        _expectWrite(l, sid, IScoreV3.recordTimeout.selector, v);
        _expectRead(l, sid, v);

        assertEq(uint256(_st(sid).status), uint256(StreamStatus.Reclaimed));
        assertEq(_pend(agent), e + (1_000_000 - penalty));
        assertEq(_pend(keeper), bounty);
        assertEq(_pend(funder), unearned + (penalty - bounty));
        assertEq(_pend(agent) + _pend(keeper) + _pend(funder), 11_000_000);
        _assertSolvent();
        assertEq(_claim(keeper), bounty);
        assertEq(stream.settlementReceiptOf(sid).scoreChange, 0);
    }

    function test_Score_Timeout_WriterRemoved() public { _timeout(0); }
    function test_Score_Timeout_ModuleReverts() public { _timeout(1); }
    function test_Score_Timeout_ModuleBurnsGas() public { _timeout(2); }
    function test_Score_Timeout_ModuleReturnsGarbage() public { _timeout(3); }
    function test_Score_Timeout_ModuleReportsHugeScore() public { _timeout(4); }
    function test_Score_Timeout_ModuleCodeGone() public { _timeout(5); }

    // ── scenario D: milestone finalization (pass then fail) ──────────────────

    function _milestones(uint8 v) internal {
        _registerVerifier(verifier, 10_000_000);
        _pre(v);
        (uint256 sid, uint256 tid) = _activeTask(verifier, true);
        _post(v);

        vm.recordLogs();
        _finishMilestone(tid, 0, true);
        Vm.Log[] memory l = vm.getRecordedLogs();
        _expectWrite(l, sid, IScoreV3.recordMilestone.selector, v);
        assertEq(_pend(agent), 3_000_000);

        vm.recordLogs();
        _finishMilestone(tid, 1, false);
        l = vm.getRecordedLogs();
        _expectWrite(l, sid, IScoreV3.recordMilestone.selector, v);
        assertEq(_pend(funder), 3_000_000);

        assertTrue(stream.trancheReceiptHash(sid, 0) != bytes32(0));
        assertTrue(stream.trancheReceiptHash(sid, 1) != bytes32(0));
        assertEq(stream.trancheReceiptOf(sid, 0).scoreDelta, 0);
        assertEq(stream.trancheReceiptOf(sid, 1).scoreDelta, 0);
        assertEq(stream.totalUnresolvedTranches(), 0);
        _assertSolvent();
    }

    function test_Score_Milestones_WriterRemoved() public { _milestones(0); }
    function test_Score_Milestones_ModuleReverts() public { _milestones(1); }
    function test_Score_Milestones_ModuleBurnsGas() public { _milestones(2); }
    function test_Score_Milestones_ModuleReturnsGarbage() public { _milestones(3); }
    function test_Score_Milestones_ModuleReportsHugeScore() public { _milestones(4); }
    function test_Score_Milestones_ModuleCodeGone() public { _milestones(5); }

    // ── scenario E: task-stream reclaim closes future tranches ───────────────

    function _taskReclaim(uint8 v) internal {
        _registerVerifier(verifier, 10_000_000);
        _pre(v);
        (uint256 sid,) = _activeTask(verifier, true);
        _post(v);
        skip(1000);
        vm.prank(funder);
        stream.triggerReclaim(sid);
        uint256 e = _earned(4_000_000, 2 days, 1000);
        assertEq(_pend(agent), e);
        assertEq(_pend(funder), 10_000_000 - e);
        assertEq(stream.totalUnresolvedTranches(), 0);
        assertEq(uint256(stream.trancheReceiptOf(sid, 0).outcome), uint256(PulseReceipts.TrancheOutcome.Cancelled));
        assertEq(uint256(stream.trancheReceiptOf(sid, 1).outcome), uint256(PulseReceipts.TrancheOutcome.Cancelled));
        _assertSolvent();
        assertEq(_claim(funder), 10_000_000 - e);
    }

    function test_Score_TaskReclaim_WriterRemoved() public { _taskReclaim(0); }
    function test_Score_TaskReclaim_ModuleReverts() public { _taskReclaim(1); }
    function test_Score_TaskReclaim_ModuleBurnsGas() public { _taskReclaim(2); }
    function test_Score_TaskReclaim_ModuleReturnsGarbage() public { _taskReclaim(3); }
    function test_Score_TaskReclaim_ModuleReportsHugeScore() public { _taskReclaim(4); }
    function test_Score_TaskReclaim_ModuleCodeGone() public { _taskReclaim(5); }

    // ── extra properties ─────────────────────────────────────────────────────

    function test_Score_RemovedWriter_NewStreamStillActivatesAndEmitsFailure() public {
        vm.prank(owner);
        score.removeWriter(address(stream));
        uint256 sid = _propose(TOTAL, DURATION);
        vm.expectEmit(true, false, false, true, address(stream));
        emit PulseStreamV3.ScoreUpdateFailed(sid, IScoreV3.initAgent.selector);
        vm.prank(agent);
        stream.acceptStream(sid);
        assertEq(uint256(_st(sid).status), uint256(StreamStatus.Active));
        assertFalse(score.initialized(agentId));
    }

    function test_Score_Heartbeat_EmitsScoreUpdateFailedExactly() public {
        uint256 sid = _activeDefault();
        vm.prank(owner);
        score.removeWriter(address(stream));
        skip(HB_INTERVAL);
        vm.expectEmit(true, false, false, true, address(stream));
        emit PulseStreamV3.ScoreUpdateFailed(sid, IScoreV3.recordHeartbeat.selector);
        vm.prank(agent);
        stream.sendHeartbeat(sid, bytes32(0));
    }

    function test_Score_BurnerCannotStarveTheCallerOfGas() public {
        _pre(2);
        uint256 sid = _activeDefault();
        skip(HB_INTERVAL);
        uint256 g = gasleft();
        vm.prank(agent);
        stream.sendHeartbeat(sid, bytes32(0));
        // two bounded burns at most (250k write + 40k read) plus normal work
        assertLt(g - gasleft(), 450_000, "score hooks are gas-capped");
    }
}
