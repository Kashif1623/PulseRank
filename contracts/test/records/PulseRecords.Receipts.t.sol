// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {ReceiptTestBase} from "./PulseRecords.Base.t.sol";
import {PulseReceiptRegistry} from "../../records/PulseReceiptRegistry.sol";
import {OwnableUpgradeable} from "@openzeppelin/contracts-upgradeable/access/OwnableUpgradeable.sol";
import {
    Mock1271Wallet,
    Mock1271WrongMagic,
    Mock1271Reverting,
    Mock1271StateWriter,
    CodeOnly
} from "./PulseRecords.Mocks.sol";

contract PulseReceiptsTest is ReceiptTestBase {
    bytes32 internal constant RH = keccak256("receipt-hash-1");
    bytes32 internal constant N1 = bytes32(uint256(1));
    bytes32 internal constant N2 = bytes32(uint256(2));

    // ───────── happy paths ─────────

    function test_SubmitEOARecordsEntryWithSignerAsIssuer() public {
        PulseReceiptRegistry.Receipt memory r = _receipt(RH, N1);
        bytes memory sig = _sign(issuerKey, r);

        vm.expectEmit(true, true, true, true, address(reg));
        emit PulseReceiptRegistry.ReceiptRecorded(agent, issuer, RH, SCHEMA, 1, URI);
        _submitAs(relayer, r, sig);

        assertEq(reg.entryCount(agent), 1);
        PulseReceiptRegistry.Entry memory e = reg.entryAt(agent, 0);
        assertEq(e.issuer, issuer);
        assertEq(e.submitter, relayer);
        assertEq(e.receiptHash, RH);
        assertEq(e.schemaId, SCHEMA);
        assertEq(e.outcome, 1);
        assertEq(e.issuedAt, r.issuedAt);
        assertEq(e.submittedAt, uint64(block.timestamp));
        assertEq(e.version, 1);
        assertEq(e.metadata.length, 0);
        assertTrue(reg.hasReceipt(agent, issuer, RH));
        assertTrue(reg.usedNonce(issuer, N1));
        assertFalse(reg.usedNonce(relayer, N1));
    }

    function test_AnyoneCanSubmitButIssuerIsSigner() public {
        address[3] memory submitters = [issuer, bob, address(this)];
        for (uint256 i; i < 3; ++i) {
            PulseReceiptRegistry.Receipt memory r = _receipt(bytes32(i + 100), bytes32(i + 100));
            _submitAs(submitters[i], r, _sign(issuerKey, r));
            PulseReceiptRegistry.Entry memory e = reg.entryAt(agent, i);
            assertEq(e.issuer, issuer);
            assertEq(e.submitter, submitters[i]);
        }
    }

    function test_SubmitWithLaterTimestamps() public {
        PulseReceiptRegistry.Receipt memory r = _receipt(RH, N1);
        r.issuedAt = uint64(block.timestamp - 500);
        vm.warp(T0 + 3 hours);
        r.expiry = uint64(block.timestamp);
        _submitAs(relayer, r, _sign(issuerKey, r)); // expiry == now accepted
        assertEq(reg.entryAt(agent, 0).submittedAt, uint64(T0 + 3 hours));
        assertEq(reg.entryAt(agent, 0).issuedAt, uint64(T0 - 500));
    }

    function test_ZeroExpiryMeansNoExpiry() public {
        PulseReceiptRegistry.Receipt memory r = _receipt(RH, N1);
        r.expiry = 0;
        bytes memory sig = _sign(issuerKey, r);
        vm.warp(T0 + 3650 days);
        _submitAs(relayer, r, sig);
        assertEq(reg.entryCount(agent), 1);
    }

    function test_AllValidOutcomesAccepted() public {
        for (uint8 o; o <= 3; ++o) {
            PulseReceiptRegistry.Receipt memory r = _receipt(bytes32(uint256(o) + 10), bytes32(uint256(o) + 10));
            r.outcome = o;
            _submitAs(relayer, r, _sign(issuerKey, r));
            assertEq(reg.entryAt(agent, o).outcome, o);
        }
    }

    function test_IssuedAtEqualNowAccepted() public {
        PulseReceiptRegistry.Receipt memory r = _receipt(RH, N1);
        r.issuedAt = uint64(block.timestamp);
        _submitAs(relayer, r, _sign(issuerKey, r));
        assertEq(reg.entryCount(agent), 1);
    }

    function test_UriAtMaxLengthAccepted() public {
        bytes memory u = new bytes(512);
        for (uint256 i; i < 512; ++i) u[i] = "u";
        PulseReceiptRegistry.Receipt memory r = _receipt(RH, N1);
        r.uriHash = keccak256(u);
        bytes memory sig = _sign(issuerKey, r);
        vm.prank(relayer);
        reg.submitReceipt(r, string(u), issuer, sig);
        assertEq(reg.entryCount(agent), 1);
    }

    // ───────── ERC-1271 ─────────

    function test_Erc1271ContractSignerAccepted() public {
        Mock1271Wallet w = new Mock1271Wallet(issuer);
        PulseReceiptRegistry.Receipt memory r = _receipt(RH, N1);
        bytes memory sig = _sign(issuerKey, r);
        vm.expectEmit(true, true, true, true, address(reg));
        emit PulseReceiptRegistry.ReceiptRecorded(agent, address(w), RH, SCHEMA, 1, URI);
        vm.prank(relayer);
        reg.submitReceipt(r, URI, address(w), sig);
        PulseReceiptRegistry.Entry memory e = reg.entryAt(agent, 0);
        assertEq(e.issuer, address(w));
        assertEq(e.submitter, relayer);
        assertTrue(reg.hasReceipt(agent, address(w), RH));
        assertTrue(reg.usedNonce(address(w), N1));
    }

    function test_RevertErc1271WrongKey() public {
        Mock1271Wallet w = new Mock1271Wallet(issuer);
        PulseReceiptRegistry.Receipt memory r = _receipt(RH, N1);
        (, uint256 otherKey) = makeAddrAndKey("other");
        bytes memory sig = _sign(otherKey, r);
        vm.expectRevert(PulseReceiptRegistry.InvalidSignature.selector);
        vm.prank(relayer);
        reg.submitReceipt(r, URI, address(w), sig);
    }

    function test_RevertErc1271ContractVariants() public {
        PulseReceiptRegistry.Receipt memory r = _receipt(RH, N1);
        bytes memory sig = _sign(issuerKey, r);
        address[4] memory bad = [
            address(new Mock1271WrongMagic()),
            address(new Mock1271Reverting()),
            address(new Mock1271StateWriter()),
            address(new CodeOnly())
        ];
        for (uint256 i; i < bad.length; ++i) {
            vm.expectRevert(PulseReceiptRegistry.InvalidSignature.selector);
            vm.prank(relayer);
            reg.submitReceipt(r, URI, bad[i], sig);
        }
        // state-mutating validator cannot write (STATICCALL)
        assertEq(Mock1271StateWriter(bad[2]).counter(), 0);
    }

    function test_Erc1271WalletCannotUseEoaSignatureOfAnotherDigest() public {
        Mock1271Wallet w = new Mock1271Wallet(issuer);
        PulseReceiptRegistry.Receipt memory r = _receipt(RH, N1);
        PulseReceiptRegistry.Receipt memory other = _receipt(keccak256("other"), N1);
        bytes memory sigOther = _sign(issuerKey, other);
        vm.expectRevert(PulseReceiptRegistry.InvalidSignature.selector);
        vm.prank(relayer);
        reg.submitReceipt(r, URI, address(w), sigOther);
    }

    // ───────── signature failures ─────────

    function test_RevertWrongSigner() public {
        PulseReceiptRegistry.Receipt memory r = _receipt(RH, N1);
        (, uint256 otherKey) = makeAddrAndKey("other");
        bytes memory sig = _sign(otherKey, r);
        vm.expectRevert(PulseReceiptRegistry.InvalidSignature.selector);
        _submitAs(relayer, r, sig);
        assertEq(reg.entryCount(agent), 0);
    }

    function test_RevertIssuerParamDiffersFromSigner() public {
        PulseReceiptRegistry.Receipt memory r = _receipt(RH, N1);
        bytes memory sig = _sign(issuerKey, r);
        vm.expectRevert(PulseReceiptRegistry.InvalidSignature.selector);
        vm.prank(relayer);
        reg.submitReceipt(r, URI, bob, sig); // claiming bob issued it
    }

    function test_RevertGarbageAndEmptySignatures() public {
        PulseReceiptRegistry.Receipt memory r = _receipt(RH, N1);
        vm.expectRevert(PulseReceiptRegistry.InvalidSignature.selector);
        _submitAs(relayer, r, "");
        vm.expectRevert(PulseReceiptRegistry.InvalidSignature.selector);
        _submitAs(relayer, r, new bytes(65));
        vm.expectRevert(PulseReceiptRegistry.InvalidSignature.selector);
        _submitAs(relayer, r, hex"1234");
    }

    function test_FailedSignatureDoesNotBurnNonceOrHash() public {
        PulseReceiptRegistry.Receipt memory r = _receipt(RH, N1);
        vm.expectRevert(PulseReceiptRegistry.InvalidSignature.selector);
        _submitAs(relayer, r, new bytes(65));
        assertFalse(reg.usedNonce(issuer, N1));
        assertFalse(reg.hasReceipt(agent, issuer, RH));
        _submitAs(relayer, r, _sign(issuerKey, r));
        assertEq(reg.entryCount(agent), 1);
    }

    // ───────── tampering with every field of the struct ─────────

    function _expectTamperReverts(PulseReceiptRegistry.Receipt memory tampered, PulseReceiptRegistry.Receipt memory orig)
        internal
    {
        bytes memory sig = _sign(issuerKey, orig);
        vm.expectRevert(PulseReceiptRegistry.InvalidSignature.selector);
        _submitAs(relayer, tampered, sig);
        assertEq(reg.entryCount(agent), 0);
        assertEq(reg.entryCount(tampered.agent), 0);
    }

    function _setSchema2() internal {
        vm.prank(owner);
        reg.setSchema(SCHEMA2, true, "ipfs://schema-2");
    }

    function test_TamperedAgent() public {
        PulseReceiptRegistry.Receipt memory r = _receipt(RH, N1);
        PulseReceiptRegistry.Receipt memory t = _receipt(RH, N1);
        t.agent = bob;
        _expectTamperReverts(t, r);
    }

    function test_TamperedReceiptHash() public {
        PulseReceiptRegistry.Receipt memory r = _receipt(RH, N1);
        PulseReceiptRegistry.Receipt memory t = _receipt(RH, N1);
        t.receiptHash = bytes32(uint256(RH) ^ 1);
        _expectTamperReverts(t, r);
    }

    function test_TamperedSchemaId() public {
        _setSchema2();
        PulseReceiptRegistry.Receipt memory r = _receipt(RH, N1);
        PulseReceiptRegistry.Receipt memory t = _receipt(RH, N1);
        t.schemaId = SCHEMA2;
        _expectTamperReverts(t, r);
    }

    function test_TamperedOutcome() public {
        PulseReceiptRegistry.Receipt memory r = _receipt(RH, N1);
        PulseReceiptRegistry.Receipt memory t = _receipt(RH, N1);
        t.outcome = 2;
        _expectTamperReverts(t, r);
    }

    function test_TamperedUriHashWithMatchingUri() public {
        PulseReceiptRegistry.Receipt memory r = _receipt(RH, N1);
        bytes memory sig = _sign(issuerKey, r);
        PulseReceiptRegistry.Receipt memory t = _receipt(RH, N1);
        string memory u2 = "ipfs://evil";
        t.uriHash = keccak256(bytes(u2));
        vm.expectRevert(PulseReceiptRegistry.InvalidSignature.selector);
        vm.prank(relayer);
        reg.submitReceipt(t, u2, issuer, sig);
    }

    function test_TamperedIssuedAt() public {
        PulseReceiptRegistry.Receipt memory r = _receipt(RH, N1);
        PulseReceiptRegistry.Receipt memory t = _receipt(RH, N1);
        t.issuedAt = r.issuedAt - 1;
        _expectTamperReverts(t, r);
    }

    function test_TamperedExpiry() public {
        PulseReceiptRegistry.Receipt memory r = _receipt(RH, N1);
        PulseReceiptRegistry.Receipt memory t = _receipt(RH, N1);
        t.expiry = r.expiry + 1;
        _expectTamperReverts(t, r);
        t.expiry = 0; // stripping expiry must not be possible either
        _expectTamperReverts(t, r);
    }

    function test_TamperedNonce() public {
        PulseReceiptRegistry.Receipt memory r = _receipt(RH, N1);
        PulseReceiptRegistry.Receipt memory t = _receipt(RH, N2);
        _expectTamperReverts(t, r);
    }

    // ───────── validation reverts ─────────

    function test_RevertExpired() public {
        PulseReceiptRegistry.Receipt memory r = _receipt(RH, N1);
        bytes memory sig = _sign(issuerKey, r);
        vm.warp(uint256(r.expiry) + 1);
        vm.expectRevert(PulseReceiptRegistry.SignatureExpired.selector);
        _submitAs(relayer, r, sig);
    }

    function test_RevertFutureIssuedAt() public {
        PulseReceiptRegistry.Receipt memory r = _receipt(RH, N1);
        r.issuedAt = uint64(block.timestamp + 1);
        bytes memory sig = _sign(issuerKey, r);
        vm.expectRevert(PulseReceiptRegistry.FutureReceipt.selector);
        _submitAs(relayer, r, sig);
        vm.warp(block.timestamp + 1);
        _submitAs(relayer, r, sig); // becomes valid once its time arrives
        assertEq(reg.entryCount(agent), 1);
    }

    function test_RevertBadOutcome() public {
        PulseReceiptRegistry.Receipt memory r = _receipt(RH, N1);
        r.outcome = 4;
        bytes memory sig = _sign(issuerKey, r);
        vm.expectRevert(PulseReceiptRegistry.InvalidOutcome.selector);
        _submitAs(relayer, r, sig);
        r.outcome = 255;
        sig = _sign(issuerKey, r);
        vm.expectRevert(PulseReceiptRegistry.InvalidOutcome.selector);
        _submitAs(relayer, r, sig);
    }

    function test_RevertUnknownAndInactiveSchema() public {
        PulseReceiptRegistry.Receipt memory r = _receipt(RH, N1);
        r.schemaId = SCHEMA2; // never registered
        bytes memory sig = _sign(issuerKey, r);
        vm.expectRevert(PulseReceiptRegistry.SchemaInactive.selector);
        _submitAs(relayer, r, sig);

        vm.prank(owner);
        reg.setSchema(SCHEMA, false, "ipfs://schema-1");
        PulseReceiptRegistry.Receipt memory r2 = _receipt(RH, N1);
        sig = _sign(issuerKey, r2);
        vm.expectRevert(PulseReceiptRegistry.SchemaInactive.selector);
        _submitAs(relayer, r2, sig);
    }

    function test_RevertWrongUriHash() public {
        PulseReceiptRegistry.Receipt memory r = _receipt(RH, N1);
        bytes memory sig = _sign(issuerKey, r);
        vm.expectRevert(PulseReceiptRegistry.InvalidURIHash.selector);
        vm.prank(relayer);
        reg.submitReceipt(r, "ipfs://different", issuer, sig);
    }

    function test_RevertUriTooLong() public {
        bytes memory u = new bytes(513);
        for (uint256 i; i < 513; ++i) u[i] = "u";
        PulseReceiptRegistry.Receipt memory r = _receipt(RH, N1);
        r.uriHash = keccak256(u);
        bytes memory sig = _sign(issuerKey, r);
        vm.expectRevert(PulseReceiptRegistry.DataTooLong.selector);
        vm.prank(relayer);
        reg.submitReceipt(r, string(u), issuer, sig);
    }

    function test_RevertZeroIssuerOrAgent() public {
        PulseReceiptRegistry.Receipt memory r = _receipt(RH, N1);
        bytes memory sig = _sign(issuerKey, r);
        vm.expectRevert(PulseReceiptRegistry.ZeroAddress.selector);
        vm.prank(relayer);
        reg.submitReceipt(r, URI, address(0), sig);
        r.agent = address(0);
        sig = _sign(issuerKey, r);
        vm.expectRevert(PulseReceiptRegistry.ZeroAddress.selector);
        _submitAs(relayer, r, sig);
    }

    // ───────── nonce + duplicates ─────────

    function test_RevertNonceReplay() public {
        PulseReceiptRegistry.Receipt memory r = _receipt(RH, N1);
        _submitAs(relayer, r, _sign(issuerKey, r));
        // identical replay
        vm.expectRevert(PulseReceiptRegistry.NonceUsed.selector);
        _submitAs(relayer, r, _sign(issuerKey, r));
        // same nonce, different content
        PulseReceiptRegistry.Receipt memory r2 = _receipt(keccak256("other"), N1);
        vm.expectRevert(PulseReceiptRegistry.NonceUsed.selector);
        _submitAs(relayer, r2, _sign(issuerKey, r2));
        // same nonce, different agent
        PulseReceiptRegistry.Receipt memory r3 = _receipt(RH, N1);
        r3.agent = bob;
        vm.expectRevert(PulseReceiptRegistry.NonceUsed.selector);
        _submitAs(relayer, r3, _sign(issuerKey, r3));
        assertEq(reg.entryCount(agent), 1);
    }

    function test_NoncesAreScopedPerIssuer() public {
        (address issuer2, uint256 key2) = makeAddrAndKey("issuer2");
        PulseReceiptRegistry.Receipt memory r = _receipt(RH, N1);
        _submitAs(relayer, r, _sign(issuerKey, r));
        vm.prank(relayer);
        reg.submitReceipt(r, URI, issuer2, _sign(key2, r)); // same nonce, other issuer
        assertEq(reg.entryCount(agent), 2);
        assertEq(reg.entryAt(agent, 1).issuer, issuer2);
    }

    function test_RevertDuplicateAgentIssuerHash() public {
        PulseReceiptRegistry.Receipt memory r = _receipt(RH, N1);
        _submitAs(relayer, r, _sign(issuerKey, r));
        PulseReceiptRegistry.Receipt memory dup = _receipt(RH, N2); // fresh nonce
        bytes memory sig = _sign(issuerKey, dup);
        vm.expectRevert(PulseReceiptRegistry.DuplicateReceipt.selector);
        _submitAs(relayer, dup, sig);
        assertFalse(reg.usedNonce(issuer, N2)); // revert rolled back
        // a different outcome/schema does not make it new
        dup.outcome = 2;
        sig = _sign(issuerKey, dup);
        vm.expectRevert(PulseReceiptRegistry.DuplicateReceipt.selector);
        _submitAs(relayer, dup, sig);
    }

    function test_SameHashAllowedForOtherIssuerOrAgent() public {
        PulseReceiptRegistry.Receipt memory r = _receipt(RH, N1);
        _submitAs(relayer, r, _sign(issuerKey, r));
        // other issuer, same agent+hash
        (address issuer2, uint256 key2) = makeAddrAndKey("issuer2");
        PulseReceiptRegistry.Receipt memory r2 = _receipt(RH, N2);
        vm.prank(relayer);
        reg.submitReceipt(r2, URI, issuer2, _sign(key2, r2));
        // other agent, same issuer+hash
        PulseReceiptRegistry.Receipt memory r3 = _receipt(RH, bytes32(uint256(3)));
        r3.agent = bob;
        _submitAs(relayer, r3, _sign(issuerKey, r3));
        assertEq(reg.entryCount(agent), 2);
        assertEq(reg.entryCount(bob), 1);
        assertTrue(reg.hasReceipt(agent, issuer2, RH));
        assertTrue(reg.hasReceipt(bob, issuer, RH));
        assertFalse(reg.hasReceipt(bob, issuer2, RH));
    }

    function test_SchemaDeactivationKeepsHistory() public {
        PulseReceiptRegistry.Receipt memory r = _receipt(RH, N1);
        _submitAs(relayer, r, _sign(issuerKey, r));
        vm.prank(owner);
        reg.setSchema(SCHEMA, false, "ipfs://schema-1");
        assertEq(reg.entryCount(agent), 1);
        assertEq(reg.entryAt(agent, 0).schemaId, SCHEMA);
        assertTrue(reg.hasReceipt(agent, issuer, RH));
        PulseReceiptRegistry.Receipt memory r2 = _receipt(keccak256("n"), N2);
        bytes memory sig = _sign(issuerKey, r2);
        vm.expectRevert(PulseReceiptRegistry.SchemaInactive.selector);
        _submitAs(relayer, r2, sig);
        vm.prank(owner);
        reg.setSchema(SCHEMA, true, "ipfs://schema-1");
        _submitAs(relayer, r2, sig);
        assertEq(reg.entryCount(agent), 2);
    }

    // ───────── digest / domain ─────────

    function test_ReceiptDigestMatchesIndependentEip712() public {
        PulseReceiptRegistry.Receipt memory r = _receipt(RH, N1);
        assertEq(reg.receiptDigest(r), _digestFor(address(reg), r));
        r.outcome = 3;
        r.expiry = 0;
        r.nonce = keccak256("zzz");
        assertEq(reg.receiptDigest(r), _digestFor(address(reg), r));
        // chain id is part of the domain
        vm.chainId(777);
        assertEq(reg.receiptDigest(r), _digestFor(address(reg), r));
    }

    function test_TypehashAndDomain() public view {
        assertEq(
            reg.RECEIPT_TYPEHASH(),
            keccak256(
                "Receipt(address agent,bytes32 receiptHash,bytes32 schemaId,uint8 outcome,bytes32 uriHash,uint64 issuedAt,uint64 expiry,bytes32 nonce)"
            )
        );
        (, string memory name, string memory ver, uint256 cid, address vc,,) = reg.eip712Domain();
        assertEq(name, "PulseRank Receipts");
        assertEq(ver, "1");
        assertEq(cid, block.chainid);
        assertEq(vc, address(reg));
    }

    function test_SignatureForOtherChainOrContractIsRejected() public {
        PulseReceiptRegistry.Receipt memory r = _receipt(RH, N1);
        (uint8 v, bytes32 rr, bytes32 s) = vm.sign(issuerKey, _digestFor(address(impl), r)); // wrong verifying contract
        vm.expectRevert(PulseReceiptRegistry.InvalidSignature.selector);
        _submitAs(relayer, r, abi.encodePacked(rr, s, v));
        bytes memory good = _sign(issuerKey, r);
        vm.chainId(block.chainid + 1);
        vm.expectRevert(PulseReceiptRegistry.InvalidSignature.selector);
        _submitAs(relayer, r, good);
    }

    // ───────── entryAt ─────────

    function test_RevertEntryAtOutOfRange() public {
        vm.expectRevert(PulseReceiptRegistry.EntryOutOfBounds.selector);
        reg.entryAt(agent, 0);
        _submitOk(RH, N1);
        reg.entryAt(agent, 0);
        vm.expectRevert(PulseReceiptRegistry.EntryOutOfBounds.selector);
        reg.entryAt(agent, 1);
        vm.expectRevert(PulseReceiptRegistry.EntryOutOfBounds.selector);
        reg.entryAt(agent, type(uint256).max);
    }

    // ───────── issuer labels ─────────

    function test_IssuerLabelOwnerSetsAndClears() public {
        vm.expectEmit(true, false, false, true, address(reg));
        emit PulseReceiptRegistry.IssuerLabelSet(issuer, "Acme Audits");
        vm.prank(owner);
        reg.setIssuerLabel(issuer, "Acme Audits");
        assertEq(reg.issuerLabel(issuer), "Acme Audits");
        vm.prank(owner);
        reg.setIssuerLabel(issuer, "");
        assertEq(reg.issuerLabel(issuer), "");
    }

    function test_RevertIssuerLabelNonOwner() public {
        vm.expectRevert(abi.encodeWithSelector(OwnableUpgradeable.OwnableUnauthorizedAccount.selector, issuer));
        vm.prank(issuer); // an issuer cannot label itself
        reg.setIssuerLabel(issuer, "I am trusted");
    }

    function test_IssuerLabelLengthCapInBytes() public {
        bytes memory ok = new bytes(128);
        for (uint256 i; i < 128; ++i) ok[i] = "x";
        vm.prank(owner);
        reg.setIssuerLabel(issuer, string(ok));
        assertEq(bytes(reg.issuerLabel(issuer)).length, 128);

        bytes memory bad = new bytes(129);
        for (uint256 i; i < 129; ++i) bad[i] = "x";
        vm.expectRevert(PulseReceiptRegistry.DataTooLong.selector);
        vm.prank(owner);
        reg.setIssuerLabel(issuer, string(bad));

        // 65 two-byte characters = 130 bytes
        string memory multi = "";
        for (uint256 i; i < 65; ++i) multi = string.concat(multi, unicode"é");
        assertEq(bytes(multi).length, 130);
        vm.expectRevert(PulseReceiptRegistry.DataTooLong.selector);
        vm.prank(owner);
        reg.setIssuerLabel(issuer, multi);
    }

    function test_RevertIssuerLabelZeroAddress() public {
        vm.expectRevert(PulseReceiptRegistry.ZeroAddress.selector);
        vm.prank(owner);
        reg.setIssuerLabel(address(0), "x");
    }

    function test_LabelDoesNotAffectSubmission() public {
        vm.prank(owner);
        reg.setIssuerLabel(issuer, "Trusted?");
        _submitOk(RH, N1);
        // unlabeled issuer is equally accepted
        (address issuer2, uint256 key2) = makeAddrAndKey("issuer2");
        PulseReceiptRegistry.Receipt memory r = _receipt(RH, N2);
        vm.prank(relayer);
        reg.submitReceipt(r, URI, issuer2, _sign(key2, r));
        assertEq(reg.entryCount(agent), 2);
    }

    function test_VersionGetters() public view {
        assertEq(reg.schemaVersion(), 1);
        assertEq(reg.contractVersion(), 1);
    }
}
