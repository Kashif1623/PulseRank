// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {PulseV3R3Base} from "./PulseV3.R3Base.t.sol";
import {PulseOnboardingRouter, PulseRegistryV3, IRegistryV3, IStreamV3} from "./PulseV3.Base.t.sol";

/// @dev Review round 3 (6): router constructor validation and the absence of any native-value entry point.
contract PulseV3R3RouterTest is PulseV3R3Base {
    function test_Router_Ctor_RejectsRegistryWithoutCode() public {
        address eoa = makeAddr("eoaRegistry");
        vm.expectRevert(PulseOnboardingRouter.ZeroAddress.selector);
        new PulseOnboardingRouter(IRegistryV3(eoa), IStreamV3(address(stream)));
    }

    function test_Router_Ctor_RejectsStreamWithoutCode() public {
        address eoa = makeAddr("eoaStream");
        vm.expectRevert(PulseOnboardingRouter.ZeroAddress.selector);
        new PulseOnboardingRouter(IRegistryV3(address(registry)), IStreamV3(eoa));
    }

    function test_Router_Ctor_RejectsBothWithoutCode() public {
        address eoaR = makeAddr("eoaRegistry");
        address eoaS = makeAddr("eoaStream");
        vm.expectRevert(PulseOnboardingRouter.ZeroAddress.selector);
        new PulseOnboardingRouter(IRegistryV3(eoaR), IStreamV3(eoaS));
    }

    function test_Router_Ctor_RejectsRegistryDifferentFromTheStreams() public {
        PulseRegistryV3 other = new PulseRegistryV3(owner, PAYOUT_DELAY);
        assertTrue(address(other) != address(registry));
        vm.expectRevert(PulseOnboardingRouter.RegistryMismatch.selector);
        new PulseOnboardingRouter(IRegistryV3(address(other)), IStreamV3(address(stream)));
    }

    function test_Router_Ctor_RejectsAStreamThatIsNotAStream() public {
        // a contract with code but no registry() getter cannot be wired
        vm.expectRevert();
        new PulseOnboardingRouter(IRegistryV3(address(registry)), IStreamV3(address(usdc)));
    }

    function test_Router_Ctor_AcceptsMatchingPairAndEmitsConfig() public {
        vm.expectEmit(true, true, false, true);
        emit PulseOnboardingRouter.RouterConfigured(address(registry), address(stream));
        PulseOnboardingRouter r = new PulseOnboardingRouter(IRegistryV3(address(registry)), IStreamV3(address(stream)));
        assertEq(address(r.registry()), address(registry));
        assertEq(address(r.stream()), address(stream));
    }

    function test_Router_HasNoPayableFallbackOrReceive() public {
        vm.deal(address(this), 10 ether);
        (bool ok,) = address(router).call{value: 1 wei}("");
        assertFalse(ok, "plain value transfer rejected");
        (ok,) = address(router).call("");
        assertFalse(ok, "empty calldata rejected (no receive/fallback)");
        (ok,) = address(router).call(hex"deadbeef");
        assertFalse(ok, "unknown selector rejected (no fallback)");
        (ok,) = address(router).call{value: 1 wei}(hex"deadbeef");
        assertFalse(ok, "unknown selector with value rejected");
        (ok,) = address(router).call{value: 1 wei}(abi.encodeWithSignature("registry()"));
        assertFalse(ok, "existing functions are not payable");
        assertEq(address(router).balance, 0);
        assertEq(address(this).balance, 10 ether);
    }

    function test_Router_HoldsNoUsdcOrAllowances() public view {
        assertEq(_bal(address(router)), 0);
        assertEq(usdc.allowance(address(router), address(stream)), 0);
    }
}
