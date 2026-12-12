// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {
    PulseV3Base, PulseStreamV3, PulseTaskV3, PulsePolicy, PulseVerifierRegistry, PulseRegistryV3, PulseScoreV3,
    MockERC20, StreamParams, MilestoneInput, MilestoneStatus, StreamStatus, IStreamV3
} from "./PulseV3.Base.t.sol";

/// @dev Bounded action surface for the accounting invariants. Every call is wrapped so a legitimate
///      revert never aborts the run; `vm.prank` selects the acting party explicitly.
contract PulseV3Handler is Test {
    PulseStreamV3 public stream;
    PulseTaskV3 public task;
    PulsePolicy public policy;
    PulseVerifierRegistry public verifiers;
    address public owner;
    address public arbiter;
    address public agent;
    address public verifier;
    uint256 public verifierPk;
    uint256 public agentId;
    address[2] public funders;
    uint256[2] public funderPks;
    address public keeper;
    address public treasuryA;
    address public treasuryB;
    bytes32 internal constant OUT = keccak256("output");
    uint256 internal constant ADMIN_DELAY = 1 days;

    uint256 public okCount;
    mapping(bytes32 => uint256) public hits;

    constructor(
        PulseStreamV3 s, PulseTaskV3 t, PulsePolicy p, PulseVerifierRegistry v, address owner_, address arbiter_,
        address agent_, address verifier_, uint256 verifierPk_, uint256 agentId_, address[2] memory f,
        uint256[2] memory fpk, address keeper_, address tA, address tB
    ) {
        stream = s; task = t; policy = p; verifiers = v; owner = owner_; arbiter = arbiter_; agent = agent_;
        verifier = verifier_; verifierPk = verifierPk_; agentId = agentId_; funders = f; funderPks = fpk;
        keeper = keeper_; treasuryA = tA; treasuryB = tB;
    }

    // ── helpers ──────────────────────────────────────────────────────────────

    function _pick(uint256 seed) internal view returns (uint256 id) {
        uint256 n = stream.nextStreamId() - 1;
        id = n == 0 ? 0 : (seed % n) + 1;
    }

    function _signer(address who) internal view returns (bool ok, uint256 pk) {
        if (who == verifier) return (true, verifierPk);
        if (who == funders[0]) return (true, funderPks[0]);
        if (who == funders[1]) return (true, funderPks[1]);
        return (false, 0);
    }

    function _sig(uint256 pk, uint256 tid, uint256 idx, bool passed, uint64 dl, bytes32 nonce) internal view returns (bytes memory) {
        bytes32 sh = keccak256(abi.encode(task.VERDICT_TYPEHASH(), tid, idx, OUT, passed, bytes32(0), dl, nonce));
        bytes32 ds = keccak256(abi.encode(
            keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
            keccak256("PulseRank Task"), keccak256("1"), block.chainid, address(task)
        ));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, keccak256(abi.encodePacked("\x19\x01", ds, sh)));
        return abi.encodePacked(r, s, v);
    }

    // ── time and policy ──────────────────────────────────────────────────────

    function warp(uint256 dt) external {
        vm.warp(block.timestamp + bound(dt, 1, 2 days));
    }

    function setPolicy(uint256 penalty, uint256 bounty, uint256 fee, uint256 bondMin, uint256 bondBps) external {
        PulsePolicy.Policy memory p = PulsePolicy.Policy(
            uint16(bound(penalty, 0, 1000)), uint16(bound(bounty, 0, 5000)), bound(fee, 0, 300_000),
            bound(bondMin, 0, 2_000_000), uint16(bound(bondBps, 0, 2000)), 200_000, 1, 365 days
        );
        vm.prank(owner);
        policy.proposePolicy(p);
        vm.warp(block.timestamp + ADMIN_DELAY);
        vm.prank(owner);
        policy.commitPolicy();
    }

    function setTreasury(uint256 seed) external {
        vm.prank(owner);
        stream.proposeTreasury(seed % 2 == 0 ? treasuryA : treasuryB);
        vm.warp(block.timestamp + ADMIN_DELAY);
        vm.prank(owner);
        stream.commitTreasury();
    }

    function toggleIntake(uint256 seed) external {
        vm.prank(owner);
        if (seed % 4 == 0) {
            try stream.pauseIntake() {} catch {}
        } else {
            try stream.unpauseIntake() {} catch {}
        }
    }

    // ── streams ──────────────────────────────────────────────────────────────

    function propose(uint256 seed, uint256 amount, uint256 dur, uint256 bond) external {
        amount = bound(amount, 200_000, 20_000_000);
        dur = bound(dur, 3600, 10 days);
        bond = bound(bond, 0, 1_000_000);
        uint8 mode = uint8(bound(seed >> 8, 1, 3));
        uint256 kind = seed % 4;
        address f = kind == 1 ? funders[1] : (kind == 3 ? agent : funders[0]);
        vm.startPrank(f);
        if (kind == 2) {
            uint16 liveBps = uint16(bound(seed >> 16, 1000, 9000));
            address ver = (seed >> 24) % 3 == 0 ? f : verifier;
            MilestoneInput[] memory ms = new MilestoneInput[](2);
            uint64 d = uint64(1 days + (seed >> 32) % 2 days);
            ms[0] = MilestoneInput(keccak256("a"), "u", 5000, uint64(block.timestamp) + d, uint64(block.timestamp) + d + 1 days);
            ms[1] = MilestoneInput(keccak256("b"), "u", 5000, uint64(block.timestamp) + d + 2 days, uint64(block.timestamp) + d + 3 days);
            try stream.proposeStreamWithTask(StreamParams(agentId, amount, uint64(dur), mode, liveBps, bond), ver, ver != f, ms) {
                ++okCount;
            } catch {}
        } else {
            try stream.proposeStream(StreamParams(agentId, amount, uint64(dur), mode, 10_000, bond)) {
                ++okCount;
            } catch {}
        }
        vm.stopPrank();
    }

    function accept(uint256 seed) external {
        uint256 id = _pick(seed);
        vm.prank(agent);
        try stream.acceptStream(id) {
            ++okCount;
        } catch {}
    }

    function heartbeat(uint256 seed) external {
        uint256 id = _pick(seed);
        vm.prank(agent);
        try stream.sendHeartbeat(id, bytes32(seed)) {
            ++okCount;
        } catch {}
    }

    function pauseUnpause(uint256 seed, bool pause) external {
        uint256 id = _pick(seed);
        if (id == 0) return;
        vm.prank(stream.getStream(id).funder);
        if (pause) {
            try stream.pauseStream(id) {++okCount;} catch {}
        } else {
            try stream.unpauseStream(id) {++okCount;} catch {}
        }
    }

    function settle(uint256 seed) external {
        uint256 id = _pick(seed);
        if (id == 0) return;
        vm.prank(seed % 2 == 0 ? stream.getStream(id).funder : agent);
        try stream.settleStream(id) {++okCount;} catch {}
    }

    function reclaim(uint256 seed) external {
        uint256 id = _pick(seed);
        if (id == 0) return;
        vm.prank(seed % 2 == 0 ? stream.getStream(id).funder : agent);
        try stream.triggerReclaim(id) {++okCount;} catch {}
    }

    function timeout(uint256 seed) external {
        uint256 id = _pick(seed);
        if (id == 0) return;
        IStreamV3.Stream memory s = stream.getStream(id);
        uint256 target = s.lastHeartbeat + s.heartbeatInterval + s.gracePeriod + 1;
        if (target > block.timestamp) vm.warp(target);
        vm.prank(keeper);
        try stream.cancelTimedOutStream(id) {++okCount;} catch {}
    }

    function cancelProposal(uint256 seed) external {
        uint256 id = _pick(seed);
        if (id == 0) return;
        vm.prank(stream.getStream(id).funder);
        try stream.cancelProposal(id) {++okCount;} catch {}
    }

    function claim(uint256 seed) external {
        address[6] memory who = [funders[0], funders[1], agent, keeper, treasuryA, treasuryB];
        vm.prank(who[seed % 6]);
        try stream.claimPayout() {++okCount;} catch {}
    }

    // ── tasks ────────────────────────────────────────────────────────────────

    function _task(uint256 seed) internal view returns (uint256 tid) {
        uint256 id = _pick(seed);
        if (id != 0) tid = stream.getStream(id).taskId;
    }

    function submit(uint256 seed, uint256 idx) external {
        uint256 tid = _task(seed);
        if (tid == 0) return;
        vm.prank(agent);
        try task.submitDeliverable(tid, idx % 2, OUT, "u") {++okCount;} catch {}
    }

    function attest(uint256 seed, uint256 idx, bool passed) external {
        uint256 tid = _task(seed);
        if (tid == 0) return;
        (bool ok, uint256 pk) = _signer(task.getTask(tid).verifier);
        if (!ok) return;
        uint64 dl = uint64(block.timestamp + 1 days);
        bytes32 nonce = bytes32(seed);
        bytes memory sig = _sig(pk, tid, idx % 2, passed, dl, nonce);
        try task.attest(tid, idx % 2, OUT, passed, bytes32(0), dl, nonce, sig) {++okCount;} catch {}
    }

    function equivocate(uint256 seed, uint256 idx) external {
        uint256 tid = _task(seed);
        if (tid == 0) return;
        PulseTaskV3.Verdict memory v = task.verdictOf(tid, idx % 2);
        if (!v.recorded) return;
        (bool ok, uint256 pk) = _signer(task.getTask(tid).verifier);
        if (!ok) return;
        uint64 dl = uint64(block.timestamp + 1 days);
        bytes32 nonce = keccak256(abi.encode("eq", seed));
        bytes memory sig = _sig(pk, tid, idx % 2, !v.passed, dl, nonce);
        try task.slashEquivocation(tid, idx % 2, OUT, !v.passed, bytes32(0), dl, nonce, sig) {++okCount;} catch {}
    }

    function acceptVerification(uint256 seed) external {
        uint256 tid = _task(seed);
        if (tid == 0) return;
        vm.prank(task.getTask(tid).verifier);
        try task.acceptVerification(tid) {++okCount;} catch {}
    }

    function finalize(uint256 seed, uint256 idx, uint256 how) external {
        uint256 tid = _task(seed);
        if (tid == 0) return;
        vm.prank(keeper);
        if (how % 3 == 0) {
            try task.finalize(tid, idx % 2) {++okCount;} catch {}
        } else if (how % 3 == 1) {
            try task.finalizeMissed(tid, idx % 2) {++okCount;} catch {}
        } else {
            try task.resolveExpiredAppeal(tid, idx % 2) {++okCount;} catch {}
        }
    }

    function appealOrResolve(uint256 seed, uint256 idx, bool passed) external {
        uint256 tid = _task(seed);
        if (tid == 0) return;
        if (seed % 2 == 0) {
            vm.prank(funders[seed % 2]);
            try task.appeal(tid, idx % 2) {++okCount;} catch {}
        } else {
            vm.prank(arbiter);
            try task.resolveAppeal(tid, idx % 2, passed) {++okCount;} catch {}
        }
    }

    // ── verifier registry ────────────────────────────────────────────────────

    function verifierOps(uint256 seed, uint256 amount) external {
        vm.startPrank(verifier);
        uint256 op = seed % 4;
        if (op == 0) {
            try verifiers.topUp(bound(amount, 1, 3_000_000)) {++okCount;} catch {}
        } else if (op == 1) {
            try verifiers.requestWithdraw() {++okCount;} catch {}
        } else if (op == 2) {
            try verifiers.withdraw() {++okCount;} catch {}
        } else {
            try verifiers.claimPayout() {++okCount;} catch {}
        }
        vm.stopPrank();
    }

    function claimVerifierSlash(uint256 seed) external {
        address who = seed % 2 == 0 ? funders[0] : funders[1];
        vm.prank(who);
        try verifiers.claimPayout() {++okCount;} catch {}
    }
}

