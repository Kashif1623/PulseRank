// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Vm} from "forge-std/Vm.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {PulseV3R3Base, ReceiptHookStub} from "./PulseV3.R3Base.t.sol";
import {
    PulseStreamV3, PulseTaskV3, PulseScoreV3, PulseModuleRegistry, IRegistryV3, IVerifierRegistry, StreamParams,
    MilestoneInput, StreamStatus
} from "./PulseV3.Base.t.sol";
import {IReceiptModule} from "../../v3/IPulseV3.sol";

/// @dev Review round 3 (5): receipt module hook. Called for new streams only, snapshot per stream, best-effort,
///      gas-capped, skipped for a zero module, never blocks custody.
contract PulseV3R3HookTest is PulseV3R3Base {
    ReceiptHookStub internal hookA;
    ReceiptHookStub internal hookB;

    function setUp() public override {
        super.setUp();
        _registerVerifier(verifier, 10_000_000);
        hookA = new ReceiptHookStub();
        hookB = new ReceiptHookStub();
    }

    function _install(ReceiptHookStub h) internal {
        _swapModule(RECEIPT_SLOT, address(h));
    }

    // ── new streams only / old streams keep their module ─────────────────────

    function test_Hook_CalledForNewStreamsOnly() public {
        uint256 old = _propose(TOTAL, DURATION); // snapshots the bootstrap receipt stub
        _install(hookA);
        assertEq(hookA.count(), 0, "installing a module notifies nothing retroactively");

        vm.recordLogs();
        uint256 nw = _propose(TOTAL, DURATION);
        Vm.Log[] memory l = vm.getRecordedLogs();
        HitRec[] memory h = _hits(l, address(hookA));
        assertEq(h.length, 1);
        assertEq(h[0].kind, 0);
        assertEq(h[0].streamId, nw);
        assertEq(h[0].caller, address(stream));
        assertEq(h[0].digest, stream.fundingReceiptHash(nw), "hook gets the canonical stored digest");
        assertGt(h[0].gasSeen, 0);
        assertLe(h[0].gasSeen, 100_000, "hook gas is capped");
        assertEq(_hookFailsAny(l, nw), 0);

        assertEq(_st(old).receiptModule, address(receiptStub));
        assertEq(_st(old).receiptVersion, 1);
        assertEq(_st(nw).receiptModule, address(hookA));
        assertEq(_st(nw).receiptVersion, 2);

        // the old stream settles against its own (hook-less) module: failure is reported, new module untouched
        vm.prank(agent);
        stream.acceptStream(old);
        skip(DURATION);
        vm.recordLogs();
        vm.prank(funder);
        stream.settleStream(old);
        l = vm.getRecordedLogs();
        assertEq(hookA.count(), 1, "old stream never calls the new module");
        assertEq(_hookFails(l, old, IReceiptModule.onSettlementReceipt.selector), 1);
        assertEq(_pend(agent), _earned(TOTAL, DURATION, DURATION));

        // the new stream settles against the new module
        vm.prank(agent);
        stream.acceptStream(nw);
        skip(DURATION);
        vm.recordLogs();
        vm.prank(funder);
        stream.settleStream(nw);
        l = vm.getRecordedLogs();
        h = _hits(l, address(hookA));
        assertEq(h.length, 1);
        assertEq(h[0].kind, 1);
        assertEq(h[0].streamId, nw);
        assertEq(h[0].digest, stream.settlementReceiptHash(nw));
        assertEq(_hookFailsAny(l, nw), 0);
    }

    function test_Hook_EachStreamKeepsTheModuleItWasCreatedWith() public {
        _install(hookA);
        uint256 a = _active(TOTAL, DURATION);
        _install(hookB);
        uint256 b = _active(TOTAL, DURATION);
        assertEq(_st(a).receiptModule, address(hookA));
        assertEq(_st(a).receiptVersion, 2);
        assertEq(_st(b).receiptModule, address(hookB));
        assertEq(_st(b).receiptVersion, 3);
        assertEq(hookA.count(), 1);
        assertEq(hookB.count(), 1);

        skip(DURATION);
        vm.recordLogs();
        vm.prank(funder);
        stream.settleStream(a);
        vm.prank(funder);
        stream.settleStream(b);
        Vm.Log[] memory l = vm.getRecordedLogs();
        HitRec[] memory ha = _hits(l, address(hookA));
        HitRec[] memory hb = _hits(l, address(hookB));
        assertEq(ha.length, 1);
        assertEq(ha[0].streamId, a);
        assertEq(ha[0].kind, 1);
        assertEq(hb.length, 1);
        assertEq(hb[0].streamId, b);
        assertEq(hb[0].kind, 1);
    }

    function test_Hook_OldModuleTurnedHostile_OnlyAffectsItsOwnStreams() public {
        _install(hookA);
        uint256 a = _active(TOTAL, DURATION);
        _install(hookB);
        uint256 b = _active(TOTAL, DURATION);
        hookA.setMode(ReceiptHookStub.Mode.Revert);
        skip(DURATION);
        vm.recordLogs();
        vm.prank(funder);
        stream.settleStream(a);
        vm.prank(funder);
        stream.settleStream(b);
        Vm.Log[] memory l = vm.getRecordedLogs();
        assertEq(_hookFails(l, a, IReceiptModule.onSettlementReceipt.selector), 1);
        assertEq(_hookFailsAny(l, b), 0);
        assertEq(_pend(agent), 2 * _earned(TOTAL, DURATION, DURATION));
        assertEq(hookB.count(), 2);
    }

    function test_Hook_TaskStreamReceivesFundingTrancheAndSettlementInOrder() public {
        _install(hookA);
        vm.recordLogs();
        (uint256 sid, uint256 tid) = _activeTask(verifier, true);
        _finishMilestone(tid, 0, true);
        vm.prank(funder);
        stream.triggerReclaim(sid); // closes tranche 1 (cancelled), then writes the core receipt
        Vm.Log[] memory l = vm.getRecordedLogs();
        HitRec[] memory h = _hits(l, address(hookA));
        assertEq(h.length, 4);
        assertEq(h[0].kind, 0);
        assertEq(h[0].digest, stream.fundingReceiptHash(sid));
        assertEq(h[1].kind, 2);
        assertEq(h[1].idx, 0);
        assertEq(h[1].digest, stream.trancheReceiptHash(sid, 0));
        assertEq(h[2].kind, 2);
        assertEq(h[2].idx, 1);
        assertEq(h[2].digest, stream.trancheReceiptHash(sid, 1));
        assertEq(h[3].kind, 1);
        assertEq(h[3].digest, stream.settlementReceiptHash(sid));
        for (uint256 i; i < h.length; ++i) {
            assertEq(h[i].streamId, sid);
            assertEq(h[i].caller, address(stream));
            assertLe(h[i].gasSeen, 100_000);
        }
        assertEq(_hookFailsAny(l, sid), 0);
    }

    function test_Hook_CancelProposalNotifiesSettlement() public {
        _install(hookA);
        uint256 sid = _propose(TOTAL, DURATION);
        vm.recordLogs();
        vm.prank(funder);
        stream.cancelProposal(sid);
        HitRec[] memory h = _hits(vm.getRecordedLogs(), address(hookA));
        assertEq(h.length, 1);
        assertEq(h[0].kind, 1);
        assertEq(h[0].digest, stream.settlementReceiptHash(sid));
    }

    // ── failure never blocks custody ─────────────────────────────────────────

    function _custody(ReceiptHookStub.Mode m) internal {
        hookA.setMode(m);
        _install(hookA);
        vm.recordLogs();

        uint256 s1 = _active(TOTAL, DURATION);
        skip(HB_INTERVAL);
        vm.prank(agent);
        stream.sendHeartbeat(s1, bytes32("hb"));
        skip(DURATION - HB_INTERVAL);
        vm.prank(funder);
        stream.settleStream(s1);

        uint256 s2 = _propose(TOTAL, DURATION);
        vm.prank(funder);
        stream.cancelProposal(s2);

        uint256 s3 = _active(TOTAL, DURATION);
        _warpTimeout(s3);
        vm.prank(keeper);
        stream.cancelTimedOutStream(s3);

        (uint256 s4, uint256 t4) = _activeTask(verifier, true);
        _finishMilestone(t4, 0, true);

        Vm.Log[] memory l = vm.getRecordedLogs();
        assertEq(hookA.count(), 0, "no successful hook call");
        assertEq(_hits(l, address(hookA)).length, 0);
        for (uint256 i; i < 4; ++i) {
            uint256 sid = i == 0 ? s1 : i == 1 ? s2 : i == 2 ? s3 : s4;
            assertEq(_hookFails(l, sid, IReceiptModule.onFundingReceipt.selector), 1, "funding hook failure");
        }
        assertEq(_hookFails(l, s1, IReceiptModule.onSettlementReceipt.selector), 1);
        assertEq(_hookFails(l, s2, IReceiptModule.onSettlementReceipt.selector), 1);
        assertEq(_hookFails(l, s3, IReceiptModule.onSettlementReceipt.selector), 1);
        assertEq(_hookFails(l, s4, IReceiptModule.onTrancheReceipt.selector), 1);

        uint256 e1 = _earned(TOTAL, DURATION, DURATION);
        uint256 e3 = _earned(TOTAL, DURATION, TIMEOUT_DELTA);
        assertEq(_pend(agent), e1 + e3 + 3_000_000);
        assertEq(_pend(funder), (TOTAL - e1) + TOTAL + (TOTAL - e3));
        // the receipts themselves were still written canonically
        assertTrue(stream.fundingReceiptHash(s1) != bytes32(0));
        assertTrue(stream.settlementReceiptHash(s1) != bytes32(0));
        assertTrue(stream.settlementReceiptHash(s2) != bytes32(0));
        assertTrue(stream.trancheReceiptHash(s4, 0) != bytes32(0));
        _assertSolvent();
    }

    function test_Hook_RevertingModule_NeverBlocksCustody() public {
        _custody(ReceiptHookStub.Mode.Revert);
    }

    function test_Hook_GasBurningModule_NeverBlocksCustody() public {
        _custody(ReceiptHookStub.Mode.Burn);
    }

    function test_Hook_BurnedGasIsCappedNearOneHookBudget() public {
        _install(hookA);
        uint256 snap = vm.snapshotState();
        uint256 g = gasleft();
        vm.prank(funder);
        stream.proposeStream(_p(TOTAL, DURATION));
        uint256 gasOk = g - gasleft();
        vm.revertToState(snap);

        hookA.setMode(ReceiptHookStub.Mode.Burn);
        g = gasleft();
        vm.prank(funder);
        stream.proposeStream(_p(TOTAL, DURATION));
        uint256 gasBurn = g - gasleft();
        assertGt(gasBurn, gasOk);
        assertLt(gasBurn - gasOk, 120_000, "a burning hook costs at most its 100k budget");
    }

    function test_Hook_ModuleWithoutCode_EmitsFailureAndSettlesNormally() public {
        _install(hookA);
        uint256 sid = _active(TOTAL, DURATION);
        vm.etch(address(hookA), hex"");
        skip(DURATION);
        vm.recordLogs();
        vm.prank(funder);
        stream.settleStream(sid);
        Vm.Log[] memory l = vm.getRecordedLogs();
        assertEq(_hookFails(l, sid, IReceiptModule.onSettlementReceipt.selector), 1);
        assertEq(_pend(agent), _earned(TOTAL, DURATION, DURATION));
        _assertSolvent();
    }

    // ── zero module ──────────────────────────────────────────────────────────

    /// @dev A stack whose module registry has no RECEIPT slot, so new streams snapshot a zero receipt module.
    function _bareStack() internal returns (PulseStreamV3 s2, PulseTaskV3 t2) {
        PulseModuleRegistry m2 = new PulseModuleRegistry(owner, ADMIN_DELAY);
        PulseScoreV3 sc2 = new PulseScoreV3(owner, IRegistryV3(address(registry)), address(0), ADMIN_DELAY, address(this));
        t2 = new PulseTaskV3(
            owner, IRegistryV3(address(registry)), IVerifierRegistry(address(verifiers)), CHALLENGE, ADMIN_DELAY,
            SILENCE_SLASH, EQUIV_SLASH, address(this), APPEAL_WINDOW, EVIDENCE
        );
        vm.startPrank(owner);
        m2.proposeModule(SCORE_SLOT, address(sc2));
        m2.proposeModule(TASK_SLOT, address(t2));
        vm.stopPrank();
        skip(ADMIN_DELAY);
        vm.startPrank(owner);
        m2.commitModule(SCORE_SLOT);
        m2.commitModule(TASK_SLOT);
        vm.stopPrank();
        s2 = new PulseStreamV3(owner, IERC20(address(usdc)), IRegistryV3(address(registry)), policy, m2, ADMIN_DELAY, address(this));
        address[] memory w = new address[](1);
        w[0] = address(s2);
        sc2.bootstrapWriters(w);
        t2.bootstrapStream(address(s2));
        vm.prank(funder);
        usdc.approve(address(s2), type(uint256).max);
        vm.prank(agent);
        usdc.approve(address(s2), type(uint256).max);
    }

    function test_Hook_ZeroModule_SkipsTheHookEverywhere() public {
        (PulseStreamV3 s2, PulseTaskV3 t2) = _bareStack();
        vm.recordLogs();

        vm.prank(funder);
        uint256 sid = s2.proposeStream(_p(TOTAL, DURATION));
        assertEq(s2.getStream(sid).receiptModule, address(0));
        assertEq(s2.getStream(sid).receiptVersion, 0);
        assertTrue(s2.fundingReceiptHash(sid) != bytes32(0));
        vm.prank(agent);
        s2.acceptStream(sid);
        skip(DURATION);
        vm.prank(funder);
        s2.settleStream(sid);
        assertEq(s2.getStream(sid).receiptModule, address(0));
        assertTrue(s2.settlementReceiptHash(sid) != bytes32(0));

        // task stream: tranche receipts also skip the hook
        MilestoneInput[] memory ms = _ms1();
        vm.prank(funder);
        (uint256 sid2, uint256 tid2) = s2.proposeStreamWithTask(_taskParams(4000, 10_000_000, 2 days), funder, false, ms);
        vm.prank(agent);
        s2.acceptStream(sid2);
        vm.warp(t2.getMilestone(tid2, 0).submitBy + 1);
        t2.finalizeMissed(tid2, 0);
        assertTrue(s2.trancheReceiptHash(sid2, 0) != bytes32(0));

        Vm.Log[] memory l = vm.getRecordedLogs();
        assertFalse(_hasTopic(l, HOOK_FAIL_T), "a zero module is skipped, not reported as a failure");
        uint256 e = _earned(TOTAL, DURATION, DURATION);
        assertEq(s2.pendingPayouts(agent), e);
        assertEq(s2.pendingPayouts(funder), (TOTAL - e) + 6_000_000);
    }
}
