// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IRegistryV3, IStreamV3, AgentCard, StreamParams} from "./IPulseV3.sol";

/// @title PulseOnboardingRouter
/// @notice Permissionless signed registration with optional atomic plain-stream funding.
/// @dev No mutable application state, owner, custody, approvals, or token transfers.
///      Funders approve the STREAM, not this router. Registration and proposal both
///      roll back if either fails. Dependencies must be wired to the same registry.
///      The reentrancy guard is execution bookkeeping only; it uses no Cancun opcodes.
contract PulseOnboardingRouter is ReentrancyGuard {
    IRegistryV3 public immutable registry;
    IStreamV3 public immutable stream;

    error ZeroAddress();
    error NativeNotAccepted(); // Retained ABI alias; native/unknown calls now reject without handlers.
    error RegistryMismatch();

    event RouterConfigured(address indexed registry, address indexed stream);
    event AgentRegistered(uint256 indexed agentId, address indexed submitter);
    event AgentRegisteredAndStreamProposed(uint256 indexed agentId, uint256 indexed streamId, address indexed funder);

    /// @notice Set the immutable registry and stream; this router must be bootstrapped on stream.
    constructor(IRegistryV3 registry_, IStreamV3 stream_) {
        if (address(registry_).code.length == 0 || address(stream_).code.length == 0) revert ZeroAddress();
        if (address(stream_.registry()) != address(registry_)) revert RegistryMismatch();
        registry = registry_;
        stream = stream_;
        emit RouterConfigured(address(registry_), address(stream_));
    }

    /// @notice Register a signed card, replace p.agentId with the new id, and fund a plain stream.
    /// @dev msg.sender is the funder; the stream pulls its USDC directly using its allowance.
    ///      If the funder is the new owner/operator, the stream also pulls its bond and activates.
    function registerAndPropose(AgentCard calldata card, bytes calldata sig, StreamParams calldata p)
        external nonReentrant returns (uint256 agentId, uint256 streamId)
    {
        agentId = registry.agentIdByName(card.name);
        if (agentId == 0 || registry.ownerOf(agentId) != card.owner || !registry.isValidCardSignature(card, sig)) {
            agentId = registry.registerAgentWithSig(card, sig);
        }
        StreamParams memory params = p;
        params.agentId = agentId;
        streamId = stream.proposeStreamFor(msg.sender, params);
        emit AgentRegisteredAndStreamProposed(agentId, streamId, msg.sender);
    }

    /// @notice Submit an owner's signed registration card without creating or funding a stream.
    function registerOnly(AgentCard calldata card, bytes calldata sig)
        external nonReentrant returns (uint256 agentId)
    {
        agentId = registry.registerAgentWithSig(card, sig);
        emit AgentRegistered(agentId, msg.sender);
    }

}
