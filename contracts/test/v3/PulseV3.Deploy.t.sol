// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {
    PulseV3Base, PulseStreamV3, PulsePolicy, PulseModuleRegistry, PulseRegistryV3, PulseScoreV3, PulseTaskV3,
    PulseVerifierRegistry, PulseOnboardingRouter, IERC20, IRegistryV3, IVerifierRegistry, IStreamV3
} from "./PulseV3.Base.t.sol";

/// @dev (A) Deployment wiring: bootstrap / set-once functions, module slots, policy 1 defaults.
contract PulseV3DeployTest is PulseV3Base {
    // ── bootstrap / set-once wiring ──────────────────────────────────────────

    function test_Wiring_ScoreWriterIsStreamOnly() public view {
        assertTrue(score.writers(address(stream)));
        assertFalse(score.writers(address(task)));
        assertFalse(score.writers(address(router)));
        assertEq(score.bootstrapper(), address(0));
    }

    function test_Wiring_TaskStreamSetOnce() public {
        assertEq(task.stream(), address(stream));
        assertEq(task.bootstrapper(), address(0));
        vm.expectRevert(PulseTaskV3.NotAuthorized.selector);
        task.bootstrapStream(address(0xBEEF));
    }

    function test_Wiring_VerifierSlasherIsTask() public {
        assertEq(verifiers.slasher(), address(task));
        assertEq(verifiers.bootstrapper(), address(0));
        vm.expectRevert(PulseVerifierRegistry.NotAuthorized.selector);
        verifiers.bootstrapSlasher(address(0xBEEF));
    }

    function test_Wiring_RouterSetOnce() public {
        assertEq(stream.router(), address(router));
        assertEq(stream.bootstrapper(), address(0));
        vm.expectRevert(PulseStreamV3.NotAuthorized.selector);
        stream.bootstrapRouter(address(0xBEEF));
    }

    function test_Wiring_SecondBootstrapScoreWritersReverts() public {
        address[] memory w = new address[](1);
        w[0] = address(0xBEEF);
        vm.expectRevert(PulseScoreV3.NotAuthorized.selector);
        score.bootstrapWriters(w);
    }

    function test_Wiring_OnlyBootstrapperMayBootstrap() public {
        PulseScoreV3 s2 = new PulseScoreV3(owner, IRegistryV3(address(registry)), address(0), 0, keeper);
        address[] memory w = new address[](1);
        w[0] = address(stream);
        vm.expectRevert(PulseScoreV3.NotAuthorized.selector);
        s2.bootstrapWriters(w); // this contract is not `keeper`
        vm.prank(keeper);
        s2.bootstrapWriters(w);
        assertTrue(s2.writers(address(stream)));
    }

    function test_Wiring_ZeroBootstrapperDisablesBootstrap() public {
        PulseScoreV3 s2 = new PulseScoreV3(owner, IRegistryV3(address(registry)), address(0), 0, address(0));
        address[] memory w = new address[](1);
        w[0] = address(stream);
        vm.expectRevert(PulseScoreV3.NotAuthorized.selector);
        s2.bootstrapWriters(w);
    }

    function test_Wiring_BootstrapWritersRejectsBadInput() public {
        PulseScoreV3 s2 = new PulseScoreV3(owner, IRegistryV3(address(registry)), address(0), 0, address(this));
        address[] memory empty = new address[](0);
        vm.expectRevert(PulseScoreV3.InvalidWriterCount.selector);
        s2.bootstrapWriters(empty);
        address[] memory zero = new address[](1);
        vm.expectRevert(PulseScoreV3.ZeroAddress.selector);
        s2.bootstrapWriters(zero);
        address[] memory many = new address[](33);
        for (uint256 i; i < 33; ++i) many[i] = address(uint160(i + 1));
        vm.expectRevert(PulseScoreV3.InvalidWriterCount.selector);
        s2.bootstrapWriters(many);
    }

    function test_Wiring_BootstrapRejectsZeroTargets() public {
        PulseTaskV3 t2 = new PulseTaskV3(
            owner, IRegistryV3(address(registry)), IVerifierRegistry(address(verifiers)), 0, 0, 0, 0, address(this),
            APPEAL_WINDOW, EVIDENCE
        );
        vm.expectRevert(PulseTaskV3.ZeroAddress.selector);
        t2.bootstrapStream(address(0));
        PulseVerifierRegistry v2 = new PulseVerifierRegistry(owner, IERC20(address(usdc)), 0, 0, address(this), EVIDENCE);
        vm.expectRevert(PulseVerifierRegistry.ZeroAddress.selector);
        v2.bootstrapSlasher(address(0));
    }

    // ── module registry slots ────────────────────────────────────────────────

    function test_Modules_SlotsPointToDeployedModulesAtVersionOne() public view {
        (address m, uint256 v) = modules.currentModule(SCORE_SLOT);
        assertEq(m, address(score));
        assertEq(v, 1);
        (m, v) = modules.currentModule(TASK_SLOT);
        assertEq(m, address(task));
        assertEq(v, 1);
        (m, v) = modules.currentModule(DISPUTE_SLOT);
        assertEq(m, address(disputeStub));
        (m, v) = modules.currentModule(RECEIPT_SLOT);
        assertEq(m, address(receiptStub));
    }

    function test_Modules_StreamAliasesReadCurrentSlots() public view {
        assertEq(stream.scoreContract(), address(score));
        assertEq(stream.taskContract(), address(task));
        assertEq(stream.disputeContract(), address(disputeStub));
    }

    function test_Modules_UnsetSlotIsZero() public view {
        (address m, uint256 v) = modules.currentModule(keccak256("PROJECT"));
        assertEq(m, address(0));
        assertEq(v, 0);
    }

    function test_Modules_HistoryReadable() public {
        (address m,) = modules.currentModule(SCORE_SLOT);
        PulseModuleRegistry.ModuleVersion memory mv = modules.moduleAt(SCORE_SLOT, 1);
        assertEq(mv.module, m);
        assertEq(mv.activatedAt, T0 + ADMIN_DELAY);
        vm.expectRevert(PulseModuleRegistry.UnknownVersion.selector);
        modules.moduleAt(SCORE_SLOT, 0);
        vm.expectRevert(PulseModuleRegistry.UnknownVersion.selector);
        modules.moduleAt(SCORE_SLOT, 2);
    }

    // ── policy 1 defaults: penalty 0, bond 0 ─────────────────────────────────

    function test_Policy_DefaultsArePenaltyZeroBondZero() public view {
        assertEq(policy.currentPolicyId(), 1);
        PulsePolicy.Policy memory p = policy.getPolicy(1);
        assertEq(p.penaltyBps, 0);
        assertEq(p.keeperBountyBps, 4000);
        assertEq(p.keeperFixedFee, 0);
        assertEq(p.bondMinAmount, 0);
        assertEq(p.bondBps, 0);
        assertEq(p.minStreamAmount, 200_000);
        assertEq(p.minDuration, 1);
        assertEq(p.maxDuration, 365 days);
        assertFalse(policy.hasPendingPolicy());
    }

    function test_Policy_UnknownIdsRevert() public {
        vm.expectRevert(PulsePolicy.UnknownPolicy.selector);
        policy.getPolicy(0);
        vm.expectRevert(PulsePolicy.UnknownPolicy.selector);
        policy.getPolicy(2);
    }

    function test_Policy_FirstStreamSnapshotsDefaults() public {
        uint256 sid = _propose(TOTAL, DURATION);
        IStreamV3.Stream memory s = _st(sid);
        assertEq(s.policyId, 1);
        assertEq(s.penaltyBps, 0);
        assertEq(s.keeperBountyBps, 4000);
        assertEq(s.keeperFixedFee, 0);
        assertEq(s.agentBond, 0);
    }

    function test_Policy_ConstructorValidation() public {
        vm.expectRevert(PulsePolicy.InvalidPolicy.selector);
        new PulsePolicy(owner, 0, 0, 100); // min duration zero
        vm.expectRevert(PulsePolicy.InvalidPolicy.selector);
        new PulsePolicy(owner, 0, 200, 100); // min > max
        vm.expectRevert(PulsePolicy.InvalidPolicy.selector);
        new PulsePolicy(owner, 0, 1, 366 days);
        vm.expectRevert(PulsePolicy.InvalidDelay.selector);
        new PulsePolicy(owner, 31 days, 1, 100);
    }

    // ── stream core configuration ────────────────────────────────────────────

    function test_Stream_Config() public view {
        assertEq(address(stream.usdc()), address(usdc));
        assertEq(stream.USDC(), address(usdc));
        assertEq(address(stream.registry()), address(registry));
        assertEq(address(stream.policy()), address(policy));
        assertEq(address(stream.modules()), address(modules));
        assertEq(stream.adminDelay(), ADMIN_DELAY);
        assertEq(stream.owner(), owner);
        assertEq(stream.nextStreamId(), 1);
        assertEq(stream.treasury(), address(0));
        assertFalse(stream.intakePaused());
        assertEq(stream.MIN_AMOUNT(), 200_000);
        assertEq(stream.PENALTY_BPS(), 0);
        assertEq(address(stream.streamViews().core()), address(stream));
    }

    function test_Stream_DefaultModeConfigsMatchV2() public view {
        (uint256 hb, uint256 gr) = stream.getModeConfig(1);
        assertEq(hb, 300);
        assertEq(gr, 600);
        (hb, gr) = stream.getModeConfig(2);
        assertEq(hb, 1800);
        assertEq(gr, 1800);
        (hb, gr) = stream.getModeConfig(3);
        assertEq(hb, 3600);
        assertEq(gr, 7200);
    }

    function test_Stream_ConstructorReverts() public {
        IERC20 u = IERC20(address(usdc));
        IRegistryV3 r = IRegistryV3(address(registry));
        vm.expectRevert(PulseStreamV3.ZeroAddress.selector);
        new PulseStreamV3(owner, IERC20(address(0)), r, policy, modules, 0, address(0));
        vm.expectRevert(PulseStreamV3.ZeroAddress.selector);
        new PulseStreamV3(owner, u, IRegistryV3(address(0)), policy, modules, 0, address(0));
        vm.expectRevert(PulseStreamV3.ZeroAddress.selector);
        new PulseStreamV3(owner, u, r, PulsePolicy(address(0xDEAD)), modules, 0, address(0)); // no code
        vm.expectRevert(PulseStreamV3.ZeroAddress.selector);
        new PulseStreamV3(owner, u, r, policy, PulseModuleRegistry(address(0xDEAD)), 0, address(0));
        vm.expectRevert(PulseStreamV3.InvalidDelay.selector);
        new PulseStreamV3(owner, u, r, policy, modules, 31 days, address(0));
        vm.expectRevert(); // OwnableInvalidOwner
        new PulseStreamV3(address(0), u, r, policy, modules, 0, address(0));
    }

    function test_Stream_LibraryLinkedSoProposalWorks() public {
        // PulseStreamLogic is an external library: any proposal executes through the linked address.
        uint256 sid = _propose(TOTAL, DURATION);
        assertEq(sid, 1);
        assertEq(_bal(address(stream)), TOTAL);
    }

    function test_Stream_RuntimeSizeUnderLimit() public view {
        assertLt(address(stream).code.length, 24_000); // ~23,440 bytes today; keep headroom below EIP-170
        assertLt(address(task).code.length, 24_576);
        assertLt(address(registry).code.length, 24_576);
        assertLt(address(score).code.length, 24_576);
        assertLt(address(verifiers).code.length, 24_576);
        assertLt(address(router).code.length, 24_576);
    }

    // ── other constructors ───────────────────────────────────────────────────

    function test_Constructors_Bounds() public {
        vm.expectRevert(PulseRegistryV3.InvalidDelay.selector);
        new PulseRegistryV3(owner, 8 days);
        vm.expectRevert(PulseModuleRegistry.InvalidDelay.selector);
        new PulseModuleRegistry(owner, 31 days);
        vm.expectRevert(PulseScoreV3.InvalidDelay.selector);
        new PulseScoreV3(owner, IRegistryV3(address(registry)), address(0), 31 days, address(0));
        vm.expectRevert(PulseScoreV3.ZeroAddress.selector);
        new PulseScoreV3(owner, IRegistryV3(address(0)), address(0), 0, address(0));
        vm.expectRevert(PulseVerifierRegistry.InvalidDelay.selector);
        new PulseVerifierRegistry(owner, IERC20(address(usdc)), 0, 61 days, address(0), EVIDENCE);
        vm.expectRevert(PulseVerifierRegistry.InvalidDelay.selector);
        new PulseVerifierRegistry(owner, IERC20(address(usdc)), 0, 0, address(0), 1 hours); // window < 1 day
        vm.expectRevert(PulseVerifierRegistry.ZeroAddress.selector);
        new PulseVerifierRegistry(owner, IERC20(address(0)), 0, 0, address(0), EVIDENCE);
    }

    function test_Constructors_TaskBounds() public {
        IRegistryV3 r = IRegistryV3(address(registry));
        IVerifierRegistry v = IVerifierRegistry(address(verifiers));
        vm.expectRevert(PulseTaskV3.InvalidDelay.selector);
        new PulseTaskV3(owner, r, v, 31 days, 0, 0, 0, address(0), APPEAL_WINDOW, EVIDENCE); // challenge too long
        vm.expectRevert(PulseTaskV3.InvalidDelay.selector);
        new PulseTaskV3(owner, r, v, 0, 31 days, 0, 0, address(0), APPEAL_WINDOW, EVIDENCE); // admin delay
        vm.expectRevert(PulseTaskV3.InvalidDelay.selector);
        new PulseTaskV3(owner, r, v, 0, 0, 0, 0, address(0), 6 days, EVIDENCE); // appeal window < 7d
        vm.expectRevert(PulseTaskV3.InvalidDelay.selector);
        new PulseTaskV3(owner, r, v, 0, 0, 0, 0, address(0), 61 days, EVIDENCE);
        vm.expectRevert(PulseTaskV3.InvalidDelay.selector);
        new PulseTaskV3(owner, r, v, 0, 0, 0, 0, address(0), APPEAL_WINDOW, 2 days); // != verifier registry window
        vm.expectRevert(PulseTaskV3.ZeroAddress.selector);
        new PulseTaskV3(owner, IRegistryV3(address(0)), v, 0, 0, 0, 0, address(0), APPEAL_WINDOW, EVIDENCE);
    }

    function test_Router_ConstructorRejectsZero() public {
        vm.expectRevert(PulseOnboardingRouter.ZeroAddress.selector);
        new PulseOnboardingRouter(IRegistryV3(address(0)), IStreamV3(address(stream)));
        vm.expectRevert(PulseOnboardingRouter.ZeroAddress.selector);
        new PulseOnboardingRouter(IRegistryV3(address(registry)), IStreamV3(address(0)));
    }

    // ── ownership: Ownable2Step, renounce disabled ───────────────────────────

    function test_Ownership_TwoStepTransfer() public {
        vm.prank(owner);
        stream.transferOwnership(keeper);
        assertEq(stream.owner(), owner); // not yet
        vm.prank(stranger);
        vm.expectRevert();
        stream.acceptOwnership();
        vm.prank(keeper);
        stream.acceptOwnership();
        assertEq(stream.owner(), keeper);
    }

    function test_Ownership_RenounceDisabledEverywhere() public {
        vm.startPrank(owner);
        vm.expectRevert(PulseStreamV3.RenounceDisabled.selector);
        stream.renounceOwnership();
        vm.expectRevert(PulseTaskV3.RenounceDisabled.selector);
        task.renounceOwnership();
        vm.expectRevert(PulseRegistryV3.RenounceDisabled.selector);
        registry.renounceOwnership();
        vm.expectRevert(PulseScoreV3.RenounceDisabled.selector);
        score.renounceOwnership();
        vm.expectRevert(PulseVerifierRegistry.RenounceDisabled.selector);
        verifiers.renounceOwnership();
        vm.expectRevert(PulsePolicy.RenounceDisabled.selector);
        policy.renounceOwnership();
        vm.expectRevert(PulseModuleRegistry.RenounceDisabled.selector);
        modules.renounceOwnership();
        vm.stopPrank();
        assertEq(stream.owner(), owner);
    }
}
