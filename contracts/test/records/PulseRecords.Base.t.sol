// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {PulseCardRegistry} from "../../records/PulseCardRegistry.sol";
import {PulseReceiptRegistry} from "../../records/PulseReceiptRegistry.sol";

abstract contract RecordsBase is Test {
    address internal owner = makeAddr("owner");
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    address internal carol = makeAddr("carol");
    address internal relayer = makeAddr("relayer");

    uint256 internal constant DELAY = 2 days;
    uint256 internal constant T0 = 1_700_000_000;
    bytes32 internal constant SCHEMA = keccak256("schema.v1");
    bytes32 internal constant SCHEMA2 = keccak256("schema.v2");
    bytes32 internal constant IMPL_SLOT = 0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc;

    function _implOf(address proxy) internal view returns (address) {
        return address(uint160(uint256(vm.load(proxy, IMPL_SLOT))));
    }
}

abstract contract CardTestBase is RecordsBase {
    PulseCardRegistry internal impl;
    PulseCardRegistry internal reg;

    function setUp() public virtual {
        vm.warp(T0);
        impl = new PulseCardRegistry();
        reg = PulseCardRegistry(
            address(new ERC1967Proxy(address(impl), abi.encodeCall(PulseCardRegistry.initialize, (owner, DELAY))))
        );
        vm.prank(owner);
        reg.setSchema(SCHEMA, true, "ipfs://schema-1");
    }

    function _publish(address who, bytes32 h, uint64 v) internal {
        vm.prank(who);
        reg.publishCard(h, v, SCHEMA, "");
    }
}

abstract contract ReceiptTestBase is RecordsBase {
    PulseReceiptRegistry internal impl;
    PulseReceiptRegistry internal reg;

    uint256 internal issuerKey;
    address internal issuer;
    address internal agent = makeAddr("agent");
    string internal constant URI = "ipfs://receipt-1";

    function setUp() public virtual {
        vm.warp(T0);
        impl = new PulseReceiptRegistry();
        reg = PulseReceiptRegistry(
            address(new ERC1967Proxy(address(impl), abi.encodeCall(PulseReceiptRegistry.initialize, (owner, DELAY))))
        );
        (issuer, issuerKey) = makeAddrAndKey("issuer");
        vm.prank(owner);
        reg.setSchema(SCHEMA, true, "ipfs://schema-1");
    }

    function _receipt(bytes32 h, bytes32 nonce) internal view returns (PulseReceiptRegistry.Receipt memory r) {
        r = PulseReceiptRegistry.Receipt({
            agent: agent,
            receiptHash: h,
            schemaId: SCHEMA,
            outcome: 1,
            uriHash: keccak256(bytes(URI)),
            issuedAt: uint64(block.timestamp),
            expiry: uint64(block.timestamp + 1 days),
            nonce: nonce
        });
    }

    /// @dev Independent EIP-712 digest (does not call the registry).
    function _digestFor(address verifying, PulseReceiptRegistry.Receipt memory r) internal view returns (bytes32) {
        bytes32 typeHash = keccak256(
            "Receipt(address agent,bytes32 receiptHash,bytes32 schemaId,uint8 outcome,bytes32 uriHash,uint64 issuedAt,uint64 expiry,bytes32 nonce)"
        );
        bytes32 domainSep = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256(bytes("PulseRank Receipts")),
                keccak256(bytes("1")),
                block.chainid,
                verifying
            )
        );
        bytes32 structHash = keccak256(
            abi.encode(
                typeHash, r.agent, r.receiptHash, r.schemaId, r.outcome, r.uriHash, r.issuedAt, r.expiry, r.nonce
            )
        );
        return keccak256(abi.encodePacked("\x19\x01", domainSep, structHash));
    }

    function _sign(uint256 key, PulseReceiptRegistry.Receipt memory r) internal view returns (bytes memory) {
        (uint8 v, bytes32 rr, bytes32 s) = vm.sign(key, _digestFor(address(reg), r));
        return abi.encodePacked(rr, s, v);
    }

    function _submitAs(address who, PulseReceiptRegistry.Receipt memory r, bytes memory sig) internal {
        vm.prank(who);
        reg.submitReceipt(r, URI, issuer, sig);
    }

    /// @dev Sign with issuerKey and submit via relayer.
    function _submitOk(bytes32 h, bytes32 nonce) internal returns (PulseReceiptRegistry.Receipt memory r) {
        r = _receipt(h, nonce);
        _submitAs(relayer, r, _sign(issuerKey, r));
    }
}
