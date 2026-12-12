// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {
    PulseV3Base, PulseRegistryV3, Mock1271Wallet, AgentCard, IRegistryV3, StreamParams
} from "./PulseV3.Base.t.sol";

/// @dev (R) registry: registration rules, EIP-712 card registration, operators, delayed payout, names, links.
contract PulseV3RegistryTest is PulseV3Base {
    address internal alice;
    uint256 internal alicePk;
    address internal bob = makeAddr("bob");
    address internal carol = makeAddr("carol");

    function setUp() public override {
        super.setUp();
        (alice, alicePk) = makeAddrAndKey("alice");
    }

    function _now() internal view returns (uint64) {
        return uint64(vm.getBlockTimestamp());
    }

    function _signedCard(bytes32 name, address op, uint64 expiry, bytes32 nonce)
        internal view returns (AgentCard memory c, bytes memory sig)
    {
        c = _card(alice, name, address(0), op, expiry, nonce);
        sig = _cardSig(alicePk, c);
    }

    function _copy(AgentCard memory c) internal pure returns (AgentCard memory) {
        return AgentCard(c.owner, c.name, c.profileURI, c.profileHash, c.minDailyRate, c.payout, c.operator, c.expiry, c.nonce);
    }

    // ── registerAgent ────────────────────────────────────────────────────────

    function test_Register_StoresProfileAndDefaultsPayoutToOwner() public {
        vm.expectEmit(true, true, true, true, address(registry));
        emit PulseRegistryV3.AgentRegistered(2, bob, bytes32("bobbot"), bob, "ipfs://bob", keccak256("p"), 7);
        vm.prank(bob);
        uint256 id = registry.registerAgent(bytes32("bobbot"), "ipfs://bob", keccak256("p"), 7, address(0));
        assertEq(id, 2);
        IRegistryV3.Agent memory a = registry.getAgent(id);
        assertEq(a.name, bytes32("bobbot"));
        assertEq(a.owner, bob);
        assertEq(a.payout, bob, "zero payout means the owner");
        assertEq(a.profileURI, "ipfs://bob");
        assertEq(a.profileHash, keccak256("p"));
        assertEq(a.minDailyRate, 7);
        assertEq(a.registeredAt, vm.getBlockTimestamp());
        assertTrue(a.active);
        assertEq(registry.ownerOf(id), bob);
        assertEq(registry.payoutOf(id), bob);
        assertEq(registry.agentIdByName(bytes32("bobbot")), id);
        assertEq(registry.agentCount(), 2);
    }

    function test_Register_ExplicitPayoutAndMultipleAgentsPerOwner() public {
        vm.startPrank(bob);
        uint256 a = registry.registerAgent(bytes32("bob-one"), "u", bytes32(0), 0, carol);
        uint256 b = registry.registerAgent(bytes32("bob-two"), "u", bytes32(0), 0, address(0));
        vm.stopPrank();
        assertEq(registry.payoutOf(a), carol);
        assertEq(registry.payoutOf(b), bob);
        uint256[] memory ids = registry.getAgentsByOwner(bob);
        assertEq(ids.length, 2);
        assertEq(ids[0], a);
        assertEq(ids[1], b);
        assertEq(registry.getAgentsByOwner(carol).length, 0, "payout address is not an owner");
    }

    function test_Register_NameUniquenessIsPermanentEvenAfterDeactivate() public {
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(PulseRegistryV3.NameTaken.selector, bytes32("agentalpha")));
        registry.registerAgent(bytes32("agentalpha"), "u", bytes32(0), 0, address(0));
        vm.prank(agent);
        registry.deactivate(agentId);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(PulseRegistryV3.NameTaken.selector, bytes32("agentalpha")));
        registry.registerAgent(bytes32("agentalpha"), "u", bytes32(0), 0, address(0));
    }

    function test_Name_ValidationRules() public view {
        assertTrue(registry.isValidName(bytes32("abc")));
        assertTrue(registry.isValidName(bytes32("a.b_c-9")));
        assertTrue(registry.isValidName(bytes32("123")));
        assertTrue(registry.isValidName(bytes32("abcdefghijklmnopqrstuvwxyz012345")), "32 bytes is allowed");
        assertFalse(registry.isValidName(bytes32(0)), "empty");
        assertFalse(registry.isValidName(bytes32("ab")), "too short");
        assertFalse(registry.isValidName(bytes32("Abc")), "uppercase");
        assertFalse(registry.isValidName(bytes32("ab c")), "space");
        assertFalse(registry.isValidName(bytes32("abc!")), "punctuation");
        assertFalse(registry.isValidName(bytes32("abc/def")), "slash");
        assertFalse(registry.isValidName(bytes32("abc@def")), "at sign");
        // an embedded NUL followed by more characters is not a canonical right-padded name
        assertFalse(registry.isValidName(bytes32(abi.encodePacked("abc", bytes1(0), "def"))), "embedded NUL");
        assertFalse(registry.isValidName(bytes32(abi.encodePacked(bytes1(0), "abcdef"))), "leading NUL");
        assertFalse(registry.isValidName(bytes32(abi.encodePacked("abc", bytes1(0xe9)))), "non-ascii");
    }

    function test_Register_RevertsOnInvalidNames() public {
        bytes32[4] memory bad = [bytes32(0), bytes32("ab"), bytes32("ABC"), bytes32("a b c")];
        for (uint256 i; i < bad.length; ++i) {
            vm.prank(bob);
            vm.expectRevert(PulseRegistryV3.InvalidName.selector);
            registry.registerAgent(bad[i], "u", bytes32(0), 0, address(0));
        }
        assertEq(registry.agentCount(), 1, "nothing was registered");
    }

    // ── registerAgentWithSig ─────────────────────────────────────────────────

    function test_Sig_ValidCardRegistersForSignerWhenSubmittedByAnyone() public {
        (AgentCard memory c, bytes memory sig) = _signedCard(bytes32("alicebot"), operator, _now() + 1 hours, bytes32(uint256(1)));
        vm.expectEmit(true, true, true, true, address(registry));
        emit PulseRegistryV3.AgentCardConsumed(alice, bytes32(uint256(1)), 2);
        vm.prank(stranger);
        uint256 id = registry.registerAgentWithSig(c, sig);
        assertEq(id, 2);
        assertEq(registry.ownerOf(id), alice, "owner is the signer, not the submitter");
        assertEq(registry.payoutOf(id), alice);
        assertEq(registry.getAgent(id).profileURI, "ipfs://card");
        assertEq(registry.getAgent(id).minDailyRate, 5);
        assertTrue(registry.isOperator(id, operator), "card operator is added");
        assertEq(registry.operatorCount(id), 1);
        assertTrue(registry.usedNonce(alice, bytes32(uint256(1))));
        assertFalse(registry.isAuthorizedFor(id, stranger), "the submitter gains no authority");
    }

    function test_Sig_NoOperatorAndExplicitPayout() public {
        AgentCard memory c = _card(alice, bytes32("alicebot"), carol, address(0), _now() + 1, bytes32(uint256(2)));
        bytes memory sig = _cardSig(alicePk, c);
        uint256 id = registry.registerAgentWithSig(c, sig);
        assertEq(registry.payoutOf(id), carol);
        assertEq(registry.operatorCount(id), 0);
    }

    function test_Sig_ExpiryBoundaryInclusiveThenReverts() public {
        (AgentCard memory c, bytes memory sig) = _signedCard(bytes32("alicebot"), address(0), _now() + 100, bytes32(uint256(3)));
        vm.warp(vm.getBlockTimestamp() + 101);
        vm.expectRevert(PulseRegistryV3.SignatureExpired.selector);
        registry.registerAgentWithSig(c, sig);
        vm.warp(vm.getBlockTimestamp() - 1); // exactly at expiry
        uint256 id = registry.registerAgentWithSig(c, sig);
        assertEq(registry.ownerOf(id), alice);
    }

    function test_Sig_WrongSignerReverts() public {
        AgentCard memory c = _card(alice, bytes32("alicebot"), address(0), address(0), _now() + 1 hours, bytes32(uint256(4)));
        bytes memory forged = _cardSig(funderPk, c);
        vm.expectRevert(PulseRegistryV3.InvalidSignature.selector);
        registry.registerAgentWithSig(c, forged);
        assertEq(registry.agentCount(), 1);
        assertFalse(registry.usedNonce(alice, bytes32(uint256(4))), "failed attempt does not burn the nonce");
    }

    function test_Sig_AnyTamperedFieldInvalidatesTheSignature() public {
        (AgentCard memory c, bytes memory sig) = _signedCard(bytes32("alicebot"), operator, _now() + 1 hours, bytes32(uint256(5)));
        AgentCard memory t = _copy(c);
        t.name = bytes32("evilname");
        vm.expectRevert(PulseRegistryV3.InvalidSignature.selector);
        registry.registerAgentWithSig(t, sig);
        t = _copy(c);
        t.payout = stranger;
        vm.expectRevert(PulseRegistryV3.InvalidSignature.selector);
        registry.registerAgentWithSig(t, sig);
        t = _copy(c);
        t.operator = stranger;
        vm.expectRevert(PulseRegistryV3.InvalidSignature.selector);
        registry.registerAgentWithSig(t, sig);
        t = _copy(c);
        t.profileURI = "ipfs://other";
        vm.expectRevert(PulseRegistryV3.InvalidSignature.selector);
        registry.registerAgentWithSig(t, sig);
        t = _copy(c);
        t.minDailyRate = 99;
        vm.expectRevert(PulseRegistryV3.InvalidSignature.selector);
        registry.registerAgentWithSig(t, sig);
        t = _copy(c);
        t.expiry = c.expiry + 1;
        vm.expectRevert(PulseRegistryV3.InvalidSignature.selector);
        registry.registerAgentWithSig(t, sig);
        // the untouched card still works
        assertEq(registry.registerAgentWithSig(c, sig), 2);
    }

    function test_Sig_ReplayedNonceRevertsEvenForADifferentName() public {
        (AgentCard memory c, bytes memory sig) = _signedCard(bytes32("alicebot"), address(0), _now() + 1 hours, bytes32(uint256(6)));
        registry.registerAgentWithSig(c, sig);
        vm.expectRevert(PulseRegistryV3.NonceUsed.selector);
        registry.registerAgentWithSig(c, sig);
        (AgentCard memory c2, bytes memory sig2) = _signedCard(bytes32("alicebot2"), address(0), _now() + 1 hours, bytes32(uint256(6)));
        vm.expectRevert(PulseRegistryV3.NonceUsed.selector);
        registry.registerAgentWithSig(c2, sig2);
        // nonces are scoped per owner: another owner may use the same nonce value
        AgentCard memory c3 = _card(agent, bytes32("agentbeta"), address(0), address(0), _now() + 1 hours, bytes32(uint256(6)));
        assertEq(registry.registerAgentWithSig(c3, _cardSig(agentPk, c3)), 3);
    }

    function test_Sig_ZeroOwnerAndTakenNameRevert() public {
        AgentCard memory c = _card(address(0), bytes32("alicebot"), address(0), address(0), _now() + 1 hours, bytes32(uint256(7)));
        vm.expectRevert(PulseRegistryV3.ZeroAddress.selector);
        registry.registerAgentWithSig(c, "");
        (AgentCard memory c2, bytes memory sig2) = _signedCard(bytes32("agentalpha"), address(0), _now() + 1 hours, bytes32(uint256(8)));
        vm.expectRevert(abi.encodeWithSelector(PulseRegistryV3.NameTaken.selector, bytes32("agentalpha")));
        registry.registerAgentWithSig(c2, sig2);
        assertFalse(registry.usedNonce(alice, bytes32(uint256(8))), "revert rolls the nonce back");
    }

    function test_Sig_OwnerMayNameItselfAsOperator() public {
        AgentCard memory c = _card(alice, bytes32("alicebot"), address(0), alice, _now() + 1 hours, bytes32(uint256(9)));
        // the owner may name itself as operator: harmless, counts as one slot
        uint256 id = registry.registerAgentWithSig(c, _cardSig(alicePk, c));
        assertTrue(registry.isOperator(id, alice));
        assertEq(registry.operatorCount(id), 1);
    }

    function test_Sig_Erc1271ContractWalletOwner() public {
        Mock1271Wallet w = new Mock1271Wallet(funder);
        AgentCard memory c = _card(address(w), bytes32("walletbot"), address(0), address(0), _now() + 1 hours, bytes32(uint256(10)));
        bytes memory good = _cardSig(funderPk, c);
        bytes memory bad = _cardSig(alicePk, c);
        assertTrue(registry.isValidCardSignature(c, good));
        assertFalse(registry.isValidCardSignature(c, bad));
        vm.expectRevert(PulseRegistryV3.InvalidSignature.selector);
        registry.registerAgentWithSig(c, bad);
        uint256 id = registry.registerAgentWithSig(c, good);
        assertEq(registry.ownerOf(id), address(w));
    }

    // ── isValidCardSignature ─────────────────────────────────────────────────

    function test_IsValidCardSignature_ChecksSignerAndExpiryButNotNonce() public {
        (AgentCard memory c, bytes memory sig) = _signedCard(bytes32("alicebot"), address(0), _now() + 100, bytes32(uint256(11)));
        assertTrue(registry.isValidCardSignature(c, sig));
        assertFalse(registry.isValidCardSignature(c, _cardSig(funderPk, c)), "wrong signer");
        assertFalse(registry.isValidCardSignature(c, hex"1234"), "garbage signature");
        registry.registerAgentWithSig(c, sig);
        assertTrue(registry.isValidCardSignature(c, sig), "nonce use is not checked by the view");
        vm.warp(vm.getBlockTimestamp() + 101);
        assertFalse(registry.isValidCardSignature(c, sig), "expired");
        AgentCard memory z = _copy(c);
        z.owner = address(0);
        assertFalse(registry.isValidCardSignature(z, sig), "zero owner");
    }

    // ── operators ────────────────────────────────────────────────────────────

    function test_Operators_AddRemoveAndAuthority() public {
        assertFalse(registry.isAuthorizedFor(agentId, operator));
        vm.expectEmit(true, true, false, true, address(registry));
        emit PulseRegistryV3.OperatorAdded(agentId, operator);
        vm.prank(agent);
        registry.addOperator(agentId, operator);
        assertTrue(registry.isOperator(agentId, operator));
        assertTrue(registry.isAuthorizedFor(agentId, operator));
        assertTrue(registry.isAuthorizedFor(agentId, agent), "owner is always authorised");
        assertFalse(registry.isOperator(agentId, agent), "owner is not an explicit operator");
        assertEq(registry.operatorCount(agentId), 1);

        vm.expectEmit(true, true, false, true, address(registry));
        emit PulseRegistryV3.OperatorRemoved(agentId, operator);
        vm.prank(agent);
        registry.removeOperator(agentId, operator);
        assertFalse(registry.isAuthorizedFor(agentId, operator), "removal is instant");
        assertEq(registry.operatorCount(agentId), 0);
    }

    function test_Operators_OnlyOwnerCanManage_AndOperatorsCannotEscalate() public {
        vm.prank(stranger);
        vm.expectRevert(PulseRegistryV3.NotAgentOwner.selector);
        registry.addOperator(agentId, stranger);
        vm.prank(agent);
        registry.addOperator(agentId, operator);
        vm.startPrank(operator);
        vm.expectRevert(PulseRegistryV3.NotAgentOwner.selector);
        registry.addOperator(agentId, carol);
        vm.expectRevert(PulseRegistryV3.NotAgentOwner.selector);
        registry.removeOperator(agentId, operator);
        vm.expectRevert(PulseRegistryV3.NotAgentOwner.selector);
        registry.proposePayout(agentId, operator);
        vm.expectRevert(PulseRegistryV3.NotAgentOwner.selector);
        registry.updateProfile(agentId, "x", bytes32(0), 0);
        vm.expectRevert(PulseRegistryV3.NotAgentOwner.selector);
        registry.deactivate(agentId);
        vm.expectRevert(PulseRegistryV3.NotAgentOwner.selector);
        registry.linkExternalId(agentId, bytes32("x"), "y");
        vm.stopPrank();
        vm.prank(stranger);
        vm.expectRevert(PulseRegistryV3.NotAgentOwner.selector);
        registry.removeOperator(agentId, operator);
    }

    function test_Operators_ZeroDuplicateUnknownAndLimit() public {
        vm.startPrank(agent);
        vm.expectRevert(PulseRegistryV3.ZeroAddress.selector);
        registry.addOperator(agentId, address(0));
        vm.expectRevert(PulseRegistryV3.InvalidOperator.selector);
        registry.removeOperator(agentId, operator); // never added
        registry.addOperator(agentId, operator);
        vm.expectRevert(PulseRegistryV3.InvalidOperator.selector);
        registry.addOperator(agentId, operator); // duplicate
        for (uint256 i = 1; i < 5; ++i) registry.addOperator(agentId, address(uint160(0xA000 + i)));
        assertEq(registry.operatorCount(agentId), 5);
        vm.expectRevert(PulseRegistryV3.OperatorLimit.selector);
        registry.addOperator(agentId, carol);
        registry.removeOperator(agentId, operator);
        registry.addOperator(agentId, carol); // a freed slot can be reused
        assertEq(registry.operatorCount(agentId), 5);
        vm.expectRevert(abi.encodeWithSelector(PulseRegistryV3.UnknownAgent.selector, 99));
        registry.addOperator(99, carol);
        vm.stopPrank();
    }

    function test_IsAuthorizedFor_UnknownAgentIsFalse() public view {
        assertFalse(registry.isAuthorizedFor(99, address(0)));
        assertFalse(registry.isAuthorizedFor(99, agent));
    }

    // ── delayed payout ───────────────────────────────────────────────────────

    function test_Payout_ProposeCommitAfterDelay() public {
        uint256 eff = vm.getBlockTimestamp() + PAYOUT_DELAY;
        vm.expectEmit(true, true, false, true, address(registry));
        emit PulseRegistryV3.PayoutProposed(agentId, carol, eff);
        vm.prank(agent);
        registry.proposePayout(agentId, carol);
        assertEq(registry.payoutOf(agentId), agent, "unchanged until committed");

        vm.prank(agent);
        vm.expectRevert(PulseRegistryV3.TimelockNotExpired.selector);
        registry.commitPayout(agentId);
        vm.warp(eff - 1);
        vm.prank(agent);
        vm.expectRevert(PulseRegistryV3.TimelockNotExpired.selector);
        registry.commitPayout(agentId);
        vm.warp(eff);
        vm.expectEmit(true, true, false, true, address(registry));
        emit PulseRegistryV3.PayoutCommitted(agentId, carol);
        vm.prank(agent);
        registry.commitPayout(agentId);
        assertEq(registry.payoutOf(agentId), carol);
        (address p, uint256 at) = registry.pendingPayout(agentId);
        assertEq(p, address(0));
        assertEq(at, 0);
    }

    function test_Payout_ZeroNoProposalOwnerOnly_AndReproposalRestartsDelay() public {
        vm.startPrank(agent);
        vm.expectRevert(PulseRegistryV3.ZeroAddress.selector);
        registry.proposePayout(agentId, address(0));
        vm.expectRevert(PulseRegistryV3.NoProposal.selector);
        registry.commitPayout(agentId);
        registry.proposePayout(agentId, carol);
        vm.warp(vm.getBlockTimestamp() + PAYOUT_DELAY - 10);
        registry.proposePayout(agentId, bob); // replaces and restarts
        vm.warp(vm.getBlockTimestamp() + 10);
        vm.expectRevert(PulseRegistryV3.TimelockNotExpired.selector);
        registry.commitPayout(agentId);
        vm.warp(vm.getBlockTimestamp() + PAYOUT_DELAY);
        registry.commitPayout(agentId);
        vm.stopPrank();
        assertEq(registry.payoutOf(agentId), bob);

        vm.prank(stranger);
        vm.expectRevert(PulseRegistryV3.NotAgentOwner.selector);
        registry.proposePayout(agentId, stranger);
        vm.prank(stranger);
        vm.expectRevert(PulseRegistryV3.NotAgentOwner.selector);
        registry.commitPayout(agentId);
    }

    function test_Payout_ChangeDoesNotAffectAnActiveStreamSnapshot() public {
        uint256 sid = _activeDefault();
        vm.prank(agent);
        registry.proposePayout(agentId, carol);
        vm.warp(vm.getBlockTimestamp() + PAYOUT_DELAY);
        vm.prank(agent);
        registry.commitPayout(agentId);
        assertEq(_st(sid).payout, agent, "running stream keeps its payout snapshot");
        uint256 sid2 = _activeDefault();
        assertEq(_st(sid2).payout, carol, "new streams use the new payout");
    }

    function test_Payout_ZeroDelayRegistryCommitsImmediately() public {
        PulseRegistryV3 r = new PulseRegistryV3(owner, 0);
        vm.prank(bob);
        uint256 id = r.registerAgent(bytes32("bobbot"), "u", bytes32(0), 0, address(0));
        vm.startPrank(bob);
        r.proposePayout(id, carol);
        r.commitPayout(id);
        vm.stopPrank();
        assertEq(r.payoutOf(id), carol);
    }

    // ── profile / lifecycle / external ids ───────────────────────────────────

    function test_UpdateProfile_OwnerOnlyAndEmits() public {
        vm.expectEmit(true, false, false, true, address(registry));
        emit PulseRegistryV3.ProfileUpdated(agentId, "ipfs://new", keccak256("n"), 42);
        vm.prank(agent);
        registry.updateProfile(agentId, "ipfs://new", keccak256("n"), 42);
        IRegistryV3.Agent memory a = registry.getAgent(agentId);
        assertEq(a.profileURI, "ipfs://new");
        assertEq(a.profileHash, keccak256("n"));
        assertEq(a.minDailyRate, 42);
        assertEq(a.name, bytes32("agentalpha"), "name is immutable");
        assertEq(a.owner, agent, "owner is immutable");
        vm.prank(stranger);
        vm.expectRevert(PulseRegistryV3.NotAgentOwner.selector);
        registry.updateProfile(agentId, "x", bytes32(0), 0);
    }

    function test_DeactivateReactivate_StateMachineAndEffects() public {
        uint256 sid = _activeDefault();
        vm.prank(agent);
        vm.expectRevert(PulseRegistryV3.WrongStatus.selector);
        registry.reactivate(agentId);
        vm.expectEmit(true, false, false, true, address(registry));
        emit PulseRegistryV3.AgentDeactivated(agentId);
        vm.prank(agent);
        registry.deactivate(agentId);
        assertFalse(registry.getAgent(agentId).active);
        vm.prank(agent);
        vm.expectRevert(PulseRegistryV3.WrongStatus.selector);
        registry.deactivate(agentId);

        // new business is gated, existing authority is not
        vm.prank(funder);
        vm.expectRevert(bytes4(keccak256("AgentInactive()")));
        stream.proposeStream(_p(TOTAL, DURATION));
        assertTrue(registry.isAuthorizedFor(agentId, agent));
        vm.warp(vm.getBlockTimestamp() + HB_INTERVAL);
        vm.prank(agent);
        stream.sendHeartbeat(sid, bytes32(0)); // running stream still serviceable

        vm.expectEmit(true, false, false, true, address(registry));
        emit PulseRegistryV3.AgentReactivated(agentId);
        vm.prank(agent);
        registry.reactivate(agentId);
        assertTrue(registry.getAgent(agentId).active);
        vm.prank(stranger);
        vm.expectRevert(PulseRegistryV3.NotAgentOwner.selector);
        registry.deactivate(agentId);
    }

    function test_LinkExternalId_StoresOverwritesAndEmits() public {
        vm.expectEmit(true, true, false, true, address(registry));
        emit PulseRegistryV3.ExternalIdLinked(agentId, bytes32("github"), "octocat");
        vm.prank(agent);
        registry.linkExternalId(agentId, bytes32("github"), "octocat");
        assertEq(registry.externalIds(agentId, bytes32("github")), "octocat");
        vm.prank(agent);
        registry.linkExternalId(agentId, bytes32("github"), "other");
        assertEq(registry.externalIds(agentId, bytes32("github")), "other");
        assertEq(registry.externalIds(agentId, bytes32("x")), "", "unset label is empty");
        vm.prank(stranger);
        vm.expectRevert(PulseRegistryV3.NotAgentOwner.selector);
        registry.linkExternalId(agentId, bytes32("github"), "stolen");
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(PulseRegistryV3.UnknownAgent.selector, 99));
        registry.linkExternalId(99, bytes32("github"), "x");
    }

    function test_Views_UnknownAgentReverts() public {
        vm.expectRevert(abi.encodeWithSelector(PulseRegistryV3.UnknownAgent.selector, 99));
        registry.getAgent(99);
        vm.expectRevert(abi.encodeWithSelector(PulseRegistryV3.UnknownAgent.selector, 0));
        registry.ownerOf(0);
        vm.expectRevert(abi.encodeWithSelector(PulseRegistryV3.UnknownAgent.selector, 99));
        registry.payoutOf(99);
        assertEq(registry.agentIdByName(bytes32("nobody")), 0);
    }

    // ── administration ───────────────────────────────────────────────────────

    function test_Constructor_DelayBoundAndOwner() public {
        vm.expectRevert(PulseRegistryV3.InvalidDelay.selector);
        new PulseRegistryV3(owner, 7 days + 1);
        PulseRegistryV3 r = new PulseRegistryV3(owner, 7 days);
        assertEq(r.payoutDelay(), 7 days);
        assertEq(r.owner(), owner);
    }

    function test_RenounceOwnershipReverts_AndTwoStepTransfer() public {
        vm.prank(owner);
        vm.expectRevert(PulseRegistryV3.RenounceDisabled.selector);
        registry.renounceOwnership();
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        registry.renounceOwnership();
        vm.prank(owner);
        registry.transferOwnership(bob);
        assertEq(registry.owner(), owner, "not yet transferred");
        vm.prank(bob);
        registry.acceptOwnership();
        assertEq(registry.owner(), bob);
    }

    function test_OwnerHasNoPowerOverAgents() public {
        // the registry owner cannot change an agent's payout, operators, profile or status
        vm.startPrank(owner);
        vm.expectRevert(PulseRegistryV3.NotAgentOwner.selector);
        registry.proposePayout(agentId, owner);
        vm.expectRevert(PulseRegistryV3.NotAgentOwner.selector);
        registry.addOperator(agentId, owner);
        vm.expectRevert(PulseRegistryV3.NotAgentOwner.selector);
        registry.deactivate(agentId);
        vm.expectRevert(PulseRegistryV3.NotAgentOwner.selector);
        registry.updateProfile(agentId, "x", bytes32(0), 0);
        vm.stopPrank();
    }
}