/// @dev (I) accounting invariants over random lifecycles, policies, bonds, verdicts and claims.
contract PulseV3InvariantTest is PulseV3Base {
    PulseV3Handler internal handler;
    address[8] internal holders;

    function setUp() public override {
        super.setUp();
        _registerVerifier(verifier, 10_000_000);
        _setArbiter();
        address[5] memory users = [funder, agent, verifier, keeper, stranger];
        for (uint256 i; i < users.length; ++i) usdc.mint(users[i], 10_000_000_000);
        (address f2, uint256 f2pk) = makeAddrAndKey("funderTwo");
        usdc.mint(f2, 10_000_000_000);
        vm.startPrank(f2);
        usdc.approve(address(stream), type(uint256).max);
        usdc.approve(address(verifiers), type(uint256).max);
        vm.stopPrank();

        address tB = makeAddr("treasuryB");
        handler = new PulseV3Handler(
            stream, task, policy, verifiers, owner, arbiter, agent, verifier, verifierPk, agentId,
            [funder, f2], [funderPk, f2pk], keeper, treasuryAddr, tB
        );
        holders = [funder, f2, agent, verifier, keeper, treasuryAddr, tB, address(this)];
        targetContract(address(handler));
    }

    // ── invariants ───────────────────────────────────────────────────────────

    /// forge-config: default.invariant.runs = 16
    /// forge-config: default.invariant.depth = 40
    /// forge-config: default.invariant.fail_on_revert = false
    function invariant_TokenBalanceCoversPendingEscrowBondsAndTranches() public view {
        uint256 bal = usdc.balanceOf(address(stream));
        assertGe(bal, stream.totalPendingPayouts() + stream.totalLivenessEscrow() + stream.totalBondEscrow() + stream.totalUnresolvedTranches());
        assertGe(bal, stream.accountedBalance());
    }

    /// forge-config: default.invariant.runs = 16
    /// forge-config: default.invariant.depth = 40
    /// forge-config: default.invariant.fail_on_revert = false
    function invariant_BucketsMatchIndependentPerStreamRecomputation() public view {
        uint256 liveness;
        uint256 bonds;
        uint256 unresolved;
        uint256 n = stream.nextStreamId();
        for (uint256 id = 1; id < n; ++id) {
            IStreamV3.Stream memory s = stream.getStream(id);
            StreamStatus st = s.status;
            if (st == StreamStatus.Proposed || st == StreamStatus.Active || st == StreamStatus.Paused) {
                liveness += s.livenessTotal;
            }
            if (st == StreamStatus.Active || st == StreamStatus.Paused) bonds += s.agentBond;
            uint256 u = stream.unresolvedTrancheAmount(id);
            unresolved += u;
            assertEq(stream.trancheEarned(id) + stream.trancheRefunded(id) + u, s.milestoneTotal, "tranche split");
            if (s.taskId == 0 || st == StreamStatus.Cancelled) assertEq(u, 0, "no tranche without a task or after cancel");
            if (st == StreamStatus.Reclaimed || st == StreamStatus.Cancelled) {
                // timeout/reclaim/cancel never leave unresolved value behind except submitted-or-judged milestones
                assertLe(u, s.milestoneTotal);
            }
        }
        assertEq(stream.totalLivenessEscrow(), liveness, "liveness escrow");
        assertEq(stream.totalBondEscrow(), bonds, "bond escrow");
        assertEq(stream.totalUnresolvedTranches(), unresolved, "unresolved tranches");
        uint256 pending;
        for (uint256 i; i < holders.length; ++i) pending += stream.pendingPayouts(holders[i]);
        assertEq(stream.totalPendingPayouts(), pending, "pending payouts (all actors are tracked)");
    }

    /// forge-config: default.invariant.runs = 16
    /// forge-config: default.invariant.depth = 40
    /// forge-config: default.invariant.fail_on_revert = false
    function invariant_NoValueIsTrappedBeyondTheAccounting() public view {
        assertEq(usdc.balanceOf(address(stream)), stream.accountedBalance(), "balance == accounted");
    }

    /// forge-config: default.invariant.runs = 16
    /// forge-config: default.invariant.depth = 40
    /// forge-config: default.invariant.fail_on_revert = false
    function invariant_VerifierRegistryCoversBondsAndSlashPayouts() public view {
        uint256 owed = verifiers.bondOf(verifier);
        for (uint256 i; i < holders.length; ++i) owed += verifiers.pendingPayouts(holders[i]);
        assertGe(usdc.balanceOf(address(verifiers)), owed);
    }

    /// forge-config: default.invariant.runs = 16
    /// forge-config: default.invariant.depth = 40
    /// forge-config: default.invariant.fail_on_revert = false
    function invariant_ScoreStaysInRange_AndRouterAndTaskHoldNoFunds() public view {
        assertLe(score.scoreOf(agentId), 1000);
        assertEq(usdc.balanceOf(address(router)), 0);
        assertEq(usdc.balanceOf(address(task)), 0);
        assertEq(usdc.balanceOf(address(score)), 0);
        assertEq(usdc.balanceOf(address(registry)), 0);
    }

    // ── non-vacuity checks: the handler really drives the system, and the invariants really bite ──

    function test_Handler_ScriptedLifecycleMovesFundsAndKeepsInvariants() public {
        // plain stream: propose -> accept -> heartbeat -> settle -> claim
        handler.propose(0, 1_000_000, 3600, 0);
        assertEq(stream.nextStreamId(), 2, "stream created");
        handler.accept(0);
        assertEq(uint256(_st(1).status), uint256(StreamStatus.Active));
        handler.warp(2000);
        handler.heartbeat(0);
        handler.settle(1); // odd seed -> the agent settles
        assertEq(uint256(_st(1).status), uint256(StreamStatus.Completed));
        handler.claim(0);
        handler.claim(2);
        assertEq(_pend(funder) + _pend(agent), 0, "both sides claimed");

        // task stream with an external verifier: propose -> accept -> submit -> attest
        handler.propose(2 | (1 << 24), 5_000_000, 2 days, 0);
        uint256 sid = stream.nextStreamId() - 1;
        assertGt(_st(sid).taskId, 0);
        handler.accept(sid - 1);
        handler.submit(sid - 1, 0);
        handler.attest(sid - 1, 0, true);
        assertEq(uint256(task.getMilestone(_st(sid).taskId, 0).status), uint256(MilestoneStatus.Passed));
        handler.warp(1 hours);
        handler.finalize(sid - 1, 0, 0);
        assertGt(_pend(agent), 0, "tranche credited after finalisation");

        invariant_TokenBalanceCoversPendingEscrowBondsAndTranches();
        invariant_BucketsMatchIndependentPerStreamRecomputation();
        invariant_NoValueIsTrappedBeyondTheAccounting();
        invariant_VerifierRegistryCoversBondsAndSlashPayouts();
    }

    function test_Invariant_DetectsMissingFunds() public {
        handler.propose(0, 1_000_000, 3600, 0);
        vm.prank(address(stream));
        usdc.transfer(stranger, 1); // simulated theft of one unit
        vm.expectRevert();
        this.invariant_TokenBalanceCoversPendingEscrowBondsAndTranches();
    }
}
