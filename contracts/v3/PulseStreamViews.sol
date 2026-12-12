// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {IRegistryV3, IScoreV3, IStreamV3, IPulseStreamReadV3} from "./IPulseV3.sol";
import {PulseModuleRegistry} from "./PulseModuleRegistry.sol";
import {PulseReceipts} from "./PulseReceipts.sol";
import {PulseStreamLogic} from "./PulseStreamLogic.sol";

/// @notice Immutable read-only companion; all stream state is read through public getters.
/// @dev No storage writes, custody, approvals or implementation routing. Receipt domains
/// always bind the CORE address, not this companion. Core forwarding aliases are retained.
contract PulseStreamViews {
    IPulseStreamReadV3 public immutable core;

    /// @notice Bind a core; deployment from its constructor needs no calls back into it.
    constructor(IPulseStreamReadV3 core_) { core = core_; }

    /// @notice Isolate score ABI decoding from custody. The core catches this entire call.
    /// @dev Sentinel means unavailable; core emits ScoreUpdateFailed and records zero delta.
    function observeScore(address module, uint256 agentId) external view returns (uint256) {
        try IScoreV3(module).scoreOf{gas: 30_000}(agentId) returns (uint256 value) {
            return value <= 1000 ? value : type(uint256).max;
        } catch { return type(uint256).max; }
    }

    /// @notice Return a funding receipt using the original addendum's alias.
    function receiptOf(uint256 streamId) external view returns (PulseReceipts.FundingReceipt memory) {
        return core.fundingReceiptOf(streamId);
    }

    /// @notice Hash a saved funding receipt under the core's live chain/address domain.
    function receiptDigest(PulseReceipts.FundingReceipt calldata r) external view returns (bytes32) {
        return PulseStreamLogic.typedDigest(address(core), PulseReceipts.hash(r));
    }

    /// @notice Hash a saved settlement receipt under the core's live chain/address domain.
    function receiptDigest(PulseReceipts.SettlementReceipt calldata r) external view returns (bytes32) {
        return PulseStreamLogic.typedDigest(address(core), PulseReceipts.hash(r));
    }

    /// @notice Hash a tranche receipt under the core domain, independently of other receipts.
    function receiptDigest(PulseReceipts.TrancheReceipt calldata r) external view returns (bytes32) {
        return PulseStreamLogic.typedDigest(address(core), PulseReceipts.hash(r));
    }

    /// @notice Return the domain used by every receipt hash, retaining IERC5267 metadata.
    function eip712Domain() external view returns (
        bytes1 fields, string memory name, string memory version, uint256 chainId,
        address verifyingContract, bytes32 salt, uint256[] memory extensions
    ) {
        return (hex"0f", "PulseRank Receipt", "1", block.chainid, address(core), bytes32(0), new uint256[](0));
    }

    /// @notice Return the EIP-712 domain separator for external receipt tooling.
    function domainSeparator() external view returns (bytes32) {
        return PulseStreamLogic.domainSeparator(address(core));
    }

    /// @notice V2 parties alias; agent means profile owner, not payout or hot key.
    function getStreamParties(uint256 streamId) external view returns (address funder, address agent) {
        IStreamV3.Stream memory s = core.getStream(streamId);
        return (s.funder, IRegistryV3(core.registry()).ownerOf(s.agentId));
    }

    /// @notice Return the current SCORE slot, not a historical stream's snapshot.
    function scoreContract() external view returns (address module) {
        PulseModuleRegistry m = PulseModuleRegistry(core.modules());
        (module,) = m.currentModule(m.SCORE());
    }

    /// @notice Return the current TASK slot, not a historical stream's snapshot.
    function taskContract() external view returns (address module) {
        PulseModuleRegistry m = PulseModuleRegistry(core.modules());
        (module,) = m.currentModule(m.TASK());
    }

    /// @notice Return the current DISPUTE slot, not a historical stream's snapshot.
    function disputeContract() external view returns (address module) {
        PulseModuleRegistry m = PulseModuleRegistry(core.modules());
        (module,) = m.currentModule(m.DISPUTE());
    }

    /// @notice V2 treasury timelock alias.
    function pendingTreasuryEffectiveAt() external view returns (uint256 at) {
        (, at,) = core.pendingTreasury();
    }

    /// @notice V2 dispute timelock alias.
    function disputeContractEffectiveAt() external view returns (uint256 at) {
        (, at,) = core.pendingDisputeContract();
    }

    /// @notice V2 token getter alias.
    function USDC() external view returns (address) { return core.usdc(); }

    /// @notice V2 stream getter alias, returning the complete V3 struct.
    function streams(uint256 streamId) external view returns (IStreamV3.Stream memory) {
        return core.getStream(streamId);
    }

    /// @notice Sum all claimable payouts and escrow buckets using core getters only.
    function accountedBalance() external view returns (uint256) {
        return core.totalPendingPayouts() + core.totalLivenessEscrow()
            + core.totalBondEscrow() + core.totalUnresolvedTranches();
    }
}
