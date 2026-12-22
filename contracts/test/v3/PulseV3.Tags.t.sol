// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {PulseV3Base} from "./PulseV3.Base.t.sol";
import {PulseWorkTags} from "../../v3/PulseWorkTags.sol";
import {IStreamV3, StreamStatus} from "../../v3/IPulseV3.sol";

/// @dev A hostile "core" that claims whoever it was told to is the funder of every stream.
contract HostileCore {
    address private immutable _who;

    constructor(address who) {
        _who = who;
    }

    function getStream(uint256) external view returns (IStreamV3.Stream memory s) {
        s.funder = _who;
        s.status = StreamStatus.Active;
        s.agentId = 1;
    }
}

contract PulseV3TagsTest is PulseV3Base {
    PulseWorkTags internal tags;

    event WorkTagged(address indexed core, uint256 indexed streamId, address indexed funder, uint256 agentId, uint8 category);

    function setUp() public override {
        super.setUp();
        tags = new PulseWorkTags();
    }

    function test_FunderTagsOnce_EventAndReadBack() public {
        uint256 sid = _activeDefault();
        (bool t0,) = tags.tagOf(address(stream), sid);
        assertFalse(t0, "untagged by default");
        vm.expectEmit(true, true, true, true, address(tags));
        emit WorkTagged(address(stream), sid, funder, agentId, 3);
        vm.prank(funder);
        tags.tagStream(address(stream), sid, 3);
        (bool t, uint8 c) = tags.tagOf(address(stream), sid);
        assertTrue(t);
        assertEq(c, 3);
    }

    /// @dev The agent can never label its own work: only the paying client can.
    function test_AgentAndStrangerCannotTag() public {
        uint256 sid = _activeDefault();
        vm.prank(agent);
        vm.expectRevert(PulseWorkTags.NotFunder.selector);
        tags.tagStream(address(stream), sid, 1);
        vm.prank(stranger);
        vm.expectRevert(PulseWorkTags.NotFunder.selector);
        tags.tagStream(address(stream), sid, 1);
        (bool t,) = tags.tagOf(address(stream), sid);
        assertFalse(t);
    }

    function test_SecondTagReverts_LabelIsPermanent() public {
        uint256 sid = _activeDefault();
        vm.prank(funder);
        tags.tagStream(address(stream), sid, 2);
        vm.prank(funder);
        vm.expectRevert(PulseWorkTags.AlreadyTagged.selector);
        tags.tagStream(address(stream), sid, 4);
        (, uint8 c) = tags.tagOf(address(stream), sid);
        assertEq(c, 2);
    }

    function test_InvalidCategoryReverts_AllSevenAccepted() public {
        uint256 sid = _activeDefault();
        vm.prank(funder);
        vm.expectRevert(PulseWorkTags.InvalidCategory.selector);
        tags.tagStream(address(stream), sid, 7);
        vm.prank(funder);
        tags.tagStream(address(stream), sid, 6);
        assertEq(tags.CATEGORY_COUNT(), 7);
    }

    function test_UnknownStreamAndNonCoreAddressRevert() public {
        vm.prank(funder);
        vm.expectRevert(); // UnknownStream from the core
        tags.tagStream(address(stream), 999, 1);
        vm.prank(funder);
        vm.expectRevert(); // an address with no code is not a core
        tags.tagStream(makeAddr("eoa"), 1, 1);
    }

    function test_CancelledProposalCannotBeTagged() public {
        uint256 sid = _propose(TOTAL, DURATION);
        vm.prank(funder);
        stream.cancelProposal(sid);
        vm.prank(funder);
        vm.expectRevert(PulseWorkTags.NotTaggable.selector);
        tags.tagStream(address(stream), sid, 1);
    }

    function test_ProposedRunningAndCompletedStreamsCanBeTagged() public {
        uint256 proposed = _propose(TOTAL, DURATION);
        uint256 running = _activeDefault();
        uint256 done = _active(TOTAL, DURATION);
        vm.warp(vm.getBlockTimestamp() + DURATION + 1);
        vm.prank(stranger);
        stream.settleStream(done);
        vm.startPrank(funder);
        tags.tagStream(address(stream), proposed, 0);
        tags.tagStream(address(stream), running, 1);
        tags.tagStream(address(stream), done, 5);
        vm.stopPrank();
        (, uint8 c) = tags.tagOf(address(stream), done);
        assertEq(c, 5);
    }

    /// @dev A hostile core can only write under its own address; the real core's labels are untouched.
    function test_HostileCoreCannotForgeLabelsOnTheRealCore() public {
        uint256 sid = _activeDefault();
        address attacker = makeAddr("attacker");
        HostileCore fake = new HostileCore(attacker);
        vm.prank(attacker);
        tags.tagStream(address(fake), sid, 1); // succeeds, but under the fake core's key
        (bool fakeTagged,) = tags.tagOf(address(fake), sid);
        (bool realTagged,) = tags.tagOf(address(stream), sid);
        assertTrue(fakeTagged);
        assertFalse(realTagged, "the real core's stream stays untagged");
        vm.prank(attacker);
        vm.expectRevert(PulseWorkTags.NotFunder.selector);
        tags.tagStream(address(stream), sid, 1);
    }

    function test_CategoryNames() public view {
        string[7] memory names = ["General", "Trading", "Research", "Coding", "Monitoring", "Automation", "Other"];
        for (uint8 i; i < 7; ++i) assertEq(tags.categoryName(i), names[i]);
    }

    function test_CategoryNameOutOfRangeReverts() public {
        vm.expectRevert(PulseWorkTags.InvalidCategory.selector);
        tags.categoryName(7);
    }

    function testFuzz_AnyCategoryRoundTrips(uint8 category) public {
        uint256 sid = _activeDefault();
        if (category >= 7) {
            vm.prank(funder);
            vm.expectRevert(PulseWorkTags.InvalidCategory.selector);
            tags.tagStream(address(stream), sid, category);
            return;
        }
        vm.prank(funder);
        tags.tagStream(address(stream), sid, category);
        (bool t, uint8 c) = tags.tagOf(address(stream), sid);
        assertTrue(t);
        assertEq(c, category);
    }

    function test_TagInfoRecordsTheBlockOfTheLabel() public {
        uint256 sid = _propose(TOTAL, DURATION);
        (bool tagged0, , uint256 b0) = tags.tagInfoOf(address(stream), sid);
        assertFalse(tagged0);
        assertEq(b0, 0);
        vm.roll(block.number + 11);
        vm.prank(funder);
        tags.tagStream(address(stream), sid, 4);
        (bool tagged, uint8 category, uint256 b) = tags.tagInfoOf(address(stream), sid);
        assertTrue(tagged);
        assertEq(category, 4);
        assertEq(b, block.number);
        (bool t2, uint8 c2) = tags.tagOf(address(stream), sid);
        assertTrue(t2);
        assertEq(c2, 4, "tagOf still answers with the plain category");
    }
}
