// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {CardTestBase, ReceiptTestBase} from "./PulseRecords.Base.t.sol";
import {PulseCardRegistry} from "../../records/PulseCardRegistry.sol";
import {PulseReceiptRegistry} from "../../records/PulseReceiptRegistry.sol";
import {
    PulseCardRegistryV2,
    PulseReceiptRegistryV2,
    CardGapV2,
    ReceiptGapV2,
    Mock1271Wallet
} from "./PulseRecords.Mocks.sol";

contract PulseCardUpgradeStateTest is CardTestBase {
    bytes32 internal constant H1 = keccak256("card-1");
    bytes32 internal constant H2 = keccak256("card-2");
    bytes32 internal constant H3 = keccak256("card-3");
    bytes32 internal constant H4 = keccak256("card-4");

    function setUp() public override {
        super.setUp();
        vm.prank(owner);
        reg.setSchema(SCHEMA2, false, "ipfs://inactive");
        vm.startPrank(alice);
        reg.publishCard(H1, 1, SCHEMA, hex"aa");
        reg.publishCard(H2, 2, SCHEMA, hex"bbbb");
        reg.publishCard(H3, 3, SCHEMA, hex"cccccc");
        reg.revokeCard(H2);
        reg.revokeAllBefore(2); // floors H1
        vm.stopPrank();
        _publish(bob, H1, 9);
        _publish(carol, H4, 1);
        vm.prank(carol);
        reg.revokeCard(H4);
        vm.prank(owner);
        reg.transferOwnership(bob); // pending owner must survive too
    }

    /// @dev Hash of every observable V1 getter for the fixtures.
    function _snapshot(PulseCardRegistry r) internal view returns (bytes32) {
        address[3] memory who = [alice, bob, carol];
        bytes32[4] memory hs = [H1, H2, H3, H4];
        bytes memory acc;
        for (uint256 i; i < 3; ++i) {
            (bytes32 h, uint64 v, uint64 at, bytes32 sid, bool rev) = r.currentCard(who[i]);
            acc = abi.encode(acc, h, v, at, sid, rev, r.minValidVersion(who[i]));
            for (uint256 j; j < 4; ++j) {
                acc = abi.encode(acc, uint8(r.statusOf(who[i], hs[j])), r.cardRecord(who[i], hs[j]));
            }
        }
        (bool a1, string memory u1, uint64 t1) = r.schemas(SCHEMA);
        (bool a2, string memory u2, uint64 t2) = r.schemas(SCHEMA2);
        return keccak256(abi.encode(acc, a1, u1, t1, a2, u2, t2, r.owner(), r.pendingOwner(), r.upgradeDelay()));
    }

    function _doUpgrade(address newImpl, bytes memory data) internal {
        vm.prank(owner);
        reg.proposeUpgrade(newImpl);
        vm.warp(block.timestamp + DELAY);
        vm.prank(owner);
        reg.upgradeToAndCall(newImpl, data);
    }

    function test_FixturesSane() public view {
        assertTrue(reg.statusOf(alice, H1) == PulseCardRegistry.CardStatus.Revoked);
        assertTrue(reg.statusOf(alice, H2) == PulseCardRegistry.CardStatus.Revoked);
        assertTrue(reg.statusOf(alice, H3) == PulseCardRegistry.CardStatus.Current);
        assertTrue(reg.statusOf(bob, H1) == PulseCardRegistry.CardStatus.Current);
        assertTrue(reg.statusOf(carol, H4) == PulseCardRegistry.CardStatus.Revoked);
    }

    function test_UpgradeKeepsAllStateOnSameProxy() public {
        bytes32 before_ = _snapshot(reg);
        address proxy = address(reg);
        address v2 = address(new PulseCardRegistryV2());
        _doUpgrade(v2, abi.encodeCall(PulseCardRegistryV2.initializeV2, (42)));

        assertEq(address(reg), proxy);
        assertEq(_implOf(proxy), v2);
        assertEq(_snapshot(reg), before_, "old state must be identical");
        assertEq(reg.proposedImplementation(), address(0));
        assertEq(reg.upgradeEffectiveAt(), 0);
        assertEq(reg.owner(), owner);
        assertEq(reg.pendingOwner(), bob);
        assertEq(PulseCardRegistryV2(proxy).extra(), 42);
        assertEq(PulseCardRegistryV2(proxy).version2(), 2);
    }

    function test_NewFieldDoesNotCorruptOldDataAndOldFunctionsStillWork() public {
        address v2 = address(new PulseCardRegistryV2());
        _doUpgrade(v2, "");
        bytes32 before_ = _snapshot(reg);
        PulseCardRegistryV2 r2 = PulseCardRegistryV2(address(reg));
        assertEq(r2.extra(), 0);
        vm.prank(owner);
        r2.setExtra(type(uint256).max);
        assertEq(r2.extra(), type(uint256).max);
        assertEq(_snapshot(reg), before_);

        // V1 behaviours continue: versioning, floors, revocation, schema gating
        vm.expectRevert(PulseCardRegistry.InvalidVersion.selector);
        vm.prank(alice);
        reg.publishCard(keccak256("x"), 3, SCHEMA, "");
        vm.expectRevert(PulseCardRegistry.CardAlreadyRevoked.selector);
        vm.prank(alice);
        reg.revokeCard(H2);
        vm.expectRevert(PulseCardRegistry.SchemaInactive.selector);
        vm.prank(alice);
        reg.publishCard(keccak256("x"), 10, SCHEMA2, "");
        _publish(alice, keccak256("x"), 10);
        assertTrue(reg.statusOf(alice, H3) == PulseCardRegistry.CardStatus.Superseded);
        assertEq(r2.extra(), type(uint256).max);
    }

    function test_GapMirrorV2UsesGapWithoutCorruption() public {
        address proxy = address(reg);
        // V1 layout: delay=0, proposed=1, effective=2, schemas=3, cards=4, current=5, floor=6, gap=7..56
        assertEq(uint256(vm.load(proxy, bytes32(uint256(0)))), DELAY);
        assertEq(uint256(vm.load(proxy, bytes32(uint256(7)))), 0);
        assertEq(uint256(vm.load(proxy, bytes32(uint256(8)))), 0);

        address v2 = address(new CardGapV2());
        _doUpgrade(v2, "");
        CardGapV2 m = CardGapV2(proxy);

        // old data intact through the mirror's own reader
        (uint64 ver, uint64 at, bytes32 sid, bool rev, bytes memory meta) = m.cards(alice, H2);
        assertEq(ver, 2);
        assertEq(at, uint64(T0));
        assertEq(sid, SCHEMA);
        assertTrue(rev);
        assertEq(meta, hex"bbbb");
        (ver,,, rev, meta) = m.cards(bob, H1);
        assertEq(ver, 9);
        assertFalse(rev);
        assertEq(meta.length, 0);
        assertEq(m.currentCardHash(alice), H3);
        assertEq(m.minValidVersion(alice), 2);
        (bool act,, uint64 added) = m.schemas(SCHEMA);
        assertTrue(act);
        assertEq(added, uint64(T0));
        assertEq(m.upgradeDelay(), DELAY);
        assertEq(m.owner(), owner);
        assertEq(m.pendingOwner(), bob);
        assertEq(m.newField(), 0);
        assertEq(m.newMap(alice), 0);

        // new fields live in the (previously empty) gap slots and touch nothing else
        m.setNew(0xdead, alice, 0xbeef);
        assertEq(uint256(vm.load(proxy, bytes32(uint256(7)))), 0xdead);
        assertEq(m.newField(), 0xdead);
        assertEq(m.newMap(alice), 0xbeef);
        assertEq(m.currentCardHash(alice), H3);
        assertEq(m.minValidVersion(alice), 2);
        (ver,,, rev,) = m.cards(alice, H3);
        assertEq(ver, 3);
        assertFalse(rev);
        assertEq(m.upgradeDelay(), DELAY);
    }

    function test_UpgradeChainTwoHops() public {
        bytes32 before_ = _snapshot(reg);
        _doUpgrade(address(new PulseCardRegistryV2()), "");
        _doUpgrade(address(new PulseCardRegistryV2()), "");
        assertEq(_snapshot(reg), before_);
        assertEq(reg.proposedImplementation(), address(0));
    }

    function test_UpgradeRestoresV1Too() public {
        // downgrade path through the same timelock keeps state (V1 -> V2 -> V1)
        bytes32 before_ = _snapshot(reg);
        _doUpgrade(address(new PulseCardRegistryV2()), "");
        _doUpgrade(address(new PulseCardRegistry()), "");
        assertEq(_snapshot(reg), before_);
    }

    function test_RevertUpgradeWithoutProposalKeepsState() public {
        bytes32 before_ = _snapshot(reg);
        address v2 = address(new PulseCardRegistryV2());
        vm.expectRevert(PulseCardRegistry.NoProposal.selector);
        vm.prank(owner);
        reg.upgradeToAndCall(v2, "");
        assertEq(_snapshot(reg), before_);
        assertEq(_implOf(address(reg)), address(impl));
    }
}

