// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {
    PulseV3Base, PulseOnboardingRouter, PulseRegistryV3, PulseStreamV3, PulsePolicy, AgentCard, StreamParams,
    StreamStatus, IStreamV3, IRegistryV3
} from "./PulseV3.Base.t.sol";

/// @dev (O) onboarding router: registerOnly, registerAndPropose (fresh and reused card), no custody.
contract PulseV3RouterTest is PulseV3Base {
    address internal alice;
    uint256 internal alicePk;

    function setUp() public override {
        super.setUp();
        (alice, alicePk) = makeAddrAndKey("alice");
        usdc.mint(alice, 1_000_000_000);
        vm.startPrank(alice);
        usdc.approve(address(stream), type(uint256).max);
        vm.stopPrank();
    }

    function _now() internal view returns (uint64) {
        return uint64(vm.getBlockTimestamp());
    }

    function _signed(bytes32 name, address op, bytes32 nonce) internal view returns (AgentCard memory c, bytes memory sig) {
        c = _card(alice, name, address(0), op, _now() + 1 hours, nonce);
        sig = _cardSig(alicePk, c);
    }

    function _params(uint256 total) internal pure returns (StreamParams memory) {
        return StreamParams(999, total, DURATION, MODE, 10_000, 0); // agentId is overwritten by the router
    }

    // ── wiring ───────────────────────────────────────────────────────────────

    function test_Wiring_ImmutablesAndBootstrap() public {
        assertEq(address(router.registry()), address(registry));
        assertEq(address(router.stream()), address(stream));
        assertEq(stream.router(), address(router));
        assertEq(stream.bootstrapper(), address(0), "bootstrap authority consumed");
        vm.expectRevert(PulseOnboardingRouter.ZeroAddress.selector);
        new PulseOnboardingRouter(IRegistryV3(address(0)), IStreamV3(address(stream)));
        vm.expectRevert(PulseOnboardingRouter.ZeroAddress.selector);
        new PulseOnboardingRouter(IRegistryV3(address(registry)), IStreamV3(address(0)));
    }

    // ── registerOnly ─────────────────────────────────────────────────────────

    function test_RegisterOnly_RegistersSignerAsOwnerAndEmits() public {
        (AgentCard memory c, bytes memory sig) = _signed(bytes32("alicebot"), operator, bytes32(uint256(1)));
        vm.expectEmit(true, true, false, true, address(router));
        emit PulseOnboardingRouter.AgentRegistered(2, stranger);
        vm.prank(stranger);
        uint256 id = router.registerOnly(c, sig);
        assertEq(id, 2);
        assertEq(registry.ownerOf(id), alice, "owner is the card signer, not the submitter");
        assertTrue(registry.isOperator(id, operator));
        assertEq(registry.agentCount(), 2);
        assertEq(_streamCount(), 0, "registerOnly creates no stream");
    }

    function test_RegisterOnly_RevertsForReplayWrongSignerExpiredAndTakenName() public {
        (AgentCard memory c, bytes memory sig) = _signed(bytes32("alicebot"), address(0), bytes32(uint256(1)));
        router.registerOnly(c, sig);
        vm.expectRevert(PulseRegistryV3.NonceUsed.selector);
        router.registerOnly(c, sig);

        AgentCard memory c2 = _card(alice, bytes32("alicebot2"), address(0), address(0), _now() + 1 hours, bytes32(uint256(2)));
        bytes memory badSig = _cardSig(funderPk, c2);
        vm.expectRevert(PulseRegistryV3.InvalidSignature.selector);
        router.registerOnly(c2, badSig);

        AgentCard memory c3 = _card(alice, bytes32("alicebot3"), address(0), address(0), _now() - 1, bytes32(uint256(3)));
        bytes memory sig3 = _cardSig(alicePk, c3);
        vm.expectRevert(PulseRegistryV3.SignatureExpired.selector);
        router.registerOnly(c3, sig3);

        (AgentCard memory c4, bytes memory s4) = _signed(bytes32("agentalpha"), address(0), bytes32(uint256(4)));
        vm.expectRevert(abi.encodeWithSelector(PulseRegistryV3.NameTaken.selector, bytes32("agentalpha")));
        router.registerOnly(c4, s4);
        assertEq(registry.agentCount(), 2);
    }

    function test_RegisterOnly_DoesNotReuseAnExistingRegistration() public {
        (AgentCard memory c, bytes memory sig) = _signed(bytes32("alicebot"), address(0), bytes32(uint256(1)));
        router.registerOnly(c, sig);
        (AgentCard memory c2, bytes memory s2) = _signed(bytes32("alicebot"), address(0), bytes32(uint256(2)));
        vm.expectRevert(abi.encodeWithSelector(PulseRegistryV3.NameTaken.selector, bytes32("alicebot")));
        router.registerOnly(c2, s2);
    }

    // ── registerAndPropose: fresh card ───────────────────────────────────────

    function test_RegisterAndPropose_RegistersAndFundsInOneCall() public {
        (AgentCard memory c, bytes memory sig) = _signed(bytes32("alicebot"), address(0), bytes32(uint256(1)));
        uint256 funderBefore = _bal(funder);
        vm.expectEmit(true, true, true, true, address(router));
        emit PulseOnboardingRouter.AgentRegisteredAndStreamProposed(2, 1, funder);
        vm.prank(funder);
        (uint256 id, uint256 sid) = router.registerAndPropose(c, sig, _params(TOTAL));
        assertEq(id, 2);
        assertEq(sid, 1);
        assertEq(registry.ownerOf(id), alice);
        IStreamV3.Stream memory s = _st(sid);
        assertEq(s.funder, funder, "msg.sender is the funder");
        assertEq(s.agentId, id, "p.agentId was overwritten with the new id");
        assertEq(s.totalAmount, TOTAL);
        assertEq(uint256(s.status), uint256(StreamStatus.Proposed));
        assertEq(funderBefore - _bal(funder), TOTAL);
        assertEq(_bal(address(stream)), TOTAL);
        // the agent owner still has to accept
        vm.prank(alice);
        stream.acceptStream(sid);
        assertEq(uint256(_st(sid).status), uint256(StreamStatus.Active));
        assertEq(_st(sid).payout, alice);
    }

    function test_RegisterAndPropose_RouterHoldsNoFundsNorAllowances() public {
        (AgentCard memory c, bytes memory sig) = _signed(bytes32("alicebot"), address(0), bytes32(uint256(1)));
        // funders approve ONLY the stream; the router has no allowance from anyone
        assertEq(usdc.allowance(funder, address(router)), 0);
        vm.prank(funder);
        router.registerAndPropose(c, sig, _params(TOTAL));
        assertEq(_bal(address(router)), 0);
        assertEq(address(router).balance, 0);
        assertEq(usdc.allowance(funder, address(router)), 0);
        assertEq(usdc.allowance(address(router), address(stream)), 0);
        assertEq(usdc.allowance(address(router), funder), 0);
    }

    function test_RegisterAndPropose_AgentIdInParamsCannotRedirectTheStream() public {
        // pointing p.agentId at someone else's agent is ignored: the new agent id is always used
        (AgentCard memory c, bytes memory sig) = _signed(bytes32("alicebot"), address(0), bytes32(uint256(1)));
        StreamParams memory p = _params(TOTAL);
        p.agentId = agentId;
        vm.prank(funder);
        (uint256 id, uint256 sid) = router.registerAndPropose(c, sig, p);
        assertTrue(id != agentId);
        assertEq(_st(sid).agentId, id);
    }

    function test_RegisterAndPropose_SelfFundedOwnerActivatesAndPostsBond() public {
        _setPolicy(_newPolicy(0, 4000, 0, 100_000, 0)); // bond floor 0.10 USDC
        (AgentCard memory c, bytes memory sig) = _signed(bytes32("alicebot"), address(0), bytes32(uint256(1)));
        uint256 before = _bal(alice);
        vm.prank(alice);
        (, uint256 sid) = router.registerAndPropose(c, sig, _params(TOTAL));
        assertEq(uint256(_st(sid).status), uint256(StreamStatus.Active), "owner funding own agent auto-activates");
        assertTrue(stream.selfFunded(sid));
        assertEq(before - _bal(alice), TOTAL + 100_000, "stream + bond pulled from the funder");
        assertEq(_bal(address(router)), 0);
        assertEq(_bal(address(stream)), stream.accountedBalance());
    }

    function test_RegisterAndPropose_CardOperatorFundingIsSelfFunded() public {
        (AgentCard memory c, bytes memory sig) = _signed(bytes32("alicebot"), funder, bytes32(uint256(1)));
        vm.prank(funder);
        (, uint256 sid) = router.registerAndPropose(c, sig, _params(TOTAL));
        assertTrue(stream.selfFunded(sid));
        assertEq(uint256(_st(sid).status), uint256(StreamStatus.Active));
    }

    // ── registerAndPropose: already registered card ──────────────────────────

    function test_RegisterAndPropose_ReusesAlreadyRegisteredCard() public {
        (AgentCard memory c, bytes memory sig) = _signed(bytes32("alicebot"), address(0), bytes32(uint256(1)));
        vm.prank(funder);
        (uint256 id1, uint256 sid1) = router.registerAndPropose(c, sig, _params(TOTAL));
        // same card + signature again: the nonce is spent, but the registration is reused
        vm.prank(keeper);
        (uint256 id2, uint256 sid2) = router.registerAndPropose(c, sig, _params(2 * TOTAL));
        assertEq(id2, id1, "same agent id");
        assertEq(registry.agentCount(), 2, "no second registration");
        assertEq(sid2, sid1 + 1);
        assertEq(_st(sid2).funder, keeper);
        assertEq(_st(sid2).agentId, id1);
        assertEq(_st(sid2).totalAmount, 2 * TOTAL);
    }

    function test_RegisterAndPropose_ReusesCardRegisteredViaRegisterOnly() public {
        (AgentCard memory c, bytes memory sig) = _signed(bytes32("alicebot"), address(0), bytes32(uint256(1)));
        uint256 id = router.registerOnly(c, sig);
        vm.prank(funder);
        (uint256 id2,) = router.registerAndPropose(c, sig, _params(TOTAL));
        assertEq(id2, id);
        assertEq(registry.agentCount(), 2);
    }

    function test_RegisterAndPropose_ReuseRequiresAValidSignatureForTheOwner() public {
        (AgentCard memory c, bytes memory sig) = _signed(bytes32("alicebot"), address(0), bytes32(uint256(1)));
        router.registerOnly(c, sig);
        // same name, same owner field, but signed by somebody else: falls through to registration, which rejects
        AgentCard memory forged = _card(alice, bytes32("alicebot"), address(0), address(0), _now() + 1 hours, bytes32(uint256(2)));
        bytes memory forgedSig = _cardSig(funderPk, forged);
        vm.prank(funder);
        vm.expectRevert(PulseRegistryV3.InvalidSignature.selector);
        router.registerAndPropose(forged, forgedSig, _params(TOTAL));
        // an expired signature is not accepted for reuse either
        vm.warp(vm.getBlockTimestamp() + 2 hours);
        vm.prank(funder);
        vm.expectRevert(PulseRegistryV3.SignatureExpired.selector);
        router.registerAndPropose(c, sig, _params(TOTAL));
    }

    function test_RegisterAndPropose_NameOwnedBySomeoneElseCannotBeHijacked() public {
        // "agentalpha" belongs to `agent`; alice's valid card for that name must not attach a stream to it
        (AgentCard memory c, bytes memory sig) = _signed(bytes32("agentalpha"), address(0), bytes32(uint256(1)));
        vm.prank(funder);
        vm.expectRevert(abi.encodeWithSelector(PulseRegistryV3.NameTaken.selector, bytes32("agentalpha")));
        router.registerAndPropose(c, sig, _params(TOTAL));
        assertEq(_bal(address(stream)), 0);
    }

    function test_RegisterAndPropose_ReusedCardIsStillOwnedByTheSigner() public {
        (AgentCard memory c, bytes memory sig) = _signed(bytes32("alicebot"), address(0), bytes32(uint256(1)));
        vm.prank(funder);
        (uint256 id,) = router.registerAndPropose(c, sig, _params(TOTAL));
        vm.prank(stranger);
        (uint256 id2, uint256 sid2) = router.registerAndPropose(c, sig, _params(TOTAL));
        assertEq(id2, id);
        assertEq(registry.ownerOf(id), alice);
        vm.prank(stranger);
        vm.expectRevert(PulseStreamV3.NotAuthorized.selector);
        stream.acceptStream(sid2);
    }

    // ── atomicity / restrictions ─────────────────────────────────────────────

    function test_RegisterAndPropose_FailedProposalRollsBackRegistration() public {
        (AgentCard memory c, bytes memory sig) = _signed(bytes32("alicebot"), address(0), bytes32(uint256(1)));
        vm.prank(funder);
        vm.expectRevert(bytes4(keccak256("AmountTooLow()")));
        router.registerAndPropose(c, sig, _params(199_999));
        assertEq(registry.agentCount(), 1);
        assertFalse(registry.usedNonce(alice, bytes32(uint256(1))));
        assertEq(registry.agentIdByName(bytes32("alicebot")), 0);
        assertEq(_bal(address(stream)), 0);
        // the very same card still works afterwards
        vm.prank(funder);
        router.registerAndPropose(c, sig, _params(TOTAL));
    }

    function test_RegisterAndPropose_PausedIntakeRevertsAndRollsBack() public {
        vm.prank(owner);
        stream.pauseIntake();
        (AgentCard memory c, bytes memory sig) = _signed(bytes32("alicebot"), address(0), bytes32(uint256(1)));
        vm.prank(funder);
        vm.expectRevert(PulseStreamV3.IntakePaused.selector);
        router.registerAndPropose(c, sig, _params(TOTAL));
        assertEq(registry.agentCount(), 1);
        // registration alone is not an intake action
        assertEq(router.registerOnly(c, sig), 2);
    }

    function test_RegisterAndPropose_FunderWithoutAllowanceReverts() public {
        address poor = makeAddr("poor");
        usdc.mint(poor, TOTAL);
        (AgentCard memory c, bytes memory sig) = _signed(bytes32("alicebot"), address(0), bytes32(uint256(1)));
        vm.prank(poor); // approved nobody
        vm.expectRevert();
        router.registerAndPropose(c, sig, _params(TOTAL));
        assertEq(registry.agentCount(), 1);
        assertEq(_bal(poor), TOTAL);
    }

    function test_RegisterAndPropose_OnlyPlainStreamsViaRouter() public {
        (AgentCard memory c, bytes memory sig) = _signed(bytes32("alicebot"), address(0), bytes32(uint256(1)));
        StreamParams memory p = _params(TOTAL);
        p.livenessBps = 4000;
        vm.prank(funder);
        vm.expectRevert(PulseStreamV3.InvalidBps.selector);
        router.registerAndPropose(c, sig, p);
        assertEq(registry.agentCount(), 1);
    }

    function test_RegisterAndPropose_RouterCannotBeUsedToSpendAnotherUsersAllowance() public {
        // `alice` approved the stream; nobody else can make the router pull from her
        (AgentCard memory c, bytes memory sig) = _signed(bytes32("alicebot"), address(0), bytes32(uint256(1)));
        uint256 before = _bal(alice);
        vm.prank(stranger);
        router.registerAndPropose(c, sig, _params(TOTAL));
        assertEq(_bal(alice), before, "the card owner is not charged");
        assertEq(_st(1).funder, stranger);
    }

    // ── native token rejection ───────────────────────────────────────────────

    function test_Router_RejectsNativeTokenAndUnknownCalls() public {
        vm.deal(stranger, 1 ether);
        vm.prank(stranger);
        (bool ok,) = address(router).call{value: 1 wei}("");
        assertFalse(ok, "plain transfer rejected");
        vm.prank(stranger);
        (ok,) = address(router).call{value: 1 wei}(hex"deadbeef");
        assertFalse(ok, "unknown call with value rejected");
        vm.prank(stranger);
        (ok,) = address(router).call(hex"deadbeef");
        assertFalse(ok, "unknown call rejected");
        assertEq(address(router).balance, 0);
        assertEq(stranger.balance, 1 ether);
    }

    function _streamCount() internal view returns (uint256) {
        return stream.nextStreamId() - 1;
    }
}
