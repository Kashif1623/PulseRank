// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {ReceiptTestBase} from "./PulseRecords.Base.t.sol";
import {PulseReceiptRegistry} from "../../records/PulseReceiptRegistry.sol";

contract PulseReceiptPaginationTest is ReceiptTestBase {
    uint256 internal constant TOTAL = 120;

    function setUp() public override {
        super.setUp();
        for (uint256 i; i < TOTAL; ++i) {
            _submitOk(bytes32(i + 1), bytes32(i + 1));
        }
        // a second agent with its own, separate history
        for (uint256 j; j < 3; ++j) {
            PulseReceiptRegistry.Receipt memory r = _receipt(bytes32(j + 1000), bytes32(j + 1000));
            r.agent = bob;
            _submitAs(relayer, r, _sign(issuerKey, r));
        }
    }

    function _expectedLen(uint256 offset, uint256 limit) internal pure returns (uint256) {
        if (offset >= TOTAL || limit == 0) return 0;
        uint256 l = limit > 100 ? 100 : limit;
        uint256 rem = TOTAL - offset;
        return l > rem ? rem : l;
    }

    function _check(uint256 offset, uint256 limit) internal view {
        PulseReceiptRegistry.Entry[] memory list = reg.getEntries(agent, offset, limit);
        assertEq(list.length, _expectedLen(offset, limit));
        for (uint256 i; i < list.length; ++i) {
            assertEq(list[i].receiptHash, bytes32(offset + i + 1));
            assertEq(list[i].issuer, issuer);
        }
    }

    function test_CountsPerAgent() public view {
        assertEq(reg.entryCount(agent), TOTAL);
        assertEq(reg.entryCount(bob), 3);
        assertEq(reg.entryCount(carol), 0);
    }

    function test_FirstPageAscendingOrder() public view {
        _check(0, 5);
    }

    function test_MiddlePage() public view {
        _check(50, 10);
    }

    function test_LimitCappedAt100() public view {
        assertEq(reg.MAX_PAGE_SIZE(), 100);
        _check(0, 101);
        _check(0, 1000);
        _check(0, type(uint256).max);
        _check(10, type(uint256).max);
        assertEq(reg.getEntries(agent, 0, 100).length, 100);
        assertEq(reg.getEntries(agent, 0, 101).length, 100);
    }

    function test_LastPartialPage() public view {
        _check(100, 100);
        assertEq(reg.getEntries(agent, 100, 100).length, 20);
        assertEq(reg.getEntries(agent, 119, 5).length, 1);
    }

    function test_OffsetAtOrBeyondTotalReturnsEmpty() public view {
        assertEq(reg.getEntries(agent, TOTAL, 10).length, 0);
        assertEq(reg.getEntries(agent, TOTAL + 1, 10).length, 0);
        assertEq(reg.getEntries(agent, type(uint256).max, 10).length, 0);
        assertEq(reg.getEntries(agent, type(uint256).max, type(uint256).max).length, 0);
    }

    function test_ZeroLimitReturnsEmpty() public view {
        assertEq(reg.getEntries(agent, 0, 0).length, 0);
        assertEq(reg.getEntries(agent, 50, 0).length, 0);
    }

    function test_UnknownAgentReturnsEmpty() public view {
        assertEq(reg.getEntries(carol, 0, 10).length, 0);
    }

    function test_AgentsAreIsolated() public view {
        PulseReceiptRegistry.Entry[] memory list = reg.getEntries(bob, 0, 100);
        assertEq(list.length, 3);
        assertEq(list[0].receiptHash, bytes32(uint256(1000)));
        assertEq(list[2].receiptHash, bytes32(uint256(1002)));
    }

    function test_PagesConcatenateToEntryAt() public view {
        uint256 seen;
        for (uint256 off; off < TOTAL; off += 37) {
            PulseReceiptRegistry.Entry[] memory page = reg.getEntries(agent, off, 37);
            for (uint256 i; i < page.length; ++i) {
                PulseReceiptRegistry.Entry memory e = reg.entryAt(agent, off + i);
                assertEq(page[i].receiptHash, e.receiptHash);
                assertEq(page[i].submittedAt, e.submittedAt);
                ++seen;
            }
        }
        assertEq(seen, TOTAL);
    }

    function test_EntryAtBoundary() public {
        assertEq(reg.entryAt(agent, TOTAL - 1).receiptHash, bytes32(TOTAL));
        vm.expectRevert(PulseReceiptRegistry.EntryOutOfBounds.selector);
        reg.entryAt(agent, TOTAL);
    }

    function testFuzz_Pagination(uint256 offset, uint256 limit) public view {
        // mix tiny, in-range and huge values
        if (offset % 3 == 0) offset = bound(offset, 0, TOTAL + 5);
        if (limit % 3 == 0) limit = bound(limit, 0, 130);
        _check(offset, limit);
    }
}
