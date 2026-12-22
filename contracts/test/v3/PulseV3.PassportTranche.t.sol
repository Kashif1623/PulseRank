// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {PulseV3R3Base} from "./PulseV3.R3Base.t.sol";
import {StreamStatus} from "./PulseV3.Base.t.sol";
import {PulseWorkTags} from "../../v3/PulseWorkTags.sol";
import {PulsePassportViews} from "../../v3/PulsePassportViews.sol";
import {IPulseStreamReadV3} from "../../v3/IPulseV3.sol";

/// @dev Review fix: milestone money must be read as it is NOW. The core's settlement receipt is written once,
///      but tranches can resolve before AND after settlement, so the passport row must not go stale.
contract PulseV3PassportTrancheTest is PulseV3R3Base {
    PulseWorkTags internal tags;
    PulsePassportViews internal pv;

    function setUp() public override {
        super.setUp();
        _registerVerifier(verifier, 10_000_000);
        tags = new PulseWorkTags();
        pv = new PulsePassportViews(IPulseStreamReadV3(address(stream)), tags);
    }

    function _newest() internal view returns (PulsePassportViews.Row memory) {
        return pv.passportPage(agentId, type(uint256).max, 1).rows[0];
    }

    function test_Tranches_RowFollowsCurrentMilestoneMoneyBeforeAndAfterSettlement() public {
        (uint256 sid, uint256 tid) = _activeTask(verifier, true); // 10 USDC: 4 liveness + 2 x 3 milestone
        PulsePassportViews.Row memory r = _newest();
        assertEq(r.status, uint8(StreamStatus.Active));
        assertEq(r.unresolvedNow, 6_000_000);
        assertEq(r.trancheEarnedNow, 0);
        assertEq(r.agentEarnedNow, 0, "an active stream has not earned anything final");

        // milestone 0 passes while the stream is still running
        _finishMilestone(tid, 0, true);
        r = _newest();
        assertEq(r.trancheEarnedNow, 3_000_000);
        assertEq(r.unresolvedNow, 3_000_000);
        assertEq(r.agentEarnedNow, 0, "still not settled, so the row claims no final earnings");

        // the stream's duration ends and anyone settles it; milestone 1 is still open
        vm.warp(vm.getBlockTimestamp() + 2 days);
        vm.prank(stranger);
        stream.settleStream(sid);
        r = _newest();
        assertEq(r.status, uint8(StreamStatus.Completed));
        assertTrue(r.fullDuration);
        assertApproxEqAbs(r.livenessEarned, 4_000_000, 2);
        assertEq(r.unresolvedNow, 3_000_000);
        assertEq(r.agentEarnedNow, r.livenessEarned + 3_000_000);
        assertEq(r.agentEarnedNow, stream.settlementReceiptOf(sid).agentEarned, "equal while nothing resolved since");
        assertEq(stream.settlementReceiptOf(sid).unresolvedTranches, 3_000_000);

        // milestone 1 passes AFTER settlement: the stored receipt is stale, the row is not
        _finishMilestone(tid, 1, true);
        r = _newest();
        assertEq(r.trancheEarnedNow, 6_000_000);
        assertEq(r.unresolvedNow, 0, "nothing is undecided any more");
        assertEq(r.agentEarnedNow, r.livenessEarned + 6_000_000);
        assertGt(r.agentEarnedNow, stream.settlementReceiptOf(sid).agentEarned, "receipt is point-in-time only");
    }

    function test_Tranches_MissedMilestoneAfterSettlementIsARefundNotEarnings() public {
        (uint256 sid, uint256 tid) = _activeTask(verifier, true);
        _finishMilestone(tid, 0, true);
        vm.warp(vm.getBlockTimestamp() + 2 days);
        vm.prank(stranger);
        stream.settleStream(sid);
        uint256 earnedAtSettle = _newest().agentEarnedNow;
        vm.warp(task.getMilestone(tid, 1).submitBy + 1);
        task.finalizeMissed(tid, 1);
        PulsePassportViews.Row memory r = _newest();
        assertEq(r.trancheRefundedNow, 3_000_000);
        assertEq(r.unresolvedNow, 0);
        assertEq(r.agentEarnedNow, earnedAtSettle, "a missed milestone never adds to the agent's earnings");
    }
}
