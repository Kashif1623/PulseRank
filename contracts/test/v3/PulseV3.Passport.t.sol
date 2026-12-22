// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {PulseV3Base} from "./PulseV3.Base.t.sol";
import {PulseWorkTags} from "../../v3/PulseWorkTags.sol";
import {PulsePassportViews} from "../../v3/PulsePassportViews.sol";
import {IPulseStreamReadV3, IStreamV3, StreamStatus} from "../../v3/IPulseV3.sol";

contract PulseV3PassportTest is PulseV3Base {
    PulseWorkTags internal tags;
    PulsePassportViews internal pv;
    uint256 internal constant BIGTOTAL = 10_000_000; // 10 USDC

    function setUp() public override {
        super.setUp();
        tags = new PulseWorkTags();
        pv = new PulsePassportViews(IPulseStreamReadV3(address(stream)), tags);
    }

    // ── helpers ──────────────────────────────────────────────────────────────

    function _page(uint256 end, uint256 n) internal view returns (PulsePassportViews.Page memory) {
        return pv.passportPage(agentId, end, n);
    }

    function _completeExternal(uint256 total, uint64 dur) internal returns (uint256 sid) {
        sid = _active(total, dur);
        vm.warp(vm.getBlockTimestamp() + dur + 1);
        vm.prank(stranger);
        stream.settleStream(sid);
    }

    // ── snapshot ─────────────────────────────────────────────────────────────

    function test_Snapshot_FreshAgentIsHonestlyEmpty() public view {
        PulsePassportViews.Snapshot memory s = pv.agentSnapshot(agentId);
        assertEq(s.chainId, block.chainid);
        assertEq(s.agentId, agentId);
        assertEq(s.owner, agent);
        assertEq(s.payout, agent);
        assertEq(s.name, bytes32("agentalpha"));
        assertEq(s.profileURI, "ipfs://alpha");
        assertTrue(s.active);
        assertGt(s.registeredAt, 0);
        assertEq(s.totalStreams, 0);
        assertFalse(s.scoreInitialized, "no work yet: the score module has not seen this agent");
        assertEq(s.score, 0);
        assertEq(s.stats.successfulStreams, 0);
        assertEq(s.asOfBlock, block.number);
    }

    function test_Snapshot_UnknownAgentReverts() public {
        vm.expectRevert();
        pv.agentSnapshot(999);
    }

    function test_Snapshot_ScoreAppearsAfterFirstActivation() public {
        _activeDefault();
        PulsePassportViews.Snapshot memory s = pv.agentSnapshot(agentId);
        assertTrue(s.scoreInitialized);
        assertEq(s.score, 400);
        assertEq(s.totalStreams, 1);
        assertEq(bytes(s.tier).length > 0, true);
    }

    // ── rows ─────────────────────────────────────────────────────────────────

    function test_Page_EmptyAndUnknownAgentGiveEmptyPages() public view {
        PulsePassportViews.Page memory p = _page(type(uint256).max, 50);
        assertEq(p.rows.length, 0);
        assertEq(p.totalStreams, 0);
        assertEq(p.nextEnd, 0);
        PulsePassportViews.Page memory q = pv.passportPage(12345, type(uint256).max, 50);
        assertEq(q.rows.length, 0);
    }

    function test_Page_EveryStatusAndOutcomeIsReportedRaw() public {
        uint256 completed = _completeExternal(TOTAL, DURATION);
        uint256 reclaimed = _active(TOTAL, LONG_DURATION);
        vm.warp(vm.getBlockTimestamp() + 100);
        vm.prank(funder);
        stream.triggerReclaim(reclaimed);
        uint256 cancelled = _propose(TOTAL, DURATION);
        vm.prank(funder);
        stream.cancelProposal(cancelled);
        uint256 running = _active(TOTAL, LONG_DURATION);
        uint256 proposed = _propose(TOTAL, DURATION);

        PulsePassportViews.Page memory p = _page(type(uint256).max, 50);
        assertEq(p.rows.length, 5);
        assertEq(p.totalStreams, 5);
        assertEq(p.nextEnd, 0);
        // newest first
        assertEq(p.rows[0].streamId, proposed);
        assertEq(p.rows[1].streamId, running);
        assertEq(p.rows[2].streamId, cancelled);
        assertEq(p.rows[3].streamId, reclaimed);
        assertEq(p.rows[4].streamId, completed);

        assertEq(p.rows[0].status, uint8(StreamStatus.Proposed));
        assertEq(p.rows[1].status, uint8(StreamStatus.Active));
        assertEq(p.rows[2].status, uint8(StreamStatus.Cancelled));
        assertEq(p.rows[3].status, uint8(StreamStatus.Reclaimed));
        assertEq(p.rows[4].status, uint8(StreamStatus.Completed));
        // only settled streams carry money and a settlement time
        assertEq(p.rows[0].settledAt, 0);
        assertEq(p.rows[1].agentEarnedNow, 0, "running: nothing settled");
        assertEq(p.rows[2].agentEarnedNow, 0, "cancelled: nothing earned");
        assertEq(p.rows[2].livenessRefund, 0, "cancelled is not a settlement of liveness money");
        assertEq(stream.settlementReceiptOf(cancelled).funderRefund, TOTAL);
        assertGt(p.rows[3].settledAt, 0);
        assertGt(p.rows[3].agentEarnedNow, 0);
        assertLt(p.rows[3].agentEarnedNow, TOTAL);
        assertFalse(p.rows[3].fullDuration, "reclaimed is never a full-duration completion");
        assertEq(p.rows[4].agentEarnedNow + p.rows[4].livenessRefund, TOTAL);
        assertTrue(p.rows[4].fullDuration);
        assertEq(p.rows[4].activeElapsedAtSettle, DURATION);
        for (uint256 i; i < 5; ++i) assertEq(p.rows[i].funder, funder);
    }

    /// @dev The row's money equals what the core actually credited to the agent: no number is invented.
    function test_Page_EarnedMatchesCreditedPayoutAndReceipt() public {
        uint256 sid = _completeExternal(BIGTOTAL, DURATION);
        PulsePassportViews.Page memory p = _page(type(uint256).max, 50);
        assertEq(p.rows[0].agentEarnedNow, _pend(agent));
        assertEq(p.rows[0].agentEarnedNow, stream.settlementReceiptOf(sid).agentEarned);
        assertEq(p.rows[0].livenessRefund, _pend(funder));
        assertEq(p.rows[0].outcome, stream.settlementReceiptOf(sid).outcome);
        assertEq(p.rows[0].durationSecs, DURATION);
        assertEq(p.rows[0].totalAmount, BIGTOTAL);
    }

    function test_Page_TaggedRowsCarryTheClientsCategory() public {
        uint256 a = _completeExternal(TOTAL, DURATION);
        uint256 b = _completeExternal(TOTAL, DURATION);
        vm.prank(funder);
        tags.tagStream(address(stream), a, 1); // Trading
        PulsePassportViews.Page memory p = _page(type(uint256).max, 50);
        assertEq(p.rows[1].streamId, a);
        assertTrue(p.rows[1].tagged);
        assertEq(p.rows[1].category, 1);
        assertEq(p.rows[0].streamId, b);
        assertFalse(p.rows[0].tagged, "untagged stays untagged: no guessed category");
    }

    // ── anti-fake: self-funded detection ─────────────────────────────────────

    function test_SelfFunded_OwnerFundingItselfIsFlagged() public {
        uint256 sid = _selfStream(TOTAL, DURATION);
        PulsePassportViews.Page memory p = _page(type(uint256).max, 50);
        assertEq(p.rows[0].streamId, sid);
        assertTrue(p.rows[0].selfFunded);
        assertEq(p.rows[0].status, uint8(StreamStatus.Active));
    }

    function test_SelfFunded_ExternalFunderIsNotFlagged() public {
        _completeExternal(TOTAL, DURATION);
        assertFalse(_page(type(uint256).max, 50).rows[0].selfFunded);
    }

    /// @dev The funder becomes the agent's operator AFTER the stream: the live check still catches it.
    function test_SelfFunded_OperatorAddedLaterIsFlagged() public {
        uint256 sid = _completeExternal(TOTAL, DURATION);
        assertFalse(stream.selfFunded(sid), "the core's stored flag missed it");
        assertFalse(_page(type(uint256).max, 50).rows[0].selfFunded);
        vm.prank(agent);
        registry.addOperator(agentId, funder);
        assertTrue(_page(type(uint256).max, 50).rows[0].selfFunded, "the passport re-checks live");
    }

    /// @dev The funder becomes the agent's payout address: also treated as self-funded.
    function test_SelfFunded_FunderAsPayoutAddressIsFlagged() public {
        _completeExternal(TOTAL, DURATION);
        assertFalse(_page(type(uint256).max, 50).rows[0].selfFunded);
        vm.prank(agent);
        registry.proposePayout(agentId, funder);
        vm.warp(vm.getBlockTimestamp() + PAYOUT_DELAY + 1);
        vm.prank(agent);
        registry.commitPayout(agentId);
        assertTrue(_page(type(uint256).max, 50).rows[0].selfFunded);
    }

    function test_SelfFunded_OperatorFundingItsOwnAgentIsFlagged() public {
        vm.prank(agent);
        registry.addOperator(agentId, operator);
        usdc.mint(operator, 10_000_000);
        vm.prank(operator);
        usdc.approve(address(stream), type(uint256).max);
        vm.prank(operator);
        stream.proposeStream(_p(TOTAL, DURATION));
        PulsePassportViews.Page memory p = _page(type(uint256).max, 50);
        assertEq(p.rows[0].funder, operator);
        assertTrue(p.rows[0].selfFunded);
    }

    // ── paging ───────────────────────────────────────────────────────────────

    function test_Paging_CoversEveryStreamExactlyOnce() public {
        for (uint256 i; i < 7; ++i) _propose(200_000, 600);
        uint256 end = type(uint256).max;
        uint256 seen;
        uint256 lastId = type(uint256).max;
        uint256 pages;
        do {
            PulsePassportViews.Page memory p = _page(end, 3);
            for (uint256 i; i < p.rows.length; ++i) {
                assertLt(p.rows[i].streamId, lastId, "strictly newest to oldest");
                lastId = p.rows[i].streamId;
                ++seen;
            }
            assertEq(p.totalStreams, 7);
            end = p.nextEnd;
            ++pages;
        } while (end != 0);
        assertEq(seen, 7);
        assertEq(pages, 3);
    }

    function test_Paging_RowCapIsFifty_AndSpamCannotHideOlderWork() public {
        uint256 first = _completeExternal(TOTAL, DURATION);
        for (uint256 i; i < 55; ++i) {
            uint256 sid = _propose(200_000, 600);
            vm.prank(funder);
            stream.cancelProposal(sid);
        }
        PulsePassportViews.Page memory p = _page(type(uint256).max, 500);
        assertEq(p.rows.length, 50, "rows are capped at 50 per call");
        assertEq(p.totalStreams, 56);
        assertEq(p.nextEnd, 6);
        PulsePassportViews.Page memory q = _page(p.nextEnd, 500);
        assertEq(q.rows.length, 6);
        assertEq(q.rows[5].streamId, first, "the old completed stream is still reachable");
        assertEq(q.rows[5].status, uint8(StreamStatus.Completed));
        assertEq(q.nextEnd, 0);
    }

    function test_Paging_EndBeyondCountIsClipped_ZeroScanIsEmpty() public {
        _propose(200_000, 600);
        assertEq(_page(1_000_000, 5).rows.length, 1);
        assertEq(_page(type(uint256).max, 0).rows.length, 0);
        assertEq(_page(type(uint256).max, 0).nextEnd, 1);
    }

    function test_Gas_FiftyRowsStayWellInsideViewLimits() public {
        for (uint256 i; i < 50; ++i) {
            uint256 sid = _propose(200_000, 600);
            vm.prank(funder);
            stream.cancelProposal(sid);
        }
        uint256 g = gasleft();
        PulsePassportViews.Page memory p = _page(type(uint256).max, 50);
        uint256 used = g - gasleft();
        assertEq(p.rows.length, 50);
        assertLt(used, 20_000_000, "a full page must fit comfortably in an eth_call");
    }

    // ── invariants ───────────────────────────────────────────────────────────

    /// @dev Reference count of verified work, recomputed from the rows, must equal what we created.
    function testFuzz_RowsMatchAReferenceTally(uint8 seed) public {
        uint256 n = 3 + (seed % 6);
        uint256 expectCompleted;
        uint256 expectEarned;
        uint256 expectSelf;
        for (uint256 i; i < n; ++i) {
            uint256 kind = (uint256(keccak256(abi.encode(seed, i)))) % 4;
            if (kind == 0) { // external, completed in full
                uint256 sid = _completeExternal(TOTAL, DURATION);
                ++expectCompleted;
                expectEarned += stream.settlementReceiptOf(sid).agentEarned;
            } else if (kind == 1) { // self-funded by the owner
                _selfStream(TOTAL, DURATION);
                ++expectSelf;
            } else if (kind == 2) { // cancelled proposal
                uint256 sid2 = _propose(200_000, 600);
                vm.prank(funder);
                stream.cancelProposal(sid2);
            } else { // running
                _active(TOTAL, LONG_DURATION);
            }
        }
        PulsePassportViews.Page memory p = _page(type(uint256).max, 50);
        assertEq(p.rows.length, n);
        uint256 gotCompleted;
        uint256 gotEarned;
        uint256 gotSelf;
        for (uint256 i; i < p.rows.length; ++i) {
            PulsePassportViews.Row memory r = p.rows[i];
            if (r.selfFunded) { ++gotSelf; continue; }
            if (r.status == uint8(StreamStatus.Completed)) { ++gotCompleted; gotEarned += r.agentEarnedNow; }
        }
        assertEq(gotCompleted, expectCompleted);
        assertEq(gotEarned, expectEarned);
        assertEq(gotSelf, expectSelf);
    }

    /// @dev The passport helpers must not change the core; its only growth is the reviewed payout fix, far under the limit.
    function test_CoreSizeUnchangedByTheHelpers() public view {
        assertLe(address(stream).code.length, 24_576);
        // 23,892 on main (8e1e718); +41 bytes for the review fix "a payout-address funder earns no score".
        assertLe(address(stream).code.length, 23_933, "PulseStreamV3 grew beyond the reviewed fix");
        assertLt(address(pv).code.length, 24_576);
        assertLt(address(tags).code.length, 24_576);
    }

    // ── review fixes ─────────────────────────────────────────────────────────

    /// @dev Completed does not mean delivered: an immediate early settlement is Completed but NOT full duration.
    function test_Row_EarlySettleIsCompletedButNotFullDuration() public {
        uint256 sid = _active(BIGTOTAL, LONG_DURATION);
        vm.warp(vm.getBlockTimestamp() + 100);
        vm.prank(funder);
        stream.settleStream(sid);
        PulsePassportViews.Row memory r = _page(type(uint256).max, 1).rows[0];
        assertEq(r.status, uint8(StreamStatus.Completed));
        assertFalse(r.fullDuration);
        assertEq(r.activeElapsedAtSettle, 100);
        assertLt(r.agentEarnedNow, BIGTOTAL / 1000, "almost all principal came back to the funder");
        assertGt(r.livenessRefund, BIGTOTAL - BIGTOTAL / 1000);
    }

    function test_Row_PausedTimeIsNotCountedAsActiveTime() public {
        uint256 sid = _active(BIGTOTAL, 1000);
        vm.warp(vm.getBlockTimestamp() + 200);
        vm.prank(funder);
        stream.pauseStream(sid);
        vm.warp(vm.getBlockTimestamp() + 5000);
        vm.prank(funder);
        stream.unpauseStream(sid);
        vm.warp(vm.getBlockTimestamp() + 800);
        vm.prank(stranger);
        stream.settleStream(sid);
        PulsePassportViews.Row memory r = _page(type(uint256).max, 1).rows[0];
        assertTrue(r.fullDuration);
        assertEq(r.activeElapsedAtSettle, 1000, "paused seconds are excluded, then capped at the duration");
    }

    function test_Snapshot_NamesTheScoreModuleItReads() public view {
        assertEq(pv.agentSnapshot(agentId).scoreModule, address(score));
    }

    function test_Constructor_RejectsZeroAndNonContractDependencies() public {
        vm.expectRevert(PulsePassportViews.ZeroAddress.selector);
        new PulsePassportViews(IPulseStreamReadV3(address(0)), tags);
        vm.expectRevert(PulsePassportViews.ZeroAddress.selector);
        new PulsePassportViews(IPulseStreamReadV3(address(stream)), PulseWorkTags(address(0)));
        vm.expectRevert(PulsePassportViews.NotAContract.selector);
        new PulsePassportViews(IPulseStreamReadV3(makeAddr("eoa")), tags);
        vm.expectRevert(PulsePassportViews.NotAContract.selector);
        new PulsePassportViews(IPulseStreamReadV3(address(stream)), PulseWorkTags(makeAddr("eoa2")));
    }

    /// @dev A reader can find every transaction with a one-block log query: the row names the exact blocks.
    function test_Row_NamesTheExactBlocksOfItsReceiptsAndTag() public {
        vm.warp(vm.getBlockTimestamp() + 7);
        vm.roll(block.number + 5);
        uint256 sid = _active(BIGTOTAL, DURATION);
        vm.roll(block.number + 40);
        vm.warp(vm.getBlockTimestamp() + DURATION + 1);
        vm.prank(stranger);
        stream.settleStream(sid);
        vm.roll(block.number + 3);
        vm.prank(funder);
        tags.tagStream(address(stream), sid, 3);
        PulsePassportViews.Row memory r = _page(type(uint256).max, 1).rows[0];
        assertEq(r.proposedBlock, stream.fundingReceiptOf(sid).blockNumber);
        assertEq(r.settledBlock, stream.settlementReceiptOf(sid).blockNumber);
        assertEq(r.taggedBlock, block.number);
        assertGt(r.settledBlock, r.proposedBlock);
        assertGt(r.taggedBlock, 0);
    }

    function test_Row_UntaggedAndUnsettledRowsHaveNoInventedBlocks() public {
        uint256 sid = _active(BIGTOTAL, LONG_DURATION);
        PulsePassportViews.Row memory r = _page(type(uint256).max, 1).rows[0];
        assertEq(r.proposedBlock, stream.fundingReceiptOf(sid).blockNumber);
        assertGt(r.proposedBlock, 0);
        assertEq(r.settledBlock, 0);
        assertEq(r.taggedBlock, 0);
        assertFalse(r.tagged);
    }
}
