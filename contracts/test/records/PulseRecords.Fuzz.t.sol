// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {ReceiptTestBase, CardTestBase} from "./PulseRecords.Base.t.sol";
import {PulseReceiptRegistry} from "../../records/PulseReceiptRegistry.sol";
import {PulseCardRegistry} from "../../records/PulseCardRegistry.sol";

uint256 constant SECP_N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;

contract PulseReceiptFuzzTest is ReceiptTestBase {
    function testFuzz_ValidSignatureAlwaysRecordsSignerAsIssuer(
        uint256 pk,
        address submitter,
        address agent_,
        bytes32 h,
        bytes32 nonce,
        uint8 outcome,
        uint64 issuedBack,
        uint64 expiryFwd,
        bytes memory uri
    ) public {
        pk = bound(pk, 1, SECP_N - 1);
        vm.assume(agent_ != address(0) && uri.length <= 512);
        PulseReceiptRegistry.Receipt memory r = PulseReceiptRegistry.Receipt({
            agent: agent_,
            receiptHash: h,
            schemaId: SCHEMA,
            outcome: uint8(bound(outcome, 0, 3)),
            uriHash: keccak256(uri),
            issuedAt: uint64(T0 - bound(issuedBack, 0, T0)),
            expiry: expiryFwd == 0 ? 0 : uint64(T0 + bound(expiryFwd, 0, 365 days)),
            nonce: nonce
        });
        address signer = vm.addr(pk);
        (uint8 v, bytes32 rr, bytes32 s) = vm.sign(pk, _digestFor(address(reg), r));
        vm.prank(submitter);
        reg.submitReceipt(r, string(uri), signer, abi.encodePacked(rr, s, v));

        PulseReceiptRegistry.Entry memory e = reg.entryAt(agent_, 0);
        assertEq(e.issuer, signer);
        assertEq(e.submitter, submitter);
        assertEq(e.receiptHash, h);
        assertEq(e.outcome, r.outcome);
        assertTrue(reg.hasReceipt(agent_, signer, h));
        assertTrue(reg.usedNonce(signer, nonce));
        assertEq(reg.receiptDigest(r), _digestFor(address(reg), r));
    }

    function testFuzz_WrongSignerAlwaysRejected(uint256 pk1, uint256 pk2, bytes32 h, bytes32 nonce) public {
        pk1 = bound(pk1, 1, SECP_N - 1);
        pk2 = bound(pk2, 1, SECP_N - 1);
        vm.assume(pk1 != pk2);
        PulseReceiptRegistry.Receipt memory r = _receipt(h, nonce);
        bytes memory sig = _sign(pk1, r);
        vm.expectRevert(PulseReceiptRegistry.InvalidSignature.selector);
        vm.prank(relayer);
        reg.submitReceipt(r, URI, vm.addr(pk2), sig);
        assertEq(reg.entryCount(agent), 0);
        assertFalse(reg.usedNonce(vm.addr(pk2), nonce));
    }

    function testFuzz_RandomSignatureBytesRejected(bytes memory sig) public {
        PulseReceiptRegistry.Receipt memory r = _receipt(keccak256("h"), N);
        vm.expectRevert(PulseReceiptRegistry.InvalidSignature.selector);
        vm.prank(relayer);
        reg.submitReceipt(r, URI, issuer, sig);
    }

    bytes32 internal constant N = bytes32(uint256(77));

    /// @dev Tamper exactly one field of a signed receipt; the submission must never verify.
    function testFuzz_AnyTamperedFieldRejected(uint8 which, bytes32 delta) public {
        vm.assume(delta != bytes32(0));
        vm.prank(owner);
        reg.setSchema(SCHEMA2, true, "ipfs://schema-2");
        PulseReceiptRegistry.Receipt memory r = _receipt(keccak256("h"), N);
        bytes memory sig = _sign(issuerKey, r);
        PulseReceiptRegistry.Receipt memory t = _receipt(keccak256("h"), N);
        string memory uri = URI;
        which = uint8(bound(which, 0, 7));
        if (which == 0) {
            t.agent = address(uint160(uint256(delta)));
            vm.assume(t.agent != address(0) && t.agent != agent);
        } else if (which == 1) {
            t.receiptHash = bytes32(uint256(r.receiptHash) ^ uint256(delta));
        } else if (which == 2) {
            t.schemaId = SCHEMA2;
        } else if (which == 3) {
            t.outcome = uint8(bound(uint256(delta), 0, 3));
            vm.assume(t.outcome != r.outcome);
        } else if (which == 4) {
            uri = string(abi.encodePacked(URI, delta));
            vm.assume(bytes(uri).length <= 512);
            t.uriHash = keccak256(bytes(uri));
        } else if (which == 5) {
            t.issuedAt = uint64(bound(uint256(delta), 0, block.timestamp));
            vm.assume(t.issuedAt != r.issuedAt);
        } else if (which == 6) {
            t.expiry = uint64(bound(uint256(delta), block.timestamp, 10 * 365 days + block.timestamp));
            vm.assume(t.expiry != r.expiry);
        } else {
            t.nonce = bytes32(uint256(r.nonce) ^ uint256(delta));
        }
        vm.expectRevert(PulseReceiptRegistry.InvalidSignature.selector);
        vm.prank(relayer);
        reg.submitReceipt(t, uri, issuer, sig);
    }

    function testFuzz_DigestMatchesIndependent(PulseReceiptRegistry.Receipt memory r, uint64 chainId) public {
        vm.chainId(bound(chainId, 1, type(uint64).max));
        assertEq(reg.receiptDigest(r), _digestFor(address(reg), r));
    }
}

