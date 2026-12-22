// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {IPulseStreamReadV3, IStreamV3, StreamStatus} from "./IPulseV3.sol";

/// @title PulseWorkTags
/// @notice Client-attested work categories for PulseRank streams. Holds no funds and has no owner.
/// @dev Only the FUNDER of a stream can label it, once. A category on a passport is therefore what the funder
///      said, never what the agent claims. It is NOT independent proof of the work: a funder may be the agent's
///      own owner, operator or payout address (a self-funded stream), so consumers MUST read the self-funded
///      flag next to every label and never present a self-funded label as a client's endorsement. Labels are keyed by
///      (core, streamId) and readers must only trust cores they already know: anyone may call this contract
///      with a hostile `core`, which only ever writes under that hostile address's own key.
contract PulseWorkTags {
    /// @notice 0 General, 1 Trading, 2 Research, 3 Coding, 4 Monitoring, 5 Automation, 6 Other.
    uint8 public constant CATEGORY_COUNT = 7;

    /// @dev Packed: (block number << 8) | (category + 1). The low byte is zero when the stream is not tagged,
    ///      and the block lets a reader find the WorkTagged transaction with a one-block log query.
    mapping(address => mapping(uint256 => uint256)) private _tag;

    error InvalidCategory();
    error NotFunder();
    error AlreadyTagged();
    error NotTaggable();

    event WorkTagged(address indexed core, uint256 indexed streamId, address indexed funder, uint256 agentId, uint8 category);

    /// @notice Label a stream you funded. One label per stream, permanent. Cancelled proposals cannot be labelled.
    function tagStream(address core, uint256 streamId, uint8 category) external {
        if (category >= CATEGORY_COUNT) revert InvalidCategory();
        if (_tag[core][streamId] != 0) revert AlreadyTagged();
        // Reverts for an unknown stream or a non-core address.
        IStreamV3.Stream memory s = IPulseStreamReadV3(core).getStream(streamId);
        if (s.funder != msg.sender) revert NotFunder();
        if (s.status == StreamStatus.Cancelled) revert NotTaggable();
        // Effects after the read-only external call: a hostile `core` can only reach its own key (see contract note).
        if (_tag[core][streamId] != 0) revert AlreadyTagged();
        _tag[core][streamId] = (block.number << 8) | uint256(category + 1);
        emit WorkTagged(core, streamId, msg.sender, s.agentId, category);
    }

    /// @notice The label of a stream, if its funder set one.
    function tagOf(address core, uint256 streamId) external view returns (bool tagged, uint8 category) {
        uint8 v = uint8(_tag[core][streamId] & 0xff);
        return (v != 0, v == 0 ? 0 : v - 1);
    }

    /// @notice Label plus the block it was set in (zero when untagged).
    function tagInfoOf(address core, uint256 streamId) external view returns (bool tagged, uint8 category, uint256 blockNumber) {
        uint256 raw = _tag[core][streamId];
        uint8 v = uint8(raw & 0xff);
        return (v != 0, v == 0 ? 0 : v - 1, raw >> 8);
    }

    /// @notice Human-readable name of a category id, for explorers and integrators.
    function categoryName(uint8 category) external pure returns (string memory) {
        if (category == 0) return "General";
        if (category == 1) return "Trading";
        if (category == 2) return "Research";
        if (category == 3) return "Coding";
        if (category == 4) return "Monitoring";
        if (category == 5) return "Automation";
        if (category == 6) return "Other";
        revert InvalidCategory();
    }
}
