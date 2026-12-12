// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {RecordsBase} from "./PulseRecords.Base.t.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {IERC1967} from "@openzeppelin/contracts/interfaces/IERC1967.sol";
import {UUPSUpgradeable} from "@openzeppelin/contracts-upgradeable/proxy/utils/UUPSUpgradeable.sol";
import {Initializable} from "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import {OwnableUpgradeable} from "@openzeppelin/contracts-upgradeable/access/OwnableUpgradeable.sol";
import {Ownable2StepUpgradeable} from "@openzeppelin/contracts-upgradeable/access/Ownable2StepUpgradeable.sol";
import {PulseCardRegistry} from "../../records/PulseCardRegistry.sol";
import {PulseReceiptRegistry} from "../../records/PulseReceiptRegistry.sol";
import {PulseCardRegistryV2, PulseReceiptRegistryV2, CodeOnly} from "./PulseRecords.Mocks.sol";

/// @dev Admin surface common to both registries.
interface IAdmin {
    event RegistryConfigured(address indexed initialOwner, uint256 upgradeDelay);
    event UpgradeProposed(address indexed implementation, uint256 effectiveAt);
    event UpgradeCancelled(address indexed implementation);
    event SchemaSet(bytes32 indexed schemaId, bool active, string uri, uint64 addedAt);

    function initialize(address initialOwner, uint256 upgradeDelay_) external;
    function owner() external view returns (address);
    function pendingOwner() external view returns (address);
    function transferOwnership(address) external;
    function acceptOwnership() external;
    function renounceOwnership() external;
    function proposeUpgrade(address) external;
    function cancelUpgrade() external;
    function upgradeToAndCall(address, bytes memory) external payable;
    function setSchema(bytes32 schemaId, bool active, string calldata uri) external;
    function schemas(bytes32) external view returns (bool active, string memory uri, uint64 addedAt);
    function upgradeDelay() external view returns (uint256);
    function proposedImplementation() external view returns (address);
    function upgradeEffectiveAt() external view returns (uint256);
    function MIN_UPGRADE_DELAY() external view returns (uint256);
    function MAX_UPGRADE_DELAY() external view returns (uint256);
}

interface IV2 {
    function extra() external view returns (uint256);
    function initializeV2(uint256) external;
    function version2() external pure returns (uint256);
}