contract PulseReceiptUpgradeStateTest is ReceiptTestBase {
    address internal wallet;
    PulseReceiptRegistry.Receipt internal r1;

    function setUp() public override {
        super.setUp();
        vm.startPrank(owner);
        reg.setSchema(SCHEMA2, false, "ipfs://inactive");
        reg.setIssuerLabel(issuer, "Acme");
        reg.transferOwnership(bob);
        vm.stopPrank();
        r1 = _submitOk(keccak256("h1"), bytes32(uint256(1)));
        _submitOk(keccak256("h2"), bytes32(uint256(2)));
        // second agent via ERC-1271 wallet issuer
        wallet = address(new Mock1271Wallet(issuer));
        PulseReceiptRegistry.Receipt memory r = _receipt(keccak256("h3"), bytes32(uint256(3)));
        r.agent = bob;
        r.outcome = 3;
        vm.prank(carol);
        reg.submitReceipt(r, URI, wallet, _sign(issuerKey, r));
    }

    function _snapshot(PulseReceiptRegistry r) internal view returns (bytes32) {
        PulseReceiptRegistry.Entry[] memory ea = r.getEntries(agent, 0, 100);
        PulseReceiptRegistry.Entry[] memory eb = r.getEntries(bob, 0, 100);
        (bool a1, string memory u1, uint64 t1) = r.schemas(SCHEMA);
        (bool a2, string memory u2, uint64 t2) = r.schemas(SCHEMA2);
        bytes32 flags = keccak256(
            abi.encode(
                r.usedNonce(issuer, bytes32(uint256(1))),
                r.usedNonce(issuer, bytes32(uint256(2))),
                r.usedNonce(wallet, bytes32(uint256(3))),
                r.usedNonce(issuer, bytes32(uint256(3))),
                r.hasReceipt(agent, issuer, keccak256("h1")),
                r.hasReceipt(bob, wallet, keccak256("h3")),
                r.hasReceipt(bob, issuer, keccak256("h3")),
                r.issuerLabel(issuer),
                r.issuerLabel(wallet)
            )
        );
        return keccak256(
            abi.encode(
                ea, eb, flags, a1, u1, t1, a2, u2, t2, r.owner(), r.pendingOwner(), r.upgradeDelay(), r.receiptDigest(r1)
            )
        );
    }

    function _doUpgrade(address newImpl, bytes memory data) internal {
        vm.prank(owner);
        reg.proposeUpgrade(newImpl);
        vm.warp(block.timestamp + DELAY);
        vm.prank(owner);
        reg.upgradeToAndCall(newImpl, data);
    }

    function test_UpgradeKeepsAllStateOnSameProxy() public {
        bytes32 before_ = _snapshot(reg);
        address proxy = address(reg);
        address v2 = address(new PulseReceiptRegistryV2());
        _doUpgrade(v2, abi.encodeCall(PulseReceiptRegistryV2.initializeV2, (7)));
        assertEq(address(reg), proxy);
        assertEq(_implOf(proxy), v2);
        assertEq(_snapshot(reg), before_);
        assertEq(reg.proposedImplementation(), address(0));
        assertEq(reg.upgradeEffectiveAt(), 0);
        assertEq(reg.entryCount(agent), 2);
        assertEq(reg.entryCount(bob), 1);
        assertEq(reg.issuerLabel(issuer), "Acme");
        assertEq(PulseReceiptRegistryV2(proxy).extra(), 7);
        assertEq(PulseReceiptRegistryV2(proxy).version2(), 2);
    }

    function test_BehaviourContinuesAfterUpgrade() public {
        _doUpgrade(address(new PulseReceiptRegistryV2()), "");
        PulseReceiptRegistryV2 r2 = PulseReceiptRegistryV2(address(reg));
        vm.prank(owner);
        r2.setExtra(123);
        bytes32 before_ = _snapshot(reg);

        // the same EIP-712 domain: a signature created against the proxy still validates
        PulseReceiptRegistry.Receipt memory r = _receipt(keccak256("new"), bytes32(uint256(50)));
        _submitAs(relayer, r, _sign(issuerKey, r));
        assertEq(reg.entryCount(agent), 3);
        assertEq(reg.entryAt(agent, 2).receiptHash, keccak256("new"));
        assertEq(r2.extra(), 123);

        // replay and duplicate protections persist across the upgrade
        PulseReceiptRegistry.Receipt memory replay = _receipt(keccak256("other"), bytes32(uint256(1)));
        bytes memory sig = _sign(issuerKey, replay);
        vm.expectRevert(PulseReceiptRegistry.NonceUsed.selector);
        _submitAs(relayer, replay, sig);
        PulseReceiptRegistry.Receipt memory dup = _receipt(keccak256("h1"), bytes32(uint256(51)));
        sig = _sign(issuerKey, dup);
        vm.expectRevert(PulseReceiptRegistry.DuplicateReceipt.selector);
        _submitAs(relayer, dup, sig);
        // inactive schema still inactive
        PulseReceiptRegistry.Receipt memory bad = _receipt(keccak256("zz"), bytes32(uint256(52)));
        bad.schemaId = SCHEMA2;
        sig = _sign(issuerKey, bad);
        vm.expectRevert(PulseReceiptRegistry.SchemaInactive.selector);
        _submitAs(relayer, bad, sig);
        assertTrue(before_ != bytes32(0));
    }

    function test_OldEntriesUntouchedByNewWrites() public {
        _doUpgrade(address(new PulseReceiptRegistryV2()), "");
        PulseReceiptRegistry.Entry memory first = reg.entryAt(agent, 0);
        for (uint256 i; i < 5; ++i) {
            _submitOk(bytes32(i + 500), bytes32(i + 500));
        }
        PulseReceiptRegistry.Entry memory again = reg.entryAt(agent, 0);
        assertEq(keccak256(abi.encode(first)), keccak256(abi.encode(again)));
        assertEq(reg.entryCount(agent), 7);
    }

    function test_GapMirrorV2UsesGapWithoutCorruption() public {
        address proxy = address(reg);
        // V1 layout: delay=0 proposed=1 effective=2 schemas=3 entries=4 nonce=5 hasReceipt=6 label=7, gap=8..57
        assertEq(uint256(vm.load(proxy, bytes32(uint256(0)))), DELAY);
        assertEq(uint256(vm.load(proxy, bytes32(uint256(8)))), 0);
        assertEq(uint256(vm.load(proxy, bytes32(uint256(9)))), 0);

        bytes32 domainBefore = reg.receiptDigest(r1);
        address v2 = address(new ReceiptGapV2());
        _doUpgrade(v2, "");
        ReceiptGapV2 m = ReceiptGapV2(proxy);

        assertEq(m.entryCount(agent), 2);
        (address iss, address sub, bytes32 h,, uint8 outcome,, uint64 subAt, uint64 ver, bytes memory meta) =
            m.entries(agent, 0);
        assertEq(iss, issuer);
        assertEq(sub, relayer);
        assertEq(h, keccak256("h1"));
        assertEq(outcome, 1);
        assertEq(subAt, uint64(T0));
        assertEq(ver, 1);
        assertEq(meta.length, 0);
        (iss,,,, outcome,,,,) = m.entries(bob, 0);
        assertEq(iss, wallet);
        assertEq(outcome, 3);
        assertTrue(m.usedNonce(issuer, bytes32(uint256(1))));
        assertTrue(m.hasReceipt(agent, issuer, keccak256("h2")));
        assertEq(m.issuerLabel(issuer), "Acme");
        assertEq(m.owner(), owner);
        assertEq(m.pendingOwner(), bob);
        assertEq(m.upgradeDelay(), DELAY);
        (bool act,, uint64 added) = m.schemas(SCHEMA);
        assertTrue(act);
        assertEq(added, uint64(T0));
        (, string memory name, string memory version,, address vc,,) = m.eip712Domain();
        assertEq(name, "PulseRank Receipts");
        assertEq(version, "1");
        assertEq(vc, proxy);
        assertEq(_digestFor(proxy, r1), domainBefore);

        m.setNew(0xfeed, alice, 0xcafe);
        assertEq(uint256(vm.load(proxy, bytes32(uint256(8)))), 0xfeed);
        assertEq(m.newField(), 0xfeed);
        assertEq(m.newMap(alice), 0xcafe);
        assertEq(m.entryCount(agent), 2);
        assertEq(m.issuerLabel(issuer), "Acme");
        assertTrue(m.usedNonce(issuer, bytes32(uint256(2))));
        assertEq(m.upgradeDelay(), DELAY);
    }

    function test_UpgradeChainTwoHops() public {
        bytes32 before_ = _snapshot(reg);
        _doUpgrade(address(new PulseReceiptRegistryV2()), "");
        _doUpgrade(address(new PulseReceiptRegistryV2()), "");
        assertEq(_snapshot(reg), before_);
    }
}
