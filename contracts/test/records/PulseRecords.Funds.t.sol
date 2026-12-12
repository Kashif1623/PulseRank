// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {PulseCardRegistry} from "../../records/PulseCardRegistry.sol";
import {PulseReceiptRegistry} from "../../records/PulseReceiptRegistry.sol";
import {PulseCardRegistryV2, PulseReceiptRegistryV2} from "./PulseRecords.Mocks.sol";

/// @dev Area F — no custody: no payable entry point, no receive/fallback, balances stay zero.
contract PulseNoFundsTest is Test {
    address internal owner = makeAddr("owner");
    address internal alice = makeAddr("alice");
    bytes32 internal constant SCHEMA = keccak256("schema.v1");

    PulseCardRegistry internal cards;
    PulseReceiptRegistry internal receipts;
    address internal cardsImpl;
    address internal receiptsImpl;

    function setUp() public {
        vm.warp(1_700_000_000);
        cardsImpl = address(new PulseCardRegistry());
        receiptsImpl = address(new PulseReceiptRegistry());
        cards = PulseCardRegistry(
            address(new ERC1967Proxy(cardsImpl, abi.encodeCall(PulseCardRegistry.initialize, (owner, 2 days))))
        );
        receipts = PulseReceiptRegistry(
            address(new ERC1967Proxy(receiptsImpl, abi.encodeCall(PulseReceiptRegistry.initialize, (owner, 2 days))))
        );
        vm.deal(owner, 100 ether);
        vm.deal(alice, 100 ether);
        vm.deal(address(this), 100 ether);
    }

    function _assertNoValue(address target, bytes memory data) internal {
        vm.startPrank(owner);
        (bool ok,) = target.call{value: 1}(data);
        vm.stopPrank();
        assertFalse(ok, "call with value must revert");
        assertEq(target.balance, 0);
    }

    function _receiptStruct() internal view returns (PulseReceiptRegistry.Receipt memory r) {
        r = PulseReceiptRegistry.Receipt({
            agent: alice,
            receiptHash: bytes32(uint256(1)),
            schemaId: SCHEMA,
            outcome: 1,
            uriHash: keccak256(""),
            issuedAt: uint64(block.timestamp),
            expiry: 0,
            nonce: bytes32(uint256(1))
        });
    }

    function test_CardRegistryRejectsValueOnEveryFunction() public {
        address c = address(cards);
        address v2 = address(new PulseCardRegistryV2());
        _assertNoValue(c, abi.encodeCall(PulseCardRegistry.proposeUpgrade, (v2)));
        _assertNoValue(c, abi.encodeCall(PulseCardRegistry.cancelUpgrade, ()));
        _assertNoValue(c, abi.encodeCall(PulseCardRegistry.renounceOwnership, ()));
        _assertNoValue(c, abi.encodeWithSignature("transferOwnership(address)", alice));
        _assertNoValue(c, abi.encodeWithSignature("acceptOwnership()"));
        _assertNoValue(c, abi.encodeCall(PulseCardRegistry.setSchema, (SCHEMA, true, "x")));
        _assertNoValue(c, abi.encodeCall(PulseCardRegistry.publishCard, (bytes32(uint256(1)), 1, SCHEMA, "")));
        _assertNoValue(c, abi.encodeCall(PulseCardRegistry.revokeCard, (bytes32(uint256(1)))));
        _assertNoValue(c, abi.encodeCall(PulseCardRegistry.revokeAllBefore, (5)));
        _assertNoValue(c, abi.encodeCall(PulseCardRegistry.initialize, (owner, 2 days)));
        _assertNoValue(c, abi.encodeCall(PulseCardRegistry.statusOf, (alice, bytes32(0))));
        _assertNoValue(c, abi.encodeCall(PulseCardRegistry.currentCard, (alice)));
    }

    function test_ReceiptRegistryRejectsValueOnEveryFunction() public {
        address r = address(receipts);
        address v2 = address(new PulseReceiptRegistryV2());
        _assertNoValue(r, abi.encodeCall(PulseReceiptRegistry.proposeUpgrade, (v2)));
        _assertNoValue(r, abi.encodeCall(PulseReceiptRegistry.cancelUpgrade, ()));
        _assertNoValue(r, abi.encodeCall(PulseReceiptRegistry.renounceOwnership, ()));
        _assertNoValue(r, abi.encodeWithSignature("transferOwnership(address)", alice));
        _assertNoValue(r, abi.encodeWithSignature("acceptOwnership()"));
        _assertNoValue(r, abi.encodeCall(PulseReceiptRegistry.setSchema, (SCHEMA, true, "x")));
        _assertNoValue(r, abi.encodeCall(PulseReceiptRegistry.setIssuerLabel, (alice, "x")));
        _assertNoValue(r, abi.encodeCall(PulseReceiptRegistry.submitReceipt, (_receiptStruct(), "", alice, hex"00")));
        _assertNoValue(r, abi.encodeCall(PulseReceiptRegistry.initialize, (owner, 2 days)));
        _assertNoValue(r, abi.encodeCall(PulseReceiptRegistry.getEntries, (alice, 0, 10)));
        _assertNoValue(r, abi.encodeCall(PulseReceiptRegistry.entryCount, (alice)));
        _assertNoValue(r, abi.encodeCall(PulseReceiptRegistry.receiptDigest, (_receiptStruct())));
    }

    function test_UpgradeToAndCallRejectsValueWithCustomError() public {
        bytes memory data = abi.encodeCall(PulseCardRegistry.upgradeToAndCall, (cardsImpl, ""));
        vm.prank(owner);
        (bool ok, bytes memory ret) = address(cards).call{value: 1}(data);
        assertFalse(ok);
        assertEq(bytes4(ret), PulseCardRegistry.NativeValueNotAccepted.selector);
        vm.prank(alice);
        (ok, ret) = address(receipts).call{value: 1}(
            abi.encodeCall(PulseReceiptRegistry.upgradeToAndCall, (receiptsImpl, ""))
        );
        assertFalse(ok);
        assertEq(bytes4(ret), PulseReceiptRegistry.NativeValueNotAccepted.selector);
    }

    function test_PlainSendAndUnknownSelectorRevert() public {
        address[4] memory targets = [address(cards), address(receipts), cardsImpl, receiptsImpl];
        for (uint256 i; i < 4; ++i) {
            (bool ok,) = targets[i].call{value: 1 ether}("");
            assertFalse(ok, "plain send (receive)");
            (ok,) = targets[i].call{value: 1 ether}(hex"deadbeef");
            assertFalse(ok, "unknown selector with value (fallback)");
            (ok,) = targets[i].call(hex"deadbeef");
            assertFalse(ok, "unknown selector without value");
            (ok,) = targets[i].call("");
            assertFalse(ok, "empty calldata");
            assertEq(targets[i].balance, 0);
        }
    }

    function test_BalancesStayZeroAfterNormalUse() public {
        vm.prank(owner);
        cards.setSchema(SCHEMA, true, "x");
        vm.prank(alice);
        cards.publishCard(bytes32(uint256(1)), 1, SCHEMA, "");
        vm.prank(owner);
        receipts.setSchema(SCHEMA, true, "x");
        assertEq(address(cards).balance, 0);
        assertEq(address(receipts).balance, 0);
        assertEq(cardsImpl.balance, 0);
        assertEq(receiptsImpl.balance, 0);
    }
}

