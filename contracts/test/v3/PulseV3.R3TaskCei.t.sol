// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {PulseV3R3Base, EvilStream, EvilVerifierRegistry} from "./PulseV3.R3Base.t.sol";
import {
    PulseTaskV3, IRegistryV3, IVerifierRegistry, MilestoneInput, MilestoneStatus
} from "./PulseV3.Base.t.sol";

/// @dev Review round 3 (7): PulseTaskV3 sets `finalized` and `status` before any external interaction, so a
///      hostile stream callback or verifier registry observes final state and cannot double finalize.
contract PulseV3R3TaskCeiTest is PulseV3R3Base {
    EvilStream internal evil;
    EvilVerifierRegistry internal evr;
    PulseTaskV3 internal t2;
    uint256 internal tid;

    uint256 internal constant M_PASSED = uint256(MilestoneStatus.Passed);
    uint256 internal constant M_MISSED = uint256(MilestoneStatus.Missed);
    uint256 internal constant M_APPEALED = uint256(MilestoneStatus.Appealed);

    function _ms(uint256 n, uint256 submitIn, uint256 verdictIn) internal view returns (MilestoneInput[] memory ms) {
        ms = new MilestoneInput[](n);
        for (uint256 i; i < n; ++i) {
            ms[i] = MilestoneInput(
                keccak256(abi.encode("spec", i)), "ipfs://s", uint16(10_000 / n),
                uint64(block.timestamp + submitIn), uint64(block.timestamp + verdictIn)
            );
        }
    }

    /// @dev Fresh task bound to the hostile stream and hostile verifier registry, arbiter committed.
    function _deploy(MilestoneInput[] memory ms) internal {
        evr = new EvilVerifierRegistry(EVIDENCE);
        t2 = new PulseTaskV3(
            owner, IRegistryV3(address(registry)), IVerifierRegistry(address(evr)), CHALLENGE, ADMIN_DELAY,
            SILENCE_SLASH, EQUIV_SLASH, address(this), APPEAL_WINDOW, EVIDENCE
        );
        evil = new EvilStream();
        t2.bootstrapStream(address(evil));
        vm.prank(owner);
        t2.proposeArbiter(arbiter);
        skip(ADMIN_DELAY);
        vm.prank(owner);
        t2.commitArbiter();
        // milestone deadlines are relative to the (already advanced) clock
        MilestoneInput[] memory shifted = new MilestoneInput[](ms.length);
        for (uint256 i; i < ms.length; ++i) {
            shifted[i] = ms[i];
            shifted[i].submitBy += uint64(ADMIN_DELAY);
            shifted[i].verdictBy += uint64(ADMIN_DELAY);
        }
        tid = evil.create(t2, funder, agentId, verifier, false, shifted);
        evr.arm(t2, tid);
    }

    function _submit2(uint256 idx) internal {
        vm.prank(agent);
        t2.submitDeliverable(tid, idx, OUT, "ipfs://out");
    }

    function _attest2(uint256 idx, bool passed) internal {
        uint64 dl = uint64(block.timestamp + 1 days);
        bytes32 nonce = bytes32(uint256(idx + 1));
        bytes memory sig = _verdictSigFor(address(t2), verifierPk, tid, idx, OUT, passed, bytes32(0), dl, nonce);
        t2.attest(tid, idx, OUT, passed, bytes32(0), dl, nonce, sig);
    }

    function _assertObserved(uint256 idx, uint256 status) internal view {
        assertEq(evil.callbacks(idx), 1, "callback exactly once");
        assertTrue(evil.obsFinalized(idx), "finalized is set before the stream callback");
        assertEq(uint256(evil.obsStatus(idx)), status, "status is final before the stream callback");
    }

    // ── hostile stream callback + hostile verifier registry across every finalizing entry point ──

    function test_Cei_AllFinalizationPathsExposeFinalStateAndRejectReentry() public {
        _deploy(_ms(4, 1 days, 2 days));

        // idx1 + idx2 + idx3 get verdicts; idx0 is never submitted
        _submit2(1);
        _submit2(2);
        _submit2(3);
        _attest2(1, true);
        _attest2(2, false);
        _attest2(3, true);
        assertTrue(evr.acceptedSeenAtLock(), "verifierAccepted is set before lockObligation");
        vm.prank(funder);
        t2.appeal(tid, 2);
        vm.prank(funder);
        t2.appeal(tid, 3);

        // finalize (matured, unchallenged)
        skip(CHALLENGE);
        t2.finalize(tid, 1);
        _assertObserved(1, M_PASSED);
        assertTrue(evr.finalizedMaskAtLastUnlock() & (1 << 1) != 0, "registry saw idx1 finalized");

        // arbiter resolution
        vm.prank(arbiter);
        t2.resolveAppeal(tid, 2, true);
        _assertObserved(2, M_PASSED);
        assertTrue(evr.finalizedMaskAtLastUnlock() & (1 << 2) != 0, "registry saw idx2 finalized");

        // expired appeal
        skip(APPEAL_WINDOW);
        t2.resolveExpiredAppeal(tid, 3);
        _assertObserved(3, M_PASSED);
        assertTrue(evr.finalizedMaskAtLastUnlock() & (1 << 3) != 0, "registry saw idx3 finalized");

        // missed submission
        t2.finalizeMissed(tid, 0);
        _assertObserved(0, M_MISSED);
        assertEq(evr.finalizedMaskAtLastUnlock(), 0xF);

        // no re-entry ever succeeded, and every hook was actually exercised
        assertEq(evil.reenterTried(), 16);
        assertEq(evil.reenterOk(), 0, "stream callback could not re-enter");
        assertEq(evr.unlocks(), 4);
        assertEq(evr.reenterTried(), 48);
        assertEq(evr.reenterOk(), 0, "verifier registry could not re-enter");

        // a second finalization of any milestone is impossible and never calls back again
        vm.expectRevert(PulseTaskV3.WrongStatus.selector);
        t2.finalize(tid, 1);
        vm.prank(arbiter);
        vm.expectRevert(PulseTaskV3.WrongStatus.selector);
        t2.resolveAppeal(tid, 2, false);
        vm.expectRevert(PulseTaskV3.WrongStatus.selector);
        t2.resolveExpiredAppeal(tid, 3);
        vm.expectRevert(PulseTaskV3.WrongStatus.selector);
        t2.finalizeMissed(tid, 0);
        for (uint256 i; i < 4; ++i) {
            assertEq(evil.callbacks(i), 1);
        }
    }

    function test_Cei_PassedAndFailedAreReportedToTheCallbackAccurately() public {
        _deploy(_ms(2, 1 days, 2 days));
        _submit2(0);
        _submit2(1);
        _attest2(0, true);
        _attest2(1, false);
        skip(CHALLENGE);
        t2.finalize(tid, 0);
        t2.finalize(tid, 1);
        assertTrue(evil.lastPassed(0));
        assertFalse(evil.lastPassed(1));
        assertEq(uint256(evil.obsStatus(0)), M_PASSED);
        assertEq(uint256(evil.obsStatus(1)), uint256(MilestoneStatus.Failed));
        assertEq(t2.approvedBps(tid), 5000);
    }

    // ── closeTask (stream-initiated) ─────────────────────────────────────────

    function test_Cei_CloseTask_OverdueMissedIsFinalBeforeCallback_FutureCancelledWithoutCallback() public {
        MilestoneInput[] memory ms = new MilestoneInput[](2);
        ms[0] = MilestoneInput(keccak256("a"), "ipfs://a", 5000, uint64(block.timestamp + 1 days), uint64(block.timestamp + 2 days));
        ms[1] = MilestoneInput(keccak256("b"), "ipfs://b", 5000, uint64(block.timestamp + 5 days), uint64(block.timestamp + 6 days));
        _deploy(ms);
        vm.warp(t2.getMilestone(tid, 0).submitBy + 1);

        uint256 cancelled = evil.close(tid);
        assertEq(cancelled, 2, "only the future milestone is cancelled");
        _assertObserved(0, M_MISSED);
        assertEq(evil.callbacks(1), 0, "cancelled milestones never call back");
        assertEq(uint256(t2.getMilestone(tid, 1).status), uint256(MilestoneStatus.Cancelled));
        assertTrue(t2.getMilestone(tid, 1).finalized);
        assertFalse(t2.getTask(tid).active);
        assertEq(evil.reenterOk(), 0);
        assertEq(evr.reenterOk(), 0);

        // closing again, or touching a closed milestone, cannot finalize anything twice
        vm.expectRevert(PulseTaskV3.TaskClosed.selector);
        evil.close(tid);
        vm.expectRevert(PulseTaskV3.WrongStatus.selector);
        t2.finalizeMissed(tid, 0);
        assertEq(evil.callbacks(0), 1);
    }

    // ── verifier slash path (silence) ────────────────────────────────────────

    function test_Cei_SilenceSlash_StatusIsAppealedBeforeTheRegistryIsCalled() public {
        _deploy(_ms(2, 1 days, 2 days));
        _submit2(0);
        _submit2(1);
        _attest2(1, true); // accepts verification; idx0 stays Submitted without a verdict
        vm.warp(t2.getMilestone(tid, 0).verdictBy + 1);

        t2.finalizeMissed(tid, 0);

        assertEq(evr.slashes(), 1);
        assertEq(evr.appealedMaskAtSlash() & 1, 1, "milestone was already Appealed when the registry saw the slash");
        assertEq(uint256(t2.getMilestone(tid, 0).status), M_APPEALED);
        assertFalse(t2.getMilestone(tid, 0).finalized);
        assertGt(t2.appealedAt(tid, 0), 0);
        assertEq(evr.reenterOk(), 0, "registry could not re-enter during the slash");
        assertGt(evr.reenterTried(), 0);
        assertEq(evil.callbacks(0), 0, "silence escalation is not a finalization");

        // the escalated milestone still resolves exactly once afterwards
        skip(APPEAL_WINDOW);
        t2.resolveExpiredAppeal(tid, 0);
        _assertObserved(0, uint256(MilestoneStatus.Failed));
        vm.expectRevert(PulseTaskV3.WrongStatus.selector);
        t2.resolveExpiredAppeal(tid, 0);
        assertEq(evil.callbacks(0), 1);
    }
}
