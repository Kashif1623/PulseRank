// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";

/// @notice Append-only economic policies. Version zero is never a valid policy.
/// @dev Amounts use six-decimal USDC units. No proxy or policy mutation mechanism exists.
contract PulsePolicy is Ownable2Step {
    struct Policy {
        uint16 penaltyBps;
        uint16 keeperBountyBps;
        uint256 keeperFixedFee;
        uint256 bondMinAmount;
        uint16 bondBps;
        uint256 minStreamAmount;
        uint64 minDuration;
        uint64 maxDuration;
    }
    uint256 public constant MAX_AMOUNT = 1_000_000_000_000_000;
    uint256 public constant MAX_DURATION = 365 days;
    uint256 public immutable adminDelay;
    uint256 public currentPolicyId;
    mapping(uint256 => Policy) private _policies;
    Policy public pendingPolicy;
    uint256 public policyEffectiveAt;
    bool public hasPendingPolicy;

    error InvalidPolicy();
    error InvalidDelay();
    error UnknownPolicy();
    error ProposalNotReady();
    error RenounceDisabled();

    event PolicyProposed(bytes32 indexed policyHash, uint256 effectiveAt, Policy policy);
    event PolicyCommitted(uint256 indexed policyId, bytes32 indexed policyHash, Policy policy);

    /// @notice Create launch policy: zero penalty, fixed fee and bond; 40% penalty bounty share.
    constructor(address initialOwner, uint256 adminDelay_, uint64 minDuration_, uint64 maxDuration_)
        Ownable(initialOwner)
    {
        if (adminDelay_ > 30 days) revert InvalidDelay();
        adminDelay = adminDelay_;
        Policy memory p = Policy(0, 4000, 0, 0, 0, 200_000, minDuration_, maxDuration_);
        _validate(p);
        currentPolicyId = 1;
        _policies[1] = p;
        emit PolicyCommitted(1, keccak256(abi.encode(p)), p);
    }

    /// @notice Read an immutable committed snapshot; unknown ids revert.
    function getPolicy(uint256 id) external view returns (Policy memory) {
        if (id == 0 || id > currentPolicyId) revert UnknownPolicy();
        return _policies[id];
    }

    /// @notice Replace the pending proposal, restarting the full administration delay.
    function proposePolicy(Policy calldata p) external onlyOwner {
        _validate(p);
        pendingPolicy = p;
        policyEffectiveAt = block.timestamp + adminDelay;
        hasPendingPolicy = true;
        emit PolicyProposed(keccak256(abi.encode(p)), policyEffectiveAt, p);
    }

    /// @notice Append the matured proposal; no existing version can be overwritten.
    function commitPolicy() external onlyOwner {
        if (!hasPendingPolicy || block.timestamp < policyEffectiveAt) revert ProposalNotReady();
        Policy memory p = pendingPolicy;
        _validate(p);
        _policies[++currentPolicyId] = p;
        delete pendingPolicy;
        delete policyEffectiveAt;
        hasPendingPolicy = false;
        emit PolicyCommitted(currentPolicyId, keccak256(abi.encode(p)), p);
    }

    /// @notice Administrative continuity is mandatory.
    function renounceOwnership() public view override onlyOwner { revert RenounceDisabled(); }

    function _validate(Policy memory p) private pure {
        if (p.penaltyBps > 1000 || p.keeperBountyBps > 5000 || p.keeperFixedFee > 1_000_000
            || p.bondBps > 2000 || p.bondMinAmount > MAX_AMOUNT
            || p.minStreamAmount < 200_000 || p.minStreamAmount > MAX_AMOUNT
            || p.minDuration == 0 || p.minDuration > p.maxDuration || p.maxDuration > MAX_DURATION) {
            revert InvalidPolicy();
        }
    }
}