/// @dev Fires random calls (with random value) at both proxies.
contract ValueHandler is Test {
    address[] internal targets;
    bytes4[] internal sels;

    constructor(address a, address b) {
        targets.push(a);
        targets.push(b);
        sels.push(PulseCardRegistry.publishCard.selector);
        sels.push(PulseCardRegistry.revokeCard.selector);
        sels.push(PulseCardRegistry.revokeAllBefore.selector);
        sels.push(PulseCardRegistry.setSchema.selector);
        sels.push(PulseReceiptRegistry.submitReceipt.selector);
        sels.push(PulseReceiptRegistry.setIssuerLabel.selector);
        sels.push(PulseCardRegistry.upgradeToAndCall.selector);
        sels.push(PulseCardRegistry.proposeUpgrade.selector);
        sels.push(bytes4(0));
    }

    function poke(uint256 t, uint256 s, uint256 value, bytes calldata junk) external {
        value = bound(value, 0, 10 ether);
        vm.deal(address(this), value);
        bytes4 sel = sels[s % sels.length];
        (bool ok,) = targets[t % 2].call{value: value}(abi.encodePacked(sel, junk));
        // with nonzero value nothing may succeed
        if (value > 0) assertFalse(ok);
    }
}

contract PulseNoFundsInvariantTest is Test {
    PulseCardRegistry internal cards;
    PulseReceiptRegistry internal receipts;
    ValueHandler internal handler;

    function setUp() public {
        address o = makeAddr("owner");
        cards = PulseCardRegistry(
            address(
                new ERC1967Proxy(
                    address(new PulseCardRegistry()), abi.encodeCall(PulseCardRegistry.initialize, (o, 2 days))
                )
            )
        );
        receipts = PulseReceiptRegistry(
            address(
                new ERC1967Proxy(
                    address(new PulseReceiptRegistry()), abi.encodeCall(PulseReceiptRegistry.initialize, (o, 2 days))
                )
            )
        );
        handler = new ValueHandler(address(cards), address(receipts));
        targetContract(address(handler));
    }

    function invariant_ProxiesHoldNoNativeBalance() public view {
        assertEq(address(cards).balance, 0);
        assertEq(address(receipts).balance, 0);
    }
}
