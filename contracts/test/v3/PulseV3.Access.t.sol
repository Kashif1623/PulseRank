// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {
    PulseV3Base, PulseStreamV3, PulseScoreV3, PulseTaskV3, PulseVerifierRegistry, PulsePolicy, StreamParams,
    StreamStatus, IRegistryV3, IVerifierRegistry
} from "./PulseV3.Base.t.sol";

/// @dev (A) access control and custody: nobody can divert funds, admins cannot touch escrow,
///      renounce is disabled everywhere, bootstrap functions are one-shot.
contract PulseV3AccessTest is PulseV3Base {
    address internal carol = makeAddr("carol");

    function setUp() public override {
        super.setUp();
        _registerVerifier(verifier, 10_000_000);
    }

    // ── helpers ──────────────────────────────────────────────────────────────

    function _setGuardian(address g) internal {
        vm.prank(owner);
        stream.proposeGuardian(g);
        vm.warp(vm.getBlockTimestamp() + ADMIN_DELAY);
        vm.prank(owner);
        stream.commitGuardian();
    }

    function _expectOnlyOwner(address target, bytes memory data) internal {
        address[3] memory callers = [stranger, guardian, agent];
        for (uint256 i; i < callers.length; ++i) {
            vm.prank(callers[i]);
            (bool ok, bytes memory ret) = target.call(data);
            assertFalse(ok, "non-owner call must revert");
            assertEq(ret, abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, callers[i]));
        }
    }

    function _expectFails(address caller, address target, bytes memory data) internal {
        vm.prank(caller);
        (bool ok,) = target.call(data);
        assertFalse(ok, "call must revert");
    }

    // ── no third party can divert funds ──────────────────────────────────────

    function test_Stranger_CannotTouchAnyoneElsesStream() public {
        (uint256 sid, uint256 tid) = _activeTask(verifier, true);
        uint256 pid = _propose(TOTAL, DURATION); // a second, still-Proposed stream
        _submit(tid, 0);
        uint256 bal0 = _bal(address(stream));
        uint256 acc0 = stream.accountedBalance();
        vm.warp(vm.getBlockTimestamp() + HB_INTERVAL);

        address s = address(stream);
        address t = address(task);
        bytes[11] memory sCalls = [
            abi.encodeCall(stream.acceptStream, (pid)),
            abi.encodeCall(stream.cancelProposal, (pid)),
            abi.encodeCall(stream.sendHeartbeat, (sid, bytes32(0))),
            abi.encodeCall(stream.pauseStream, (sid)),
            abi.encodeCall(stream.unpauseStream, (sid)),
            abi.encodeCall(stream.triggerReclaim, (sid)),
            abi.encodeCall(stream.settleStream, (sid)),
            abi.encodeCall(stream.claimPayout, ()),
            abi.encodeCall(stream.onMilestoneFinal, (tid, 0, false)),
            abi.encodeCall(stream.proposeStreamFor, (stranger, _p(TOTAL, DURATION))),
            abi.encodeCall(stream.cancelTimedOutStream, (sid)) // not timed out
        ];
        for (uint256 i; i < sCalls.length; ++i) _expectFails(stranger, s, sCalls[i]);

        bytes[6] memory tCalls = [
            abi.encodeCall(task.submitDeliverable, (tid, 1, OUT, "x")),
            abi.encodeCall(task.appeal, (tid, 0)),
            abi.encodeCall(task.resolveAppeal, (tid, 0, false)),
            abi.encodeCall(task.closeTask, (tid)),
            abi.encodeCall(task.acceptVerification, (tid)),
            abi.encodeCall(task.attest, (tid, 0, OUT, false, bytes32(0), uint64(vm.getBlockTimestamp() + 1 days), bytes32(uint256(9)), hex"00"))
        ];
        for (uint256 i; i < tCalls.length; ++i) _expectFails(stranger, t, tCalls[i]);

        _expectFails(stranger, address(verifiers), abi.encodeCall(verifiers.slash, (verifier, 1_000_000, stranger)));
        _expectFails(stranger, address(verifiers), abi.encodeCall(verifiers.lockObligation, (verifier, 1)));
        _expectFails(stranger, address(verifiers), abi.encodeCall(verifiers.unlockObligation, (verifier, 1)));
        _expectFails(stranger, address(score), abi.encodeCall(score.recordTimeout, (agentId, 1)));
        _expectFails(stranger, address(score), abi.encodeCall(score.initAgent, (agentId)));

        assertEq(_bal(address(stream)), bal0);
        assertEq(stream.accountedBalance(), acc0);
        assertEq(_pend(stranger), 0);
        assertEq(uint256(_st(sid).status), uint256(StreamStatus.Active));
        assertEq(verifiers.bondOf(verifier), 10_000_000);
    }

    function test_Counterparty_CannotActForTheOtherSide() public {
        uint256 sid = _activeDefault();
        vm.warp(vm.getBlockTimestamp() + HB_INTERVAL);
        // the funder cannot heartbeat or accept for the agent; the agent cannot pause (funder-only)
        _expectFails(funder, address(stream), abi.encodeCall(stream.sendHeartbeat, (sid, bytes32(0))));
        _expectFails(agent, address(stream), abi.encodeCall(stream.pauseStream, (sid)));
        _expectFails(agent, address(stream), abi.encodeCall(stream.unpauseStream, (sid)));
        uint256 pid = _propose(TOTAL, DURATION);
        _expectFails(funder, address(stream), abi.encodeCall(stream.acceptStream, (pid)));
        _expectFails(agent, address(stream), abi.encodeCall(stream.cancelProposal, (pid)));
    }

    function test_TimeoutKeeper_IsPaidOnlyThePolicyBounty_NeverEscrow() public {
        uint256 sid = _active(10_000_000, DURATION);
        uint256 acc = stream.accountedBalance();
        _warpTimeout(sid);
        vm.prank(keeper);
        stream.cancelTimedOutStream(sid);
        assertEq(_pend(keeper), 0, "penalty is 0: the keeper earns nothing");
        uint256 earned = _st(sid).earnedAmount;
        assertGt(earned, 0);
        assertEq(_pend(agent), earned, "the agent keeps what it earned before the timeout");
        assertEq(_pend(funder), 10_000_000 - earned, "everything unearned goes to the funder");
        assertEq(stream.accountedBalance(), acc, "no value left the accounting");
        assertEq(_bal(address(stream)), stream.accountedBalance());
    }

    // ── claimPayout ──────────────────────────────────────────────────────────

    function test_ClaimPayout_PaysOnlyTheCaller() public {
        _setPolicy(_newPolicy(0, 4000, 0, 100_000, 0));
        uint256 sid = _activeDefault();
        vm.warp(vm.getBlockTimestamp() + DURATION / 2);
        vm.prank(funder);
        stream.settleStream(sid);
        uint256 half = _earned(TOTAL, DURATION, DURATION / 2);
        assertEq(_pend(agent), half + 100_000, "earned + bond");
        assertEq(_pend(funder), TOTAL - half);

        vm.prank(stranger);
        vm.expectRevert(PulseStreamV3.NoPayout.selector);
        stream.claimPayout();
        vm.prank(keeper);
        vm.expectRevert(PulseStreamV3.NoPayout.selector);
        stream.claimPayout();

        uint256 fb = _bal(funder);
        uint256 ab = _bal(agent);
        vm.prank(funder);
        stream.claimPayout();
        assertEq(_bal(funder) - fb, TOTAL - half);
        assertEq(_bal(agent), ab, "the agent's balance did not move");
        assertEq(_pend(agent), half + 100_000, "the agent's claim is untouched");
        vm.prank(funder);
        vm.expectRevert(PulseStreamV3.NoPayout.selector);
        stream.claimPayout();
        vm.prank(agent);
        stream.claimPayout();
        assertEq(_bal(agent) - ab, half + 100_000);
        assertEq(_bal(address(stream)), 0, "escrow fully distributed");
        assertEq(stream.accountedBalance(), 0);
    }

    function test_ClaimPayout_GoesToThePayoutAddressNotTheOwnerOrOperator() public {
        vm.prank(agent);
        registry.addOperator(agentId, operator);
        vm.prank(agent);
        registry.proposePayout(agentId, carol);
        vm.warp(vm.getBlockTimestamp() + PAYOUT_DELAY);
        vm.prank(agent);
        registry.commitPayout(agentId);
        uint256 sid = _activeDefault();
        vm.warp(vm.getBlockTimestamp() + DURATION);
        vm.prank(operator);
        stream.settleStream(sid);
        assertEq(_pend(carol), _earned(TOTAL, DURATION, DURATION));
        assertEq(_pend(agent), 0);
        assertEq(_pend(operator), 0);
        vm.prank(operator);
        vm.expectRevert(PulseStreamV3.NoPayout.selector);
        stream.claimPayout();
        vm.prank(agent);
        vm.expectRevert(PulseStreamV3.NoPayout.selector);
        stream.claimPayout();
        vm.prank(carol);
        stream.claimPayout();
        assertEq(_bal(carol), _earned(TOTAL, DURATION, DURATION));
    }

    function test_ClaimPayout_HasNoThirdPartyVariantsAndVerifierPayoutsAreSeparate() public {
        // no "claim for" / recipient-argument entry point exists on either custody contract
        _expectFails(stranger, address(stream), abi.encodeWithSignature("claimPayout(address)", funder));
        _expectFails(stranger, address(stream), abi.encodeWithSignature("claimFor(address)", funder));
        _expectFails(stranger, address(verifiers), abi.encodeWithSignature("claimPayout(address)", funder));
        vm.prank(stranger);
        vm.expectRevert(PulseVerifierRegistry.NoPayout.selector);
        verifiers.claimPayout();
    }

    // ── admin cannot move escrow or bonds ────────────────────────────────────

    function test_NoRescueLikeEntryPointExistsOnAnyContract() public {
        string[14] memory sigs = [
            "rescue(address,uint256)", "rescueTokens(address,uint256)", "withdraw(uint256)", "withdraw(address,uint256)",
            "sweep(address)", "skim(address)", "emergencyWithdraw()", "emergencyWithdraw(address,uint256)",
            "recoverERC20(address,uint256)", "transferToken(address,address,uint256)", "execute(address,bytes)",
            "multicall(bytes[])", "upgradeTo(address)", "setUsdc(address)"
        ];
        address[8] memory targets = [
            address(stream), address(verifiers), address(task), address(score), address(registry), address(policy),
            address(modules), address(router)
        ];
        for (uint256 i; i < targets.length; ++i) {
            for (uint256 j; j < sigs.length; ++j) {
                bytes memory data = abi.encodePacked(bytes4(keccak256(bytes(sigs[j]))), uint256(uint160(owner)), uint256(1));
                _expectFails(owner, targets[i], data);
            }
        }
    }

    function test_OwnerAdminChurn_NeverTouchesEscrowAndEveryoneStillGetsPaid() public {
        _setPolicy(_newPolicy(0, 4000, 0, 100_000, 0));
        uint256 sid = _activeDefault(); // bond 0.10 USDC posted by the agent
        uint256 held = _bal(address(stream));
        assertEq(held, TOTAL + 100_000);
        uint256 ob = _bal(owner);

        vm.startPrank(owner);
        stream.proposeModeConfig(1, 600, 900);
        stream.proposeTreasury(carol);
        stream.proposeGuardian(guardian);
        stream.pauseIntake();
        policy.proposePolicy(_newPolicy(1000, 5000, 1_000_000, 2_000_000, 2000));
        modules.proposeModule(SCORE_SLOT, address(new ModuleLikeScore()));
        score.proposeWriter(owner);
        task.proposeArbiter(arbiter);
        registry.transferOwnership(carol);
        vm.stopPrank();
        vm.warp(vm.getBlockTimestamp() + ADMIN_DELAY);
        vm.startPrank(owner);
        stream.commitModeConfig(1);
        stream.commitTreasury();
        stream.commitGuardian();
        policy.commitPolicy();
        score.commitWriter(owner);
        task.commitArbiter();
        stream.unpauseIntake();
        vm.stopPrank();

        assertEq(_bal(address(stream)), held, "admin actions moved nothing");
        assertEq(stream.accountedBalance(), held);
        assertEq(_bal(owner), ob);
        assertEq(_pend(owner), 0);
        assertEq(_pend(carol), 0);

        // the running stream keeps its snapshot: settle at the end pays exactly as agreed
        vm.warp(vm.getBlockTimestamp() + DURATION);
        vm.prank(agent);
        stream.settleStream(sid);
        assertEq(_pend(agent), _earned(TOTAL, DURATION, DURATION) + 100_000);
        assertEq(_pend(funder), TOTAL - _earned(TOTAL, DURATION, DURATION));
        vm.prank(agent);
        stream.claimPayout();
        vm.prank(funder);
        stream.claimPayout();
        assertEq(_bal(address(stream)), 0);
    }

    function test_OwnerCannotSlashOrWithdrawVerifierBonds() public {
        uint256 held = _bal(address(verifiers));
        assertEq(held, 10_000_000);
        _expectFails(owner, address(verifiers), abi.encodeCall(verifiers.slash, (verifier, 1_000_000, owner)));
        _expectFails(owner, address(verifiers), abi.encodeCall(verifiers.lockObligation, (verifier, 1)));
        _expectFails(owner, address(verifiers), abi.encodeCall(verifiers.unlockObligation, (verifier, 1)));
        vm.prank(owner);
        vm.expectRevert(PulseVerifierRegistry.NotRegistered.selector);
        verifiers.requestWithdraw();
        assertEq(_bal(address(verifiers)), held);
        assertEq(verifiers.bondOf(verifier), held);
    }

    function test_PausedIntake_BlocksOnlyNewStreams() public {
        uint256 sid = _activeDefault();
        uint256 pid = _propose(TOTAL, DURATION);
        uint256 cid = _propose(TOTAL, DURATION);
        vm.prank(owner);
        stream.pauseIntake();
        // new intake is blocked on every entry point
        vm.startPrank(funder);
        vm.expectRevert(PulseStreamV3.IntakePaused.selector);
        stream.proposeStream(_p(TOTAL, DURATION));
        vm.expectRevert(PulseStreamV3.IntakePaused.selector);
        stream.proposeStreamWithTask(_taskParams(4000, 10_000_000, 2 days), verifier, true, _ms2());
        vm.stopPrank();
        vm.prank(address(router));
        vm.expectRevert(PulseStreamV3.IntakePaused.selector);
        stream.proposeStreamFor(funder, _p(TOTAL, DURATION));
        // everything that settles, refunds or pays out keeps working
        vm.prank(agent);
        stream.acceptStream(pid);
        vm.prank(funder);
        stream.cancelProposal(cid);
        vm.warp(vm.getBlockTimestamp() + HB_INTERVAL);
        vm.prank(agent);
        stream.sendHeartbeat(sid, bytes32(0));
        vm.prank(funder);
        stream.settleStream(sid);
        vm.prank(funder);
        stream.triggerReclaim(pid);
        vm.prank(funder);
        stream.claimPayout();
        vm.prank(agent);
        stream.claimPayout();
    }

    // ── only owner / guardian ────────────────────────────────────────────────

    function test_Admin_StreamFunctionsAreOwnerOnly() public {
        _setGuardian(guardian);
        address s = address(stream);
        _expectOnlyOwner(s, abi.encodeCall(stream.proposeModeConfig, (1, 300, 600)));
        _expectOnlyOwner(s, abi.encodeCall(stream.commitModeConfig, (1)));
        _expectOnlyOwner(s, abi.encodeCall(stream.proposeTreasury, (carol)));
        _expectOnlyOwner(s, abi.encodeCall(stream.commitTreasury, ()));
        _expectOnlyOwner(s, abi.encodeCall(stream.proposeGuardian, (carol)));
        _expectOnlyOwner(s, abi.encodeCall(stream.commitGuardian, ()));
        _expectOnlyOwner(s, abi.encodeCall(stream.unpauseIntake, ()));
        _expectOnlyOwner(s, abi.encodeCall(stream.proposeDisputeContract, (carol)));
        _expectOnlyOwner(s, abi.encodeCall(stream.commitDisputeContract, ()));
        _expectOnlyOwner(s, abi.encodeCall(stream.transferOwnership, (stranger)));
    }

    function test_Admin_OtherContractsAreOwnerOnly() public {
        PulsePolicy.Policy memory p = _newPolicy(0, 4000, 0, 0, 0);
        _expectOnlyOwner(address(policy), abi.encodeCall(policy.proposePolicy, (p)));
        _expectOnlyOwner(address(policy), abi.encodeCall(policy.commitPolicy, ()));
        _expectOnlyOwner(address(modules), abi.encodeCall(modules.proposeModule, (SCORE_SLOT, address(score))));
        _expectOnlyOwner(address(modules), abi.encodeCall(modules.commitModule, (SCORE_SLOT)));
        _expectOnlyOwner(address(score), abi.encodeCall(score.proposeWriter, (carol)));
        _expectOnlyOwner(address(score), abi.encodeCall(score.commitWriter, (carol)));
        _expectOnlyOwner(address(score), abi.encodeCall(score.removeWriter, (address(stream))));
        _expectOnlyOwner(address(task), abi.encodeCall(task.proposeArbiter, (carol)));
        _expectOnlyOwner(address(task), abi.encodeCall(task.commitArbiter, ()));
        _expectOnlyOwner(address(registry), abi.encodeCall(registry.transferOwnership, (stranger)));
        _expectOnlyOwner(address(verifiers), abi.encodeCall(verifiers.transferOwnership, (stranger)));
        _expectOnlyOwner(address(policy), abi.encodeCall(policy.transferOwnership, (stranger)));
        _expectOnlyOwner(address(modules), abi.encodeCall(modules.transferOwnership, (stranger)));
        _expectOnlyOwner(address(score), abi.encodeCall(score.transferOwnership, (stranger)));
        _expectOnlyOwner(address(task), abi.encodeCall(task.transferOwnership, (stranger)));
        assertEq(score.writers(address(stream)), true, "stream writer was not removed");
    }

    function test_Guardian_CanPauseIntakeOnly() public {
        vm.prank(guardian);
        vm.expectRevert(PulseStreamV3.NotAuthorized.selector);
        stream.pauseIntake(); // not yet a guardian
        _setGuardian(guardian);
        assertEq(stream.guardian(), guardian);
        vm.prank(stranger);
        vm.expectRevert(PulseStreamV3.NotAuthorized.selector);
        stream.pauseIntake();
        vm.prank(guardian);
        stream.pauseIntake();
        assertTrue(stream.intakePaused());
        vm.prank(guardian);
        vm.expectRevert(PulseStreamV3.WrongStatus.selector);
        stream.pauseIntake(); // already paused
        vm.prank(guardian);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, guardian));
        stream.unpauseIntake();
        vm.prank(owner);
        stream.unpauseIntake();
        assertFalse(stream.intakePaused());
        vm.prank(owner);
        stream.pauseIntake(); // the owner may pause as well
        assertTrue(stream.intakePaused());
    }

    function test_Guardian_ChangeIsTimelockedAndCanBeRevoked() public {
        vm.prank(owner);
        stream.proposeGuardian(guardian);
        vm.prank(owner);
        vm.expectRevert(PulseStreamV3.TimelockNotExpired.selector);
        stream.commitGuardian();
        vm.warp(vm.getBlockTimestamp() + ADMIN_DELAY);
        vm.prank(owner);
        stream.commitGuardian();
        _setGuardian(address(0)); // revoke
        vm.prank(guardian);
        vm.expectRevert(PulseStreamV3.NotAuthorized.selector);
        stream.pauseIntake();
        vm.prank(owner);
        vm.expectRevert(PulseStreamV3.NoProposal.selector);
        stream.commitGuardian();
    }

    function test_Ownership_TwoStepTransferMovesAllPowers() public {
        vm.prank(owner);
        stream.transferOwnership(carol);
        assertEq(stream.owner(), owner, "pending until accepted");
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        stream.acceptOwnership();
        vm.prank(carol);
        stream.acceptOwnership();
        assertEq(stream.owner(), carol);
        vm.prank(owner);
        vm.expectRevert(PulseStreamV3.NotAuthorized.selector); // the old owner lost the pause right too
        stream.pauseIntake();
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, owner));
        stream.unpauseIntake();
        vm.prank(carol);
        stream.pauseIntake();
    }

    // ── renounceOwnership ────────────────────────────────────────────────────

    function test_RenounceOwnership_RevertsOnEveryContract() public {
        address[7] memory all = [
            address(stream), address(verifiers), address(task), address(score), address(registry), address(policy),
            address(modules)
        ];
        for (uint256 i; i < all.length; ++i) {
            vm.prank(owner);
            (bool ok, bytes memory ret) = all[i].call(abi.encodeWithSignature("renounceOwnership()"));
            assertFalse(ok);
            assertEq(bytes4(ret), bytes4(keccak256("RenounceDisabled()")));
            assertEq(Ownable(all[i]).owner(), owner, "still owned");
            vm.prank(stranger);
            (ok, ret) = all[i].call(abi.encodeWithSignature("renounceOwnership()"));
            assertFalse(ok);
            assertEq(ret, abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        }
    }

    // ── one-shot bootstrap functions ─────────────────────────────────────────

    function test_Bootstrap_CannotBeCalledTwiceOrByStrangersOnTheDeployedSystem() public {
        address[] memory w = new address[](1);
        w[0] = stranger;
        assertEq(score.bootstrapper(), address(0));
        assertEq(task.bootstrapper(), address(0));
        assertEq(verifiers.bootstrapper(), address(0));
        assertEq(stream.bootstrapper(), address(0));
        address[2] memory callers = [address(this), stranger];
        for (uint256 i; i < callers.length; ++i) {
            vm.startPrank(callers[i]);
            vm.expectRevert(PulseScoreV3.NotAuthorized.selector);
            score.bootstrapWriters(w);
            vm.expectRevert(PulseTaskV3.NotAuthorized.selector);
            task.bootstrapStream(stranger);
            vm.expectRevert(PulseVerifierRegistry.NotAuthorized.selector);
            verifiers.bootstrapSlasher(stranger);
            vm.expectRevert(PulseStreamV3.NotAuthorized.selector);
            stream.bootstrapRouter(stranger);
            vm.stopPrank();
        }
        assertFalse(score.writers(stranger));
        assertEq(task.stream(), address(stream));
        assertEq(verifiers.slasher(), address(task));
        assertEq(stream.router(), address(router));
    }

    function test_Bootstrap_FreshScore_StrangerRejected_FailedAttemptKeepsAuthority_ThenOneShot() public {
        PulseScoreV3 s = new PulseScoreV3(owner, IRegistryV3(address(registry)), address(0), ADMIN_DELAY, address(this));
        address[] memory w = new address[](1);
        w[0] = carol;
        vm.prank(stranger);
        vm.expectRevert(PulseScoreV3.NotAuthorized.selector);
        s.bootstrapWriters(w);
        vm.expectRevert(PulseScoreV3.InvalidWriterCount.selector);
        s.bootstrapWriters(new address[](0));
        vm.expectRevert(PulseScoreV3.InvalidWriterCount.selector);
        s.bootstrapWriters(new address[](33));
        address[] memory z = new address[](1);
        vm.expectRevert(PulseScoreV3.ZeroAddress.selector);
        s.bootstrapWriters(z);
        assertEq(s.bootstrapper(), address(this), "failed attempts keep the one-shot authority");
        s.bootstrapWriters(w);
        assertTrue(s.writers(carol));
        assertEq(s.bootstrapper(), address(0));
        vm.expectRevert(PulseScoreV3.NotAuthorized.selector);
        s.bootstrapWriters(w);
    }

    function test_Bootstrap_FreshTask_Verifiers_Stream_OneShot() public {
        PulseVerifierRegistry v = new PulseVerifierRegistry(
            owner, IERC20(address(usdc)), VER_MIN_BOND, UNBOND, address(this), EVIDENCE
        );
        PulseTaskV3 t = new PulseTaskV3(
            owner, IRegistryV3(address(registry)), IVerifierRegistry(address(v)), CHALLENGE, ADMIN_DELAY,
            SILENCE_SLASH, EQUIV_SLASH, address(this), APPEAL_WINDOW, EVIDENCE
        );
        vm.prank(stranger);
        vm.expectRevert(PulseVerifierRegistry.NotAuthorized.selector);
        v.bootstrapSlasher(address(t));
        vm.expectRevert(PulseVerifierRegistry.ZeroAddress.selector);
        v.bootstrapSlasher(address(0));
        v.bootstrapSlasher(address(t));
        vm.expectRevert(PulseVerifierRegistry.NotAuthorized.selector);
        v.bootstrapSlasher(stranger);

        vm.prank(stranger);
        vm.expectRevert(PulseTaskV3.NotAuthorized.selector);
        t.bootstrapStream(address(stream));
        vm.expectRevert(PulseTaskV3.ZeroAddress.selector);
        t.bootstrapStream(address(0));
        t.bootstrapStream(address(stream));
        vm.expectRevert(PulseTaskV3.NotAuthorized.selector);
        t.bootstrapStream(stranger);

        PulseStreamV3 s2 = new PulseStreamV3(owner, IERC20(address(usdc)), IRegistryV3(address(registry)), policy, modules, ADMIN_DELAY, address(this));
        vm.prank(stranger);
        vm.expectRevert(PulseStreamV3.NotAuthorized.selector);
        s2.bootstrapRouter(stranger);
        vm.expectRevert(PulseStreamV3.ZeroAddress.selector);
        s2.bootstrapRouter(address(0));
        s2.bootstrapRouter(address(router));
        vm.expectRevert(PulseStreamV3.NotAuthorized.selector);
        s2.bootstrapRouter(stranger);
    }

    function test_Bootstrap_ZeroBootstrapperDisablesWiring() public {
        PulseScoreV3 s = new PulseScoreV3(owner, IRegistryV3(address(registry)), address(0), ADMIN_DELAY, address(0));
        address[] memory w = new address[](1);
        w[0] = carol;
        _expectFails(stranger, address(s), abi.encodeCall(s.bootstrapWriters, (w)));
        _expectFails(owner, address(s), abi.encodeCall(s.bootstrapWriters, (w)));
        assertFalse(s.writers(carol));
    }

    function test_RouterOnlyEntryPoint_StrangersAndOwnerCannotUseProposeStreamFor() public {
        vm.prank(stranger);
        vm.expectRevert(PulseStreamV3.NotAuthorized.selector);
        stream.proposeStreamFor(funder, _p(TOTAL, DURATION));
        vm.prank(owner);
        vm.expectRevert(PulseStreamV3.NotAuthorized.selector);
        stream.proposeStreamFor(funder, _p(TOTAL, DURATION));
        assertEq(_bal(address(stream)), 0, "no funds were pulled from the named funder");
    }
}

/// @dev Minimal contract with code, used only as a proposed (never committed-into-use) module address.
contract ModuleLikeScore {
    function ping() external pure returns (uint256) {
        return 1;
    }
}
