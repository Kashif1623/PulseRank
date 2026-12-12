// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice Static receipt schemas and EIP-712 struct hashes shared with indexers.
/// @dev receiptId is streamId: each stream has exactly one funding and one core-settlement receipt.
///      Settlement is a point-in-time core receipt; unresolved task tranches may finalize later.
library PulseReceipts {
    /// @notice Expired appeals retain a distinct outcome; payment amounts encode the final verdict.
    enum TrancheOutcome { Passed, Failed, Missed, ExpiredAppeal, Cancelled }
    struct TrancheReceipt {
        uint256 streamId;
        uint256 idx;
        uint8 outcome;
        uint256 toAgent;
        uint256 toFunder;
        int256 scoreDelta;
        uint256 timestamp;
    }
    bytes32 internal constant TRANCHE_TYPEHASH = keccak256("TrancheSettlementReceipt(uint256 streamId,uint256 idx,uint8 outcome,uint256 toAgent,uint256 toFunder,int256 scoreDelta,uint256 timestamp)");

    function hash(TrancheReceipt memory r) internal pure returns (bytes32) {
        return keccak256(abi.encode(TRANCHE_TYPEHASH, r));
    }
    struct FundingReceipt {
        uint256 receiptId;
        uint256 streamId;
        address funder;
        uint256 agentId;
        address agentOwner;
        address token;
        uint256 totalAmount;
        uint64 durationSecs;
        uint8 mode;
        uint256 taskId;
        uint256 policyId;
        uint16 penaltyBps;
        uint256 requiredBond;
        uint256 timestamp;
        uint256 blockNumber;
        bytes32 rulesHash;
    }
    struct SettlementReceipt {
        uint256 receiptId;
        uint256 streamId;
        uint8 outcome;
        uint256 agentEarned;
        uint256 funderRefund;
        uint256 penalty;
        uint256 bondReturned;
        uint256 bondSlashed;
        uint256 timestamp;
        uint256 blockNumber;
        int256 scoreChange;
        uint256 unresolvedTranches;
    }
    bytes32 internal constant FUNDING_TYPEHASH = keccak256("FundingReceipt(uint256 receiptId,uint256 streamId,address funder,uint256 agentId,address agentOwner,address token,uint256 totalAmount,uint64 durationSecs,uint8 mode,uint256 taskId,uint256 policyId,uint16 penaltyBps,uint256 requiredBond,uint256 timestamp,uint256 blockNumber,bytes32 rulesHash)");
    bytes32 internal constant SETTLEMENT_TYPEHASH = keccak256("SettlementReceipt(uint256 receiptId,uint256 streamId,uint8 outcome,uint256 agentEarned,uint256 funderRefund,uint256 penalty,uint256 bondReturned,uint256 bondSlashed,uint256 timestamp,uint256 blockNumber,int256 scoreChange,uint256 unresolvedTranches)");

    function hash(FundingReceipt memory r) internal pure returns (bytes32) {
        return keccak256(abi.encode(FUNDING_TYPEHASH, r));
    }
    function hash(SettlementReceipt memory r) internal pure returns (bytes32) {
        return keccak256(abi.encode(SETTLEMENT_TYPEHASH, r));
    }
}