/// @dev Runs once per registry (areas A, D and the generic parts of E).
abstract contract AdminSuite is RecordsBase {
    IAdmin internal a;
    address internal implAddr;

    function _newImpl() internal virtual returns (address);
    function _newV2() internal virtual returns (address);

    function setUp() public virtual {
        vm.warp(T0);
        implAddr = _newImpl();
        a = IAdmin(address(new ERC1967Proxy(implAddr, abi.encodeCall(IAdmin.initialize, (owner, DELAY)))));
    }

    function _proxyWithDelay(uint256 d) internal returns (address) {
        return address(new ERC1967Proxy(implAddr, abi.encodeCall(IAdmin.initialize, (owner, d))));
    }

    // ───────── (A) initialization ─────────

    function test_InitializeSetsState() public view {
        assertEq(a.owner(), owner);
        assertEq(a.pendingOwner(), address(0));
        assertEq(a.upgradeDelay(), DELAY);
        assertEq(a.proposedImplementation(), address(0));
        assertEq(a.upgradeEffectiveAt(), 0);
        assertEq(_implOf(address(a)), implAddr);
    }

    function test_InitializeEmitsConfigured() public {
        vm.expectEmit(true, false, false, true);
        emit IAdmin.RegistryConfigured(alice, 3 days);
        new ERC1967Proxy(implAddr, abi.encodeCall(IAdmin.initialize, (alice, 3 days)));
    }

    function test_RevertReinitializeProxy() public {
        vm.expectRevert(Initializable.InvalidInitialization.selector);
        a.initialize(alice, DELAY);
        vm.expectRevert(Initializable.InvalidInitialization.selector);
        vm.prank(owner);
        a.initialize(owner, DELAY);
        assertEq(a.owner(), owner);
    }

    function test_ImplementationCannotBeInitialized() public {
        vm.expectRevert(Initializable.InvalidInitialization.selector);
        IAdmin(implAddr).initialize(alice, DELAY);
        assertEq(IAdmin(implAddr).owner(), address(0));
    }

    function test_RevertInitializeZeroOwner() public {
        vm.expectRevert(abi.encodeWithSelector(OwnableUpgradeable.OwnableInvalidOwner.selector, address(0)));
        new ERC1967Proxy(implAddr, abi.encodeCall(IAdmin.initialize, (address(0), DELAY)));
    }

    function test_DelayBounds() public {
        assertEq(a.MIN_UPGRADE_DELAY(), 2 days);
        assertEq(a.MAX_UPGRADE_DELAY(), 30 days);
        bytes4 sel = PulseCardRegistry.InvalidDelay.selector;
        vm.expectRevert(sel);
        _proxyWithDelay(0);
        vm.expectRevert(sel);
        _proxyWithDelay(2 days - 1);
        vm.expectRevert(sel);
        _proxyWithDelay(30 days + 1);
        vm.expectRevert(sel);
        _proxyWithDelay(type(uint256).max);
        assertEq(IAdmin(_proxyWithDelay(2 days)).upgradeDelay(), 2 days);
        assertEq(IAdmin(_proxyWithDelay(30 days)).upgradeDelay(), 30 days);
    }

    function testFuzz_DelayBounds(uint256 d) public {
        if (d < 2 days || d > 30 days) {
            vm.expectRevert(PulseCardRegistry.InvalidDelay.selector);
            _proxyWithDelay(d);
        } else {
            assertEq(IAdmin(_proxyWithDelay(d)).upgradeDelay(), d);
        }
    }

    function test_RevertRenounceByOwner() public {
        vm.expectRevert(PulseCardRegistry.RenounceDisabled.selector);
        vm.prank(owner);
        a.renounceOwnership();
        assertEq(a.owner(), owner);
    }

    function test_RevertRenounceByNonOwner() public {
        vm.expectRevert(abi.encodeWithSelector(OwnableUpgradeable.OwnableUnauthorizedAccount.selector, alice));
        vm.prank(alice);
        a.renounceOwnership();
    }

    // ───────── (A) two-step ownership ─────────

    function test_TwoStepOwnershipHandover() public {
        vm.expectEmit(true, true, false, false, address(a));
        emit Ownable2StepUpgradeable.OwnershipTransferStarted(owner, alice);
        vm.prank(owner);
        a.transferOwnership(alice);
        assertEq(a.owner(), owner, "owner unchanged until accept");
        assertEq(a.pendingOwner(), alice);

        // pending owner has no power yet
        vm.expectRevert(abi.encodeWithSelector(OwnableUpgradeable.OwnableUnauthorizedAccount.selector, alice));
        vm.prank(alice);
        a.setSchema(SCHEMA, true, "x");

        vm.expectRevert(abi.encodeWithSelector(OwnableUpgradeable.OwnableUnauthorizedAccount.selector, bob));
        vm.prank(bob);
        a.acceptOwnership();

        vm.expectEmit(true, true, false, false, address(a));
        emit OwnableUpgradeable.OwnershipTransferred(owner, alice);
        vm.prank(alice);
        a.acceptOwnership();
        assertEq(a.owner(), alice);
        assertEq(a.pendingOwner(), address(0));

        vm.expectRevert(abi.encodeWithSelector(OwnableUpgradeable.OwnableUnauthorizedAccount.selector, owner));
        vm.prank(owner);
        a.setSchema(SCHEMA, true, "x");
        vm.prank(alice);
        a.setSchema(SCHEMA, true, "x");
    }

    function test_RevertTransferOwnershipByNonOwner() public {
        vm.expectRevert(abi.encodeWithSelector(OwnableUpgradeable.OwnableUnauthorizedAccount.selector, bob));
        vm.prank(bob);
        a.transferOwnership(bob);
    }

    function test_SecondTransferReplacesPendingOwner() public {
        vm.startPrank(owner);
        a.transferOwnership(alice);
        a.transferOwnership(bob);
        vm.stopPrank();
        vm.expectRevert(abi.encodeWithSelector(OwnableUpgradeable.OwnableUnauthorizedAccount.selector, alice));
        vm.prank(alice);
        a.acceptOwnership();
        vm.prank(bob);
        a.acceptOwnership();
        assertEq(a.owner(), bob);
    }

    // ───────── (D) schema registry ─────────

    function test_SchemaOwnerCreateUpdateDeactivate() public {
        vm.expectEmit(true, false, false, true, address(a));
        emit IAdmin.SchemaSet(SCHEMA, true, "ipfs://a", uint64(T0));
        vm.prank(owner);
        a.setSchema(SCHEMA, true, "ipfs://a");
        (bool active, string memory uri, uint64 addedAt) = a.schemas(SCHEMA);
        assertTrue(active);
        assertEq(uri, "ipfs://a");
        assertEq(addedAt, uint64(T0));

        vm.warp(T0 + 100);
        vm.expectEmit(true, false, false, true, address(a));
        emit IAdmin.SchemaSet(SCHEMA, false, "ipfs://b", uint64(T0));
        vm.prank(owner);
        a.setSchema(SCHEMA, false, "ipfs://b");
        (active, uri, addedAt) = a.schemas(SCHEMA);
        assertFalse(active);
        assertEq(uri, "ipfs://b");
        assertEq(addedAt, uint64(T0), "addedAt is first registration time");

        vm.prank(owner);
        a.setSchema(SCHEMA, true, "ipfs://b");
        (active,,) = a.schemas(SCHEMA);
        assertTrue(active);
    }

    function test_SchemaUnknownReadsZeros() public view {
        (bool active, string memory uri, uint64 addedAt) = a.schemas(SCHEMA2);
        assertFalse(active);
        assertEq(bytes(uri).length, 0);
        assertEq(addedAt, 0);
    }

    function test_RevertSchemaNonOwner() public {
        vm.expectRevert(abi.encodeWithSelector(OwnableUpgradeable.OwnableUnauthorizedAccount.selector, alice));
        vm.prank(alice);
        a.setSchema(SCHEMA, true, "x");
    }

    function test_RevertSchemaZeroId() public {
        vm.expectRevert(PulseCardRegistry.InvalidSchema.selector);
        vm.prank(owner);
        a.setSchema(bytes32(0), true, "x");
    }

    function test_SchemaUriLengthCap() public {
        bytes memory ok = new bytes(512);
        for (uint256 i; i < ok.length; ++i) ok[i] = "a";
        vm.prank(owner);
        a.setSchema(SCHEMA, true, string(ok));
        bytes memory bad = new bytes(513);
        vm.expectRevert(PulseCardRegistry.DataTooLong.selector);
        vm.prank(owner);
        a.setSchema(SCHEMA, true, string(bad));
    }

    // ───────── (E) generic upgrade controls ─────────

    function _propose(address impl2) internal {
        vm.prank(owner);
        a.proposeUpgrade(impl2);
    }

    function test_ProposeUpgradeSetsStateAndEmits() public {
        address v2 = _newV2();
        vm.expectEmit(true, false, false, true, address(a));
        emit IAdmin.UpgradeProposed(v2, T0 + DELAY);
        _propose(v2);
        assertEq(a.proposedImplementation(), v2);
        assertEq(a.upgradeEffectiveAt(), T0 + DELAY);
    }

    function test_RevertProposeNonOwner() public {
        address v2 = _newV2();
        vm.expectRevert(abi.encodeWithSelector(OwnableUpgradeable.OwnableUnauthorizedAccount.selector, alice));
        vm.prank(alice);
        a.proposeUpgrade(v2);
    }

    function test_RevertProposeNoCode() public {
        vm.expectRevert(PulseCardRegistry.InvalidImplementation.selector);
        vm.prank(owner);
        a.proposeUpgrade(alice);
        vm.expectRevert(PulseCardRegistry.InvalidImplementation.selector);
        vm.prank(owner);
        a.proposeUpgrade(address(0));
    }

    function test_ReplacingProposalRestartsDelay() public {
        address v2 = _newV2();
        address v2b = _newV2();
        _propose(v2);
        vm.warp(T0 + DELAY - 1);
        _propose(v2b);
        assertEq(a.proposedImplementation(), v2b);
        assertEq(a.upgradeEffectiveAt(), T0 + DELAY - 1 + DELAY);
        vm.warp(T0 + DELAY);
        vm.expectRevert(PulseCardRegistry.TimelockNotExpired.selector);
        vm.prank(owner);
        a.upgradeToAndCall(v2b, "");
        // the replaced proposal can no longer be executed
        vm.warp(T0 + 2 * DELAY);
        vm.expectRevert(PulseCardRegistry.UnexpectedImplementation.selector);
        vm.prank(owner);
        a.upgradeToAndCall(v2, "");
    }

    function test_CancelUpgrade() public {
        address v2 = _newV2();
        _propose(v2);
        vm.expectEmit(true, false, false, false, address(a));
        emit IAdmin.UpgradeCancelled(v2);
        vm.prank(owner);
        a.cancelUpgrade();
        assertEq(a.proposedImplementation(), address(0));
        assertEq(a.upgradeEffectiveAt(), 0);
        vm.warp(T0 + DELAY + 1);
        vm.expectRevert(PulseCardRegistry.NoProposal.selector);
        vm.prank(owner);
        a.upgradeToAndCall(v2, "");
        assertEq(_implOf(address(a)), implAddr);
    }

    function test_CancelAfterDelayElapsed() public {
        address v2 = _newV2();
        _propose(v2);
        vm.warp(T0 + DELAY + 10 days);
        vm.prank(owner);
        a.cancelUpgrade();
        assertEq(a.proposedImplementation(), address(0));
    }

    function test_RevertCancelWithoutProposalOrNonOwner() public {
        vm.expectRevert(PulseCardRegistry.NoProposal.selector);
        vm.prank(owner);
        a.cancelUpgrade();
        _propose(_newV2());
        vm.expectRevert(abi.encodeWithSelector(OwnableUpgradeable.OwnableUnauthorizedAccount.selector, alice));
        vm.prank(alice);
        a.cancelUpgrade();
    }

    function test_RevertDirectUpgradeWithoutProposal() public {
        address v2 = _newV2();
        vm.expectRevert(PulseCardRegistry.NoProposal.selector);
        vm.prank(owner);
        a.upgradeToAndCall(v2, "");
        assertEq(_implOf(address(a)), implAddr);
    }

    function test_RevertUpgradeByNonOwnerEvenAfterDelay() public {
        address v2 = _newV2();
        _propose(v2);
        vm.warp(T0 + DELAY);
        vm.expectRevert(abi.encodeWithSelector(OwnableUpgradeable.OwnableUnauthorizedAccount.selector, alice));
        vm.prank(alice);
        a.upgradeToAndCall(v2, "");
    }

    function test_RevertWrongImplementation() public {
        address v2 = _newV2();
        address other = _newV2();
        _propose(v2);
        vm.warp(T0 + DELAY);
        vm.expectRevert(PulseCardRegistry.UnexpectedImplementation.selector);
        vm.prank(owner);
        a.upgradeToAndCall(other, "");
        vm.expectRevert(PulseCardRegistry.UnexpectedImplementation.selector);
        vm.prank(owner);
        a.upgradeToAndCall(implAddr, "");
    }

    function test_RevertUpgradeBeforeDelay() public {
        address v2 = _newV2();
        _propose(v2);
        vm.expectRevert(PulseCardRegistry.TimelockNotExpired.selector);
        vm.prank(owner);
        a.upgradeToAndCall(v2, "");
        vm.warp(T0 + DELAY - 1);
        vm.expectRevert(PulseCardRegistry.TimelockNotExpired.selector);
        vm.prank(owner);
        a.upgradeToAndCall(v2, "");
        assertEq(_implOf(address(a)), implAddr);
    }

    function test_UpgradeExactlyAtDelaySucceeds() public {
        address v2 = _newV2();
        _propose(v2);
        vm.warp(T0 + DELAY);
        vm.expectEmit(true, false, false, false, address(a));
        emit IERC1967.Upgraded(v2);
        vm.prank(owner);
        a.upgradeToAndCall(v2, "");
        assertEq(_implOf(address(a)), v2);
        assertEq(a.proposedImplementation(), address(0));
        assertEq(a.upgradeEffectiveAt(), 0);
        assertEq(a.owner(), owner);
        assertEq(IV2(address(a)).version2(), 2);
    }

    function test_ProposalIsSingleUse() public {
        address v2 = _newV2();
        _propose(v2);
        vm.warp(T0 + DELAY);
        vm.prank(owner);
        a.upgradeToAndCall(v2, "");
        vm.expectRevert(PulseCardRegistry.NoProposal.selector);
        vm.prank(owner);
        a.upgradeToAndCall(v2, "");
    }

    function test_UpgradeWithMigrationCall() public {
        address v2 = _newV2();
        _propose(v2);
        vm.warp(T0 + DELAY);
        vm.prank(owner);
        a.upgradeToAndCall(v2, abi.encodeWithSignature("initializeV2(uint256)", 42));
        assertEq(IV2(address(a)).extra(), 42);
        // reinitializer(2) cannot be replayed
        vm.expectRevert(Initializable.InvalidInitialization.selector);
        IV2(address(a)).initializeV2(7);
    }

    function test_FailedMigrationRollsBackUpgradeAndKeepsProposal() public {
        address v2 = _newV2();
        _propose(v2);
        vm.warp(T0 + DELAY);
        vm.expectRevert();
        vm.prank(owner);
        a.upgradeToAndCall(v2, abi.encodeWithSignature("doesNotExist()"));
        assertEq(_implOf(address(a)), implAddr);
        assertEq(a.proposedImplementation(), v2);
    }

    function test_RevertUpgradeToNonUUPSImplementation() public {
        address bad = address(new CodeOnly());
        _propose(bad); // proposal accepts any contract; UUPS check happens at execution
        vm.warp(T0 + DELAY);
        vm.expectRevert();
        vm.prank(owner);
        a.upgradeToAndCall(bad, "");
        assertEq(_implOf(address(a)), implAddr);
    }

    function test_RevertUpgradeCalledOnImplementationDirectly() public {
        address v2 = _newV2();
        vm.expectRevert(UUPSUpgradeable.UUPSUnauthorizedCallContext.selector);
        vm.prank(owner);
        IAdmin(implAddr).upgradeToAndCall(v2, "");
    }

    function test_RevertUpgradeWithValue() public {
        address v2 = _newV2();
        _propose(v2);
        vm.warp(T0 + DELAY);
        vm.deal(owner, 1 ether);
        vm.expectRevert(PulseCardRegistry.NativeValueNotAccepted.selector);
        vm.prank(owner);
        a.upgradeToAndCall{value: 1}(v2, "");
        assertEq(address(a).balance, 0);
        assertEq(_implOf(address(a)), implAddr);
    }

    function test_PendingOwnershipSurvivesUpgrade() public {
        vm.prank(owner);
        a.transferOwnership(alice);
        address v2 = _newV2();
        _propose(v2);
        vm.warp(T0 + DELAY);
        vm.prank(owner);
        a.upgradeToAndCall(v2, "");
        assertEq(a.pendingOwner(), alice);
        vm.prank(alice);
        a.acceptOwnership();
        assertEq(a.owner(), alice);
    }
}

contract CardAdminTest is AdminSuite {
    function _newImpl() internal override returns (address) {
        return address(new PulseCardRegistry());
    }

    function _newV2() internal override returns (address) {
        return address(new PulseCardRegistryV2());
    }
}

contract ReceiptAdminTest is AdminSuite {
    function _newImpl() internal override returns (address) {
        return address(new PulseReceiptRegistry());
    }

    function _newV2() internal override returns (address) {
        return address(new PulseReceiptRegistryV2());
    }
}
