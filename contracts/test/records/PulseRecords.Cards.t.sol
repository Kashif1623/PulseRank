// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {CardTestBase} from "./PulseRecords.Base.t.sol";
import {PulseCardRegistry} from "../../records/PulseCardRegistry.sol";

contract PulseCardsTest is CardTestBase {
    bytes32 internal constant H1 = keccak256("card-1");
    bytes32 internal constant H2 = keccak256("card-2");
    bytes32 internal constant H3 = keccak256("card-3");

    PulseCardRegistry.CardStatus internal constant UNKNOWN = PulseCardRegistry.CardStatus.Unknown;
    PulseCardRegistry.CardStatus internal constant CURRENT = PulseCardRegistry.CardStatus.Current;
    PulseCardRegistry.CardStatus internal constant SUPERSEDED = PulseCardRegistry.CardStatus.Superseded;
    PulseCardRegistry.CardStatus internal constant REVOKED = PulseCardRegistry.CardStatus.Revoked;

    // ───── publish happy path ─────

    function test_PublishStoresRecordAndBecomesCurrent() public {
        vm.prank(alice);
        reg.publishCard(H1, 1, SCHEMA, hex"c0ffee");
        (bytes32 h, uint64 v, uint64 at, bytes32 sid, bool revoked) = reg.currentCard(alice);
        assertEq(h, H1);
        assertEq(v, 1);
        assertEq(at, uint64(T0));
        assertEq(sid, SCHEMA);
        assertFalse(revoked);
        PulseCardRegistry.CardRecord memory rec = reg.cardRecord(alice, H1);
        assertEq(rec.metadata, hex"c0ffee");
        assertEq(rec.version, 1);
        assertFalse(rec.revoked);
        assertTrue(reg.statusOf(alice, H1) == CURRENT);
    }

    function test_PublishEmitsEvent() public {
        vm.expectEmit(true, true, true, true, address(reg));
        emit PulseCardRegistry.CardPublished(alice, H1, 3, SCHEMA, hex"0102");
        vm.prank(alice);
        reg.publishCard(H1, 3, SCHEMA, hex"0102");
    }

    function test_PublishCanSkipVersions() public {
        _publish(alice, H1, 1);
        _publish(alice, H2, 100);
        (, uint64 v,,,) = reg.currentCard(alice);
        assertEq(v, 100);
    }

    function test_MetadataExactlyAtCapAccepted() public {
        vm.prank(alice);
        reg.publishCard(H1, 1, SCHEMA, new bytes(1024));
        assertEq(reg.cardRecord(alice, H1).metadata.length, 1024);
    }

    // ───── publish reverts ─────

    function test_RevertPublishZeroHash() public {
        vm.expectRevert(PulseCardRegistry.InvalidCardHash.selector);
        vm.prank(alice);
        reg.publishCard(bytes32(0), 1, SCHEMA, "");
    }

    function test_RevertPublishUnknownSchema() public {
        vm.expectRevert(PulseCardRegistry.SchemaInactive.selector);
        vm.prank(alice);
        reg.publishCard(H1, 1, SCHEMA2, "");
    }

    function test_RevertPublishZeroSchema() public {
        vm.expectRevert(PulseCardRegistry.SchemaInactive.selector);
        vm.prank(alice);
        reg.publishCard(H1, 1, bytes32(0), "");
    }

    function test_RevertPublishInactiveSchema() public {
        vm.prank(owner);
        reg.setSchema(SCHEMA, false, "ipfs://schema-1");
        vm.expectRevert(PulseCardRegistry.SchemaInactive.selector);
        vm.prank(alice);
        reg.publishCard(H1, 1, SCHEMA, "");
    }

    function test_RevertPublishMetadataTooLong() public {
        vm.expectRevert(PulseCardRegistry.DataTooLong.selector);
        vm.prank(alice);
        reg.publishCard(H1, 1, SCHEMA, new bytes(1025));
    }

    function test_RevertPublishVersionZero() public {
        vm.expectRevert(PulseCardRegistry.InvalidVersion.selector);
        vm.prank(alice);
        reg.publishCard(H1, 0, SCHEMA, "");
    }

    function test_RevertPublishSameVersionAgain() public {
        _publish(alice, H1, 5);
        vm.expectRevert(PulseCardRegistry.InvalidVersion.selector);
        vm.prank(alice);
        reg.publishCard(H2, 5, SCHEMA, "");
    }

    function test_RevertPublishLowerVersion() public {
        _publish(alice, H1, 5);
        vm.expectRevert(PulseCardRegistry.InvalidVersion.selector);
        vm.prank(alice);
        reg.publishCard(H2, 4, SCHEMA, "");
    }

    function test_RevertPublishDuplicateHash() public {
        _publish(alice, H1, 1);
        vm.expectRevert(PulseCardRegistry.CardAlreadyPublished.selector);
        vm.prank(alice);
        reg.publishCard(H1, 2, SCHEMA, "");
    }

    function test_RevertPublishHashAfterRevocation() public {
        _publish(alice, H1, 1);
        vm.prank(alice);
        reg.revokeCard(H1);
        vm.expectRevert(PulseCardRegistry.CardAlreadyPublished.selector);
        vm.prank(alice);
        reg.publishCard(H1, 2, SCHEMA, "");
    }

    function test_RevertPublishSupersededHashAgain() public {
        _publish(alice, H1, 1);
        _publish(alice, H2, 2);
        vm.expectRevert(PulseCardRegistry.CardAlreadyPublished.selector);
        vm.prank(alice);
        reg.publishCard(H1, 3, SCHEMA, "");
    }

    function test_PublishAfterRevokingCurrentStillNeedsHigherVersion() public {
        _publish(alice, H1, 5);
        vm.prank(alice);
        reg.revokeCard(H1);
        vm.expectRevert(PulseCardRegistry.InvalidVersion.selector);
        vm.prank(alice);
        reg.publishCard(H2, 5, SCHEMA, "");
        _publish(alice, H2, 6);
        assertTrue(reg.statusOf(alice, H2) == CURRENT);
    }

    // ───── statusOf / currentCard ─────

    function test_StatusUnknown() public view {
        assertTrue(reg.statusOf(alice, H1) == UNKNOWN);
        assertTrue(reg.statusOf(address(0), bytes32(0)) == UNKNOWN);
    }

    function test_CurrentCardUnknownWalletReturnsZeros() public view {
        (bytes32 h, uint64 v, uint64 at, bytes32 sid, bool revoked) = reg.currentCard(alice);
        assertEq(h, bytes32(0));
        assertEq(v, 0);
        assertEq(at, 0);
        assertEq(sid, bytes32(0));
        assertFalse(revoked);
    }

    function test_StatusCurrentThenSuperseded() public {
        _publish(alice, H1, 1);
        assertTrue(reg.statusOf(alice, H1) == CURRENT);
        _publish(alice, H2, 2);
        assertTrue(reg.statusOf(alice, H1) == SUPERSEDED);
        assertTrue(reg.statusOf(alice, H2) == CURRENT);
    }

    function test_StatusRevokedExplicitTakesPrecedenceOverSuperseded() public {
        _publish(alice, H1, 1);
        _publish(alice, H2, 2);
        vm.prank(alice);
        reg.revokeCard(H1);
        assertTrue(reg.statusOf(alice, H1) == REVOKED);
        assertTrue(reg.statusOf(alice, H2) == CURRENT);
    }

    function test_RevokedCurrentStaysLatestAndFlagsRevoked() public {
        _publish(alice, H1, 1);
        vm.prank(alice);
        reg.revokeCard(H1);
        (bytes32 h, uint64 v,,, bool revoked) = reg.currentCard(alice);
        assertEq(h, H1);
        assertEq(v, 1);
        assertTrue(revoked);
        assertTrue(reg.statusOf(alice, H1) == REVOKED);
    }

    // ───── revokeCard ─────

    function test_RevokeCardEmitsAndMarks() public {
        _publish(alice, H1, 1);
        vm.expectEmit(true, true, false, false, address(reg));
        emit PulseCardRegistry.CardRevoked(alice, H1);
        vm.prank(alice);
        reg.revokeCard(H1);
        assertTrue(reg.cardRecord(alice, H1).revoked);
    }

    function test_RevertRevokeUnknown() public {
        vm.expectRevert(PulseCardRegistry.UnknownCard.selector);
        vm.prank(alice);
        reg.revokeCard(H1);
    }

    function test_RevertRevokeByNonPublisher() public {
        _publish(alice, H1, 1);
        vm.expectRevert(PulseCardRegistry.UnknownCard.selector);
        vm.prank(bob);
        reg.revokeCard(H1);
        assertTrue(reg.statusOf(alice, H1) == CURRENT);
    }

    function test_RevertRevokeByRegistryOwnerOfAnothersCard() public {
        _publish(alice, H1, 1);
        vm.expectRevert(PulseCardRegistry.UnknownCard.selector);
        vm.prank(owner);
        reg.revokeCard(H1);
        assertTrue(reg.statusOf(alice, H1) == CURRENT);
    }

    function test_RevertDoubleRevoke() public {
        _publish(alice, H1, 1);
        vm.prank(alice);
        reg.revokeCard(H1);
        vm.expectRevert(PulseCardRegistry.CardAlreadyRevoked.selector);
        vm.prank(alice);
        reg.revokeCard(H1);
    }

    function test_RevokeSupersededCard() public {
        _publish(alice, H1, 1);
        _publish(alice, H2, 2);
        vm.prank(alice);
        reg.revokeCard(H1);
        assertTrue(reg.statusOf(alice, H1) == REVOKED);
    }

    // ───── revokeAllBefore ─────

    function test_RevokeAllBeforeFloorIsStrict() public {
        _publish(alice, H1, 1);
        _publish(alice, H2, 2);
        _publish(alice, H3, 3);
        vm.expectEmit(true, false, false, true, address(reg));
        emit PulseCardRegistry.CardsRevokedBefore(alice, 3);
        vm.prank(alice);
        reg.revokeAllBefore(3);
        assertEq(reg.minValidVersion(alice), 3);
        assertTrue(reg.statusOf(alice, H1) == REVOKED);
        assertTrue(reg.statusOf(alice, H2) == REVOKED);
        assertTrue(reg.statusOf(alice, H3) == CURRENT); // at the floor stays valid
    }

    function test_RevokeAllBeforeAboveCurrentRevokesCurrent() public {
        _publish(alice, H1, 1);
        vm.prank(alice);
        reg.revokeAllBefore(2);
        assertTrue(reg.statusOf(alice, H1) == REVOKED);
        (,,,, bool revoked) = reg.currentCard(alice);
        assertTrue(revoked);
        // the explicit bit is NOT set by the floor
        assertFalse(reg.cardRecord(alice, H1).revoked);
    }

    function test_RevertRevokeAllBeforeZero() public {
        vm.expectRevert(PulseCardRegistry.InvalidVersion.selector);
        vm.prank(alice);
        reg.revokeAllBefore(0);
    }

    function test_FloorOnlyIncreases() public {
        vm.startPrank(alice);
        reg.revokeAllBefore(5);
        vm.expectRevert(PulseCardRegistry.InvalidVersion.selector);
        reg.revokeAllBefore(5);
        vm.expectRevert(PulseCardRegistry.InvalidVersion.selector);
        reg.revokeAllBefore(4);
        reg.revokeAllBefore(6);
        vm.stopPrank();
        assertEq(reg.minValidVersion(alice), 6);
    }

    function test_FloorBlocksLowVersionPublish() public {
        vm.prank(alice);
        reg.revokeAllBefore(5);
        vm.expectRevert(PulseCardRegistry.InvalidVersion.selector);
        vm.prank(alice);
        reg.publishCard(H1, 4, SCHEMA, "");
        _publish(alice, H1, 5);
        assertTrue(reg.statusOf(alice, H1) == CURRENT);
    }

    function test_FloorDoesNotRevokeFutureCardsAtOrAboveIt() public {
        vm.prank(alice);
        reg.revokeAllBefore(5);
        _publish(alice, H1, 7);
        assertTrue(reg.statusOf(alice, H1) == CURRENT);
    }

    // ───── many owners isolated ─────

    function test_OwnersAreIsolated() public {
        // same hash, different versions per wallet
        _publish(alice, H1, 1);
        _publish(bob, H1, 9);
        _publish(carol, H2, 1);
        (, uint64 va,,,) = reg.currentCard(alice);
        (, uint64 vb,,,) = reg.currentCard(bob);
        assertEq(va, 1);
        assertEq(vb, 9);

        vm.prank(bob);
        reg.revokeCard(H1);
        assertTrue(reg.statusOf(alice, H1) == CURRENT);
        assertTrue(reg.statusOf(bob, H1) == REVOKED);
        assertTrue(reg.statusOf(carol, H1) == UNKNOWN);

        vm.prank(alice);
        reg.revokeAllBefore(50);
        assertEq(reg.minValidVersion(bob), 0);
        assertEq(reg.minValidVersion(carol), 0);
        assertTrue(reg.statusOf(carol, H2) == CURRENT);

        // carol (version 1) unaffected by alice's/bob's version history
        _publish(carol, H3, 2);
        assertTrue(reg.statusOf(carol, H2) == SUPERSEDED);
        assertTrue(reg.statusOf(alice, H1) == REVOKED);
    }

    function test_RegistryOwnerCannotEditOthersCards() public {
        _publish(alice, H1, 1);
        vm.startPrank(owner);
        vm.expectRevert(PulseCardRegistry.UnknownCard.selector);
        reg.revokeCard(H1);
        reg.revokeAllBefore(10); // only affects owner's own namespace
        vm.stopPrank();
        assertEq(reg.minValidVersion(alice), 0);
        assertTrue(reg.statusOf(alice, H1) == CURRENT);
    }

    function test_SchemaDeactivationIsNotRetroactive() public {
        _publish(alice, H1, 1);
        vm.prank(owner);
        reg.setSchema(SCHEMA, false, "ipfs://schema-1");
        assertTrue(reg.statusOf(alice, H1) == CURRENT);
        (,,, bytes32 sid,) = reg.currentCard(alice);
        assertEq(sid, SCHEMA);
        vm.expectRevert(PulseCardRegistry.SchemaInactive.selector);
        vm.prank(alice);
        reg.publishCard(H2, 2, SCHEMA, "");
        // reactivate -> publishing works again
        vm.prank(owner);
        reg.setSchema(SCHEMA, true, "ipfs://schema-1b");
        _publish(alice, H2, 2);
        assertTrue(reg.statusOf(alice, H2) == CURRENT);
    }

    function test_VersionGetters() public view {
        assertEq(reg.schemaVersion(), 1);
        assertEq(reg.contractVersion(), 1);
    }
}