contract PulseCardFuzzTest is CardTestBase {
    function testFuzz_VersionMustStrictlyIncrease(uint64 v1, uint64 v2) public {
        v1 = uint64(bound(v1, 1, type(uint64).max));
        _publish(alice, keccak256("a"), v1);
        if (v2 > v1) {
            _publish(alice, keccak256("b"), v2);
            (, uint64 cur,,,) = reg.currentCard(alice);
            assertEq(cur, v2);
        } else {
            vm.expectRevert(PulseCardRegistry.InvalidVersion.selector);
            vm.prank(alice);
            reg.publishCard(keccak256("b"), v2, SCHEMA, "");
        }
    }

    function testFuzz_FloorSemantics(uint64 floor, uint64 v) public {
        floor = uint64(bound(floor, 1, type(uint64).max));
        vm.prank(alice);
        reg.revokeAllBefore(floor);
        if (v == 0 || v < floor) {
            vm.expectRevert(PulseCardRegistry.InvalidVersion.selector);
            vm.prank(alice);
            reg.publishCard(keccak256("a"), v, SCHEMA, "");
        } else {
            _publish(alice, keccak256("a"), v);
            assertTrue(reg.statusOf(alice, keccak256("a")) == PulseCardRegistry.CardStatus.Current);
            // raising the floor above v revokes it; equal floor does not
            if (v < type(uint64).max) {
                vm.prank(alice);
                reg.revokeAllBefore(v + 1);
                assertTrue(reg.statusOf(alice, keccak256("a")) == PulseCardRegistry.CardStatus.Revoked);
            }
        }
    }

    function testFuzz_MetadataCap(uint16 len) public {
        bytes memory m = new bytes(len);
        if (len > 1024) {
            vm.expectRevert(PulseCardRegistry.DataTooLong.selector);
            vm.prank(alice);
            reg.publishCard(keccak256("a"), 1, SCHEMA, m);
        } else {
            vm.prank(alice);
            reg.publishCard(keccak256("a"), 1, SCHEMA, m);
            assertEq(reg.cardRecord(alice, keccak256("a")).metadata.length, len);
        }
    }

    function testFuzz_WalletsNeverAffectEachOther(address a, address b, uint64 va, uint64 vb) public {
        vm.assume(a != b && a != address(0) && b != address(0));
        va = uint64(bound(va, 1, type(uint64).max));
        vb = uint64(bound(vb, 1, type(uint64).max));
        _publish(a, keccak256("x"), va);
        _publish(b, keccak256("x"), vb);
        vm.prank(a);
        reg.revokeCard(keccak256("x"));
        assertTrue(reg.statusOf(a, keccak256("x")) == PulseCardRegistry.CardStatus.Revoked);
        assertTrue(reg.statusOf(b, keccak256("x")) == PulseCardRegistry.CardStatus.Current);
        assertEq(reg.minValidVersion(b), 0);
    }
}
