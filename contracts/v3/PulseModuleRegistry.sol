// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";

/// @notice Timelocked append-only module slots, including arbitrary application-defined keys.
/// @dev Versions start at one; zero denotes an unset slot. Registration grants no custody rights.
contract PulseModuleRegistry is Ownable2Step {
    bytes32 public constant SCORE = keccak256("SCORE");
    bytes32 public constant TASK = keccak256("TASK");
    bytes32 public constant RECEIPT = keccak256("RECEIPT");
    bytes32 public constant DISPUTE = keccak256("DISPUTE");
    struct ModuleVersion { address module; uint256 activatedAt; }
    struct Proposal { address module; uint256 effectiveAt; }
    uint256 public immutable adminDelay;
    mapping(bytes32 => ModuleVersion[]) private _versions;
    mapping(bytes32 => Proposal) public pendingModules;

    error InvalidModule();
    error InvalidSlot();
    error InvalidDelay();
    error UnknownVersion();
    error ProposalNotReady();
    error RenounceDisabled();
    event ModuleProposed(bytes32 indexed slot, address indexed module, uint256 effectiveAt);
    event ModuleCommitted(bytes32 indexed slot, uint256 indexed version, address indexed module, uint256 activatedAt);

    /// @notice Configure two-step ownership and a bounded immutable administration delay.
    constructor(address initialOwner, uint256 adminDelay_) Ownable(initialOwner) {
        if (adminDelay_ > 30 days) revert InvalidDelay();
        adminDelay = adminDelay_;
    }

    /// @notice Propose a contract for any nonzero slot; replacements restart the delay.
    function proposeModule(bytes32 slot, address module) external onlyOwner {
        if (slot == bytes32(0)) revert InvalidSlot();
        if (module.code.length == 0) revert InvalidModule();
        uint256 at = block.timestamp + adminDelay;
        pendingModules[slot] = Proposal(module, at);
        emit ModuleProposed(slot, module, at);
    }

    /// @notice Append a matured, still-deployed module version.
    function commitModule(bytes32 slot) external onlyOwner {
        Proposal memory p = pendingModules[slot];
        if (p.module == address(0) || block.timestamp < p.effectiveAt) revert ProposalNotReady();
        if (p.module.code.length == 0) revert InvalidModule();
        delete pendingModules[slot];
        _versions[slot].push(ModuleVersion(p.module, block.timestamp));
        emit ModuleCommitted(slot, _versions[slot].length, p.module, block.timestamp);
    }

    /// @notice Return the latest address and one-based version, or (zero, zero).
    function currentModule(bytes32 slot) external view returns (address module, uint256 version) {
        version = _versions[slot].length;
        if (version != 0) module = _versions[slot][version - 1].module;
    }

    /// @notice Read a historical module and its activation timestamp.
    function moduleAt(bytes32 slot, uint256 version) external view returns (ModuleVersion memory) {
        if (version == 0 || version > _versions[slot].length) revert UnknownVersion();
        return _versions[slot][version - 1];
    }

    /// @notice Administrative continuity is mandatory.
    function renounceOwnership() public view override onlyOwner { revert RenounceDisabled(); }
}
