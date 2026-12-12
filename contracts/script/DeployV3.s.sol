// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Script, console2} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {PulseRegistryV3} from "../v3/PulseRegistryV3.sol";
import {PulseVerifierRegistry} from "../v3/PulseVerifierRegistry.sol";
import {PulseTaskV3} from "../v3/PulseTaskV3.sol";
import {PulseScoreV3} from "../v3/PulseScoreV3.sol";
import {PulsePolicy} from "../v3/PulsePolicy.sol";
import {PulseModuleRegistry} from "../v3/PulseModuleRegistry.sol";
import {PulseStreamV3} from "../v3/PulseStreamV3.sol";
import {PulseOnboardingRouter} from "../v3/PulseOnboardingRouter.sol";
import {IRegistryV3, IVerifierRegistry, IStreamV3} from "../v3/IPulseV3.sol";

/// @notice Deploys and wires the PulseRank V3 suite in two phases.
///
///   Phase 1  `deploy()`   deploys every contract with the deployer as temporary owner and bootstrapper, runs the
///                         one-shot bootstrap wiring and PROPOSES the SCORE and TASK module slots.
///   Phase 2  `finalize()` (after the admin delay) commits the module slots and, when V3_FINAL_OWNER is set,
///                         starts the two-step ownership handover of every owned contract.
///
/// Environment: DEPLOYER_PRIVATE_KEY (required), V3_USDC (default Arc USDC ERC-20 interface),
/// V3_ADMIN_DELAY (seconds, default 2 days), V3_PAYOUT_DELAY, V3_SCORE_V2 (existing PulseScoreV2 for baseline import,
/// default none), V3_FINAL_OWNER. Penalty and agent bond start at 0 (policy 1).
/// WARNING: on mainnet every transaction is real and irreversible. Review every argument and prefer a multisig owner.
contract DeployV3 is Script {
    address internal constant ARC_USDC = 0x3600000000000000000000000000000000000000;

    function deploy() external {
        uint256 pk = vm.envUint("DEPLOYER_PRIVATE_KEY");
        address dep = vm.addr(pk);
        address usdc = vm.envOr("V3_USDC", ARC_USDC);
        uint256 adminDelay = vm.envOr("V3_ADMIN_DELAY", uint256(2 days));
        uint256 payoutDelay = vm.envOr("V3_PAYOUT_DELAY", uint256(1 days));
        address scoreV2 = vm.envOr("V3_SCORE_V2", address(0));

        vm.startBroadcast(pk);
        PulseRegistryV3 registry = new PulseRegistryV3(dep, payoutDelay);
        PulseVerifierRegistry verifiers = new PulseVerifierRegistry(dep, IERC20(usdc), 5_000_000, 7 days, dep, 7 days);
        PulseTaskV3 task = new PulseTaskV3(
            dep, IRegistryV3(address(registry)), IVerifierRegistry(address(verifiers)), 1 days, adminDelay,
            1_000_000, 2_000_000, dep, 14 days, 7 days
        );
        PulseScoreV3 score = new PulseScoreV3(dep, IRegistryV3(address(registry)), scoreV2, adminDelay, dep);
        PulsePolicy policy = new PulsePolicy(dep, adminDelay, 1, 365 days);
        PulseModuleRegistry modules = new PulseModuleRegistry(dep, adminDelay);
        PulseStreamV3 stream = new PulseStreamV3(
            dep, IERC20(usdc), IRegistryV3(address(registry)), policy, modules, adminDelay, dep
        );
        PulseOnboardingRouter router = new PulseOnboardingRouter(IRegistryV3(address(registry)), IStreamV3(address(stream)));

        address[] memory writers = new address[](1);
        writers[0] = address(stream);
        score.bootstrapWriters(writers);
        task.bootstrapStream(address(stream));
        verifiers.bootstrapSlasher(address(task));
        stream.bootstrapRouter(address(router));

        modules.proposeModule(modules.SCORE(), address(score));
        modules.proposeModule(modules.TASK(), address(task));
        vm.stopBroadcast();

        console2.log("DEPLOYER", dep);
        console2.log("REGISTRY", address(registry));
        console2.log("VERIFIERS", address(verifiers));
        console2.log("TASK", address(task));
        console2.log("SCORE", address(score));
        console2.log("POLICY", address(policy));
        console2.log("MODULES", address(modules));
        console2.log("STREAM", address(stream));
        console2.log("STREAM_VIEWS", address(stream.streamViews()));
        console2.log("ROUTER", address(router));
    }

    function finalize() external {
        uint256 pk = vm.envUint("DEPLOYER_PRIVATE_KEY");
        PulseModuleRegistry modules = PulseModuleRegistry(vm.envAddress("V3_MODULES"));
        address finalOwner = vm.envOr("V3_FINAL_OWNER", address(0));

        vm.startBroadcast(pk);
        modules.commitModule(modules.SCORE());
        modules.commitModule(modules.TASK());
        if (finalOwner != address(0)) {
            PulseRegistryV3(vm.envAddress("V3_REGISTRY")).transferOwnership(finalOwner);
            PulseVerifierRegistry(vm.envAddress("V3_VERIFIERS")).transferOwnership(finalOwner);
            PulseTaskV3(vm.envAddress("V3_TASK")).transferOwnership(finalOwner);
            PulseScoreV3(vm.envAddress("V3_SCORE")).transferOwnership(finalOwner);
            PulsePolicy(vm.envAddress("V3_POLICY")).transferOwnership(finalOwner);
            modules.transferOwnership(finalOwner);
            PulseStreamV3(vm.envAddress("V3_STREAM")).transferOwnership(finalOwner);
        }
        vm.stopBroadcast();
        console2.log("module slots committed; ownership handover started:", finalOwner != address(0));
    }
}
