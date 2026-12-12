// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {
    PulseV3Base, PulseStreamV3, PulseReceipts, IStreamV3, StreamStatus, MilestoneInput
} from "./PulseV3.Base.t.sol";

/// @dev Funding + settlement receipts: events, stored structs, stored hashes, independent EIP-712 recomputation.
contract PulseV3ReceiptsTest is PulseV3Base {
    bytes32 internal constant DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 internal constant FUNDING_TH = keccak256(
        "FundingReceipt(uint256 receiptId,uint256 streamId,address funder,uint256 agentId,address agentOwner,address token,uint256 totalAmount,uint64 durationSecs,uint8 mode,uint256 taskId,uint256 policyId,uint16 penaltyBps,uint256 requiredBond,uint256 timestamp,uint256 blockNumber,bytes32 rulesHash)"
    );
    bytes32 internal constant SETTLE_TH = keccak256(
        "SettlementReceipt(uint256 receiptId,uint256 streamId,uint8 outcome,uint256 agentEarned,uint256 funderRefund,uint256 penalty,uint256 bondReturned,uint256 bondSlashed,uint256 timestamp,uint256 blockNumber,int256 scoreChange,uint256 unresolvedTranches)"
    );

    // ── independent recomputation (does not use the library under test) ──────

    function _domain() internal view returns (bytes32) {
        return keccak256(
            abi.encode(DOMAIN_TYPEHASH, keccak256("PulseRank Receipt"), keccak256("1"), block.chainid, address(stream))
        );
    }

    function _fundingDigest(PulseReceipts.FundingReceipt memory r) internal view returns (bytes32) {
        bytes32 sh = keccak256(
            abi.encode(
                FUNDING_TH, r.receiptId, r.streamId, r.funder, r.agentId, r.agentOwner, r.token, r.totalAmount,
                r.durationSecs, r.mode, r.taskId, r.policyId, r.penaltyBps, r.requiredBond, r.timestamp,
                r.blockNumber, r.rulesHash
            )
        );
        return keccak256(abi.encodePacked(hex"1901", _domain(), sh));
    }

    function _settleDigest(PulseReceipts.SettlementReceipt memory r) internal view returns (bytes32) {
        bytes32 sh = keccak256(
            abi.encode(
                SETTLE_TH, r.receiptId, r.streamId, r.outcome, r.agentEarned, r.funderRefund, r.penalty,
                r.bondReturned, r.bondSlashed, r.timestamp, r.blockNumber, r.scoreChange, r.unresolvedTranches
            )
        );
        return keccak256(abi.encodePacked(hex"1901", _domain(), sh));
    }

    function _rules(IStreamV3.Stream memory s) internal pure returns (bytes32) {
        return keccak256(
            abi.encode(
                s.policyId, s.penaltyBps, s.keeperBountyBps, s.keeperFixedFee, s.agentBond, s.heartbeatInterval,
                s.gracePeriod, s.scoreModule, s.taskModule, s.disputeModule, s.receiptModule, s.scoreVersion,
                s.taskVersion, s.disputeVersion, s.receiptVersion, s.treasury
            )
        );
    }

    // ── funding receipt ──────────────────────────────────────────────────────

    function test_Funding_EmitsEventAtProposal() public {
        uint256 t = block.timestamp;
        vm.expectEmit(true, false, false, true, address(stream));
        emit PulseStreamV3.StreamFundingReceipt(1, funder, agentId, agent, address(usdc), TOTAL, DURATION, MODE, 0, 1, 0, 0, t);
        _propose(TOTAL, DURATION);
    }

    function test_Funding_StoredFieldsMatchTheStream() public {
        uint256 t = block.timestamp;
        uint256 bn = block.number;
        uint256 sid = _propose(TOTAL, DURATION);
        PulseReceipts.FundingReceipt memory r = stream.fundingReceiptOf(sid);
        assertEq(r.receiptId, sid);
        assertEq(r.streamId, sid);
        assertEq(r.funder, funder);
        assertEq(r.agentId, agentId);
        assertEq(r.agentOwner, agent);
        assertEq(r.token, address(usdc));
        assertEq(r.totalAmount, TOTAL);
        assertEq(r.durationSecs, DURATION);
        assertEq(r.mode, MODE);
        assertEq(r.taskId, 0);
        assertEq(r.policyId, 1);
        assertEq(r.penaltyBps, 0);
        assertEq(r.requiredBond, 0);
        assertEq(r.timestamp, t);
        assertEq(r.blockNumber, bn);
        assertEq(r.rulesHash, _rules(_st(sid)));
    }

    function test_Funding_StoredHashEqualsIndependentEip712Digest() public {
        uint256 sid = _propose(TOTAL, DURATION);
        PulseReceipts.FundingReceipt memory r = stream.fundingReceiptOf(sid);
        bytes32 d = _fundingDigest(r);
        assertEq(stream.fundingReceiptHash(sid), d);
        assertEq(stream.receiptDigest(r), d);
        PulseReceipts.FundingReceipt memory alias_ = stream.receiptOf(sid);
        assertEq(alias_.rulesHash, r.rulesHash);
        assertEq(alias_.timestamp, r.timestamp);
        assertEq(alias_.streamId, r.streamId);
    }

    function test_Funding_DigestChangesWhenAnyFieldChanges() public {
        uint256 sid = _propose(TOTAL, DURATION);
        PulseReceipts.FundingReceipt memory r = stream.fundingReceiptOf(sid);
        bytes32 base = stream.receiptDigest(r);
        r.totalAmount += 1;
        assertTrue(stream.receiptDigest(r) != base);
        r.totalAmount -= 1;
        r.funder = stranger;
        assertTrue(stream.receiptDigest(r) != base);
        r.funder = funder;
        r.rulesHash = bytes32(uint256(1));
        assertTrue(stream.receiptDigest(r) != base);
        r.rulesHash = stream.fundingReceiptOf(sid).rulesHash;
        assertEq(stream.receiptDigest(r), base);
    }

    function test_Funding_DigestIsBoundToChainId() public {
        uint256 sid = _propose(TOTAL, DURATION);
        PulseReceipts.FundingReceipt memory r = stream.fundingReceiptOf(sid);
        bytes32 here = stream.receiptDigest(r);
        vm.chainId(999);
        assertTrue(stream.receiptDigest(r) != here);
        assertEq(stream.receiptDigest(r), _fundingDigest(r));
    }

    function test_Funding_Eip712DomainReportsTheStream() public view {
        (bytes1 f, string memory n, string memory v, uint256 c, address vc, bytes32 salt, uint256[] memory ext) =
            stream.eip712Domain();
        assertEq(f, bytes1(0x0f));
        assertEq(n, "PulseRank Receipt");
        assertEq(v, "1");
        assertEq(c, block.chainid);
        assertEq(vc, address(stream));
        assertEq(salt, bytes32(0));
        assertEq(ext.length, 0);
        assertEq(stream.streamViews().domainSeparator(), _domain());
    }

    function test_Funding_ImmutableAcrossLifecycle() public {
        uint256 sid = _propose(TOTAL, DURATION);
        bytes32 h = stream.fundingReceiptHash(sid);
        vm.prank(agent);
        stream.acceptStream(sid);
        assertEq(stream.fundingReceiptHash(sid), h);
        skip(DURATION);
        vm.prank(funder);
        stream.settleStream(sid);
        assertEq(stream.fundingReceiptHash(sid), h);
        assertEq(stream.fundingReceiptOf(sid).requiredBond, 0);
    }

    function test_Funding_RulesHashFollowsPolicyAndModuleSnapshot() public {
        uint256 s1 = _propose(TOTAL, DURATION);
        _setPolicy(_newPolicy(500, 3000, 20_000, 1_000_000, 0));
        uint256 s2 = _propose(TOTAL, DURATION);
        PulseReceipts.FundingReceipt memory r1 = stream.fundingReceiptOf(s1);
        PulseReceipts.FundingReceipt memory r2 = stream.fundingReceiptOf(s2);
        assertEq(r1.policyId, 1);
        assertEq(r2.policyId, 2);
        assertEq(r2.penaltyBps, 500);
        assertEq(r2.requiredBond, 1_000_000);
        assertTrue(r1.rulesHash != r2.rulesHash);
        assertEq(r2.rulesHash, _rules(_st(s2)));
        // the first receipt is untouched by the later policy
        assertEq(r1.rulesHash, _rules(_st(s1)));
        assertEq(stream.fundingReceiptHash(s1), _fundingDigest(r1));
        assertEq(stream.fundingReceiptHash(s2), _fundingDigest(r2));
    }

    function test_Funding_TaskStreamCarriesTaskId() public {
        (uint256 sid, uint256 tid) = _proposeTask(4000, 10_000_000, 2 days, funder, false, _ms2());
        PulseReceipts.FundingReceipt memory r = stream.fundingReceiptOf(sid);
        assertEq(r.taskId, tid);
        assertEq(r.totalAmount, 10_000_000);
        assertEq(stream.fundingReceiptHash(sid), _fundingDigest(r));
    }

    function test_Funding_SelfStreamHasReceiptAtProposal() public {
        uint256 sid = _selfStream(TOTAL, DURATION);
        PulseReceipts.FundingReceipt memory r = stream.fundingReceiptOf(sid);
        assertEq(r.funder, agent);
        assertEq(r.agentOwner, agent);
        assertEq(stream.fundingReceiptHash(sid), _fundingDigest(r));
    }

    function test_Funding_UnknownStreamReverts() public {
        vm.expectRevert(abi.encodeWithSelector(PulseStreamV3.UnknownStream.selector, 9));
        stream.fundingReceiptOf(9);
        vm.expectRevert(abi.encodeWithSelector(PulseStreamV3.UnknownStream.selector, 9));
        stream.settlementReceiptOf(9);
    }

    // ── settlement receipt ───────────────────────────────────────────────────

    function test_Settlement_EmptyUntilTheStreamEnds() public {
        uint256 sid = _activeDefault();
        PulseReceipts.SettlementReceipt memory r = stream.settlementReceiptOf(sid);
        assertEq(r.timestamp, 0);
        assertEq(stream.settlementReceiptHash(sid), bytes32(0));
    }

    function test_Settlement_CancelledProposalStoresACancelledSettlementReceipt() public {
        uint256 sid = _propose(TOTAL, DURATION);
        uint256 t = block.timestamp;
        vm.expectEmit(true, false, false, true, address(stream));
        emit PulseStreamV3.StreamSettlementReceipt(sid, uint8(StreamStatus.Cancelled), 0, TOTAL, 0, 0, 0, t);
        vm.prank(funder);
        stream.cancelProposal(sid);
        PulseReceipts.SettlementReceipt memory r = stream.settlementReceiptOf(sid);
        assertEq(r.receiptId, sid);
        assertEq(r.streamId, sid);
        assertEq(r.outcome, uint8(StreamStatus.Cancelled));
        assertEq(r.agentEarned, 0);
        assertEq(r.funderRefund, TOTAL);
        assertEq(r.penalty, 0);
        assertEq(r.bondReturned, 0);
        assertEq(r.bondSlashed, 0);
        assertEq(r.timestamp, t);
        assertEq(r.scoreChange, 0);
        assertEq(r.unresolvedTranches, 0);
        assertTrue(stream.settlementReceiptHash(sid) != bytes32(0));
        assertEq(stream.settlementReceiptHash(sid), _settleDigest(r));
    }

    function test_Settlement_CompletedHalfway_EmitsAndStores() public {
        uint256 sid = _activeDefault();
        uint256 start = _st(sid).startTime;
        vm.warp(start + DURATION / 2);
        uint256 e = _earned(TOTAL, DURATION, DURATION / 2);
        vm.expectEmit(true, false, false, true, address(stream));
        emit PulseStreamV3.StreamSettlementReceipt(sid, uint8(StreamStatus.Completed), e, TOTAL - e, 0, 0, 0, start + DURATION / 2);
        vm.prank(funder);
        stream.settleStream(sid);

        PulseReceipts.SettlementReceipt memory r = stream.settlementReceiptOf(sid);
        assertEq(r.receiptId, sid);
        assertEq(r.streamId, sid);
        assertEq(r.outcome, uint8(StreamStatus.Completed));
        assertEq(r.agentEarned, e);
        assertEq(r.funderRefund, TOTAL - e);
        assertEq(r.penalty, 0);
        assertEq(r.bondReturned, 0);
        assertEq(r.bondSlashed, 0);
        assertEq(r.timestamp, start + DURATION / 2);
        assertEq(r.scoreChange, 0);
        assertEq(r.unresolvedTranches, 0);
        assertEq(stream.settlementReceiptHash(sid), _settleDigest(r));
        assertEq(stream.receiptDigest(r), _settleDigest(r));
        // the receipt agrees with what the parties can actually claim
        assertEq(r.agentEarned, _pend(agent));
        assertEq(r.funderRefund, _pend(funder));
    }

    function test_Settlement_FullDuration_RecordsPositiveScoreChange() public {
        uint256 sid = _activeDefault();
        skip(DURATION);
        vm.prank(agent);
        stream.settleStream(sid);
        PulseReceipts.SettlementReceipt memory r = stream.settlementReceiptOf(sid);
        assertEq(r.scoreChange, 25);
        assertEq(stream.settlementReceiptHash(sid), _settleDigest(r));
    }

    function test_Settlement_Reclaimed_NoPenaltyNoScoreChange() public {
        uint256 sid = _activeDefault();
        skip(1000);
        vm.prank(funder);
        stream.triggerReclaim(sid);
        PulseReceipts.SettlementReceipt memory r = stream.settlementReceiptOf(sid);
        assertEq(r.outcome, uint8(StreamStatus.Reclaimed));
        assertEq(r.agentEarned + r.funderRefund, TOTAL);
        assertEq(r.penalty, 0);
        assertEq(r.scoreChange, 0);
        assertEq(stream.settlementReceiptHash(sid), _settleDigest(r));
    }

    function test_Settlement_TimedOut_PenaltyBondAndScoreChange() public {
        _setPolicy(_newPolicy(500, 4000, 0, 1_000_000, 0));
        uint256 sid = _active(10_000_000, 7 days);
        _warpTimeout(sid);
        uint256 e = _earned(10_000_000, 7 days, TIMEOUT_DELTA);
        uint256 unearned = 10_000_000 - e;
        uint256 penalty = (unearned * 500) / 10_000;
        uint256 bounty = (penalty * 4000) / 10_000;
        vm.prank(keeper);
        stream.cancelTimedOutStream(sid);

        PulseReceipts.SettlementReceipt memory r = stream.settlementReceiptOf(sid);
        assertEq(r.outcome, uint8(StreamStatus.Reclaimed));
        assertEq(r.agentEarned, e);
        assertEq(r.penalty, penalty);
        assertEq(r.bondSlashed, penalty); // penalty < bond: paid entirely from the bond
        assertEq(r.bondReturned, 1_000_000 - penalty);
        assertEq(r.funderRefund, unearned + (penalty - bounty)); // no treasury: remainder folds to the funder
        assertEq(r.scoreChange, -100);
        assertEq(stream.settlementReceiptHash(sid), _settleDigest(r));
    }

    function test_Settlement_TimeoutEmitsTheReceiptEvent() public {
        _setPolicy(_newPolicy(500, 4000, 0, 1_000_000, 0));
        uint256 sid = _active(10_000_000, 7 days);
        _warpTimeout(sid);
        uint256 at = _st(sid).lastHeartbeat + HB_INTERVAL + GRACE + 1;
        uint256 e = _earned(10_000_000, 7 days, TIMEOUT_DELTA);
        uint256 penalty = (((10_000_000 - e) * 500) / 10_000);
        uint256 bounty = (penalty * 4000) / 10_000;
        vm.expectEmit(true, false, false, true, address(stream));
        emit PulseStreamV3.StreamSettlementReceipt(
            sid, uint8(StreamStatus.Reclaimed), e, (10_000_000 - e) + (penalty - bounty), penalty,
            1_000_000 - penalty, penalty, at
        );
        vm.prank(keeper);
        stream.cancelTimedOutStream(sid);
    }

    function test_Settlement_PointInTime_UnresolvedMilestonesStayOutOfTheReceipt() public {
        (uint256 sid, uint256 tid) = _activeTask(funder, false);
        skip(1000);
        vm.prank(funder);
        stream.settleStream(sid);
        PulseReceipts.SettlementReceipt memory r = stream.settlementReceiptOf(sid);
        // 40% liveness (4e6) settles; 60% (6e6) of milestone tranches is still unresolved
        assertEq(r.unresolvedTranches, 6_000_000);
        assertEq(r.agentEarned + r.funderRefund, 4_000_000);
        bytes32 h = stream.settlementReceiptHash(sid);
        // later milestone resolution moves the tranches but never rewrites the receipt
        vm.warp(block.timestamp + 5 days);
        task.finalizeMissed(tid, 0);
        task.finalizeMissed(tid, 1);
        assertEq(stream.settlementReceiptHash(sid), h);
        assertEq(stream.settlementReceiptOf(sid).unresolvedTranches, 6_000_000);
        assertEq(stream.totalUnresolvedTranches(), 0);
        assertEq(_pend(funder), r.funderRefund + 6_000_000);
    }

    function testFuzz_Settlement_ReceiptAlwaysBalances(uint256 total, uint256 elapsed) public {
        total = bound(total, 200_000, 500_000_000);
        elapsed = bound(elapsed, 0, 2 * uint256(DURATION));
        uint256 sid = _active(total, DURATION);
        skip(elapsed);
        vm.prank(funder);
        stream.settleStream(sid);
        PulseReceipts.SettlementReceipt memory r = stream.settlementReceiptOf(sid);
        assertEq(r.agentEarned + r.funderRefund, total);
        assertEq(r.agentEarned, _pend(agent));
        assertEq(r.funderRefund, _pend(funder));
        assertEq(stream.settlementReceiptHash(sid), _settleDigest(r));
    }
}
