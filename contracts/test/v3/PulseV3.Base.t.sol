// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {MockERC20} from "../../test-helpers/MockERC20.sol";
import {PulseRegistryV3} from "../../v3/PulseRegistryV3.sol";
import {PulseScoreV3} from "../../v3/PulseScoreV3.sol";
import {PulseVerifierRegistry} from "../../v3/PulseVerifierRegistry.sol";
import {PulseTaskV3} from "../../v3/PulseTaskV3.sol";
import {PulseStreamV3} from "../../v3/PulseStreamV3.sol";
import {PulsePolicy} from "../../v3/PulsePolicy.sol";
import {PulseModuleRegistry} from "../../v3/PulseModuleRegistry.sol";
import {PulseOnboardingRouter} from "../../v3/PulseOnboardingRouter.sol";
import {PulseReceipts} from "../../v3/PulseReceipts.sol";
import {
    IRegistryV3, IScoreV3, ITaskV3, IStreamV3, IVerifierRegistry, StreamParams, MilestoneInput,
    MilestoneStatus, StreamStatus, AgentCard
} from "../../v3/IPulseV3.sol";

/// @dev ERC-1271 contract signer: valid iff the hash is signed by `signer`'s key. Also a tiny executor.
contract Mock1271Wallet {
    address public immutable signer;

    constructor(address s) {
        signer = s;
    }

    function isValidSignature(bytes32 hash, bytes calldata sig) external view returns (bytes4) {
        (address r, ECDSA.RecoverError e,) = ECDSA.tryRecover(hash, sig);
        return (e == ECDSA.RecoverError.NoError && r == signer) ? bytes4(0x1626ba7e) : bytes4(0xffffffff);
    }

    function exec(address target, bytes calldata data) external returns (bytes memory) {
        require(msg.sender == signer, "owner");
        (bool ok, bytes memory ret) = target.call(data);
        require(ok, "exec");
        return ret;
    }
}

/// @dev Stand-in for the DISPUTE / RECEIPT module slots (also implements the extension surface).
contract ModuleStub {
    function extensionVersion() external pure returns (uint256) {
        return 1;
    }

    function receiptCommitment(address core, uint256 streamId, bytes32 digest) external pure returns (bytes32) {
        return keccak256(abi.encode(core, streamId, digest));
    }

    function fire(PulseStreamV3 s, uint256 disputeId, bool won) external {
        s.resolveDisputeCallback(disputeId, won);
    }

    function fireFor(PulseStreamV3 s, uint256 streamId, uint256 disputeId, bool won) external {
        s.resolveDisputeCallback(streamId, disputeId, won);
    }
}

/// @dev Shared fixture: full V3 deployment, wired through the one-shot bootstrap functions.
abstract contract PulseV3Base is Test {
    // ── timing / economics constants ─────────────────────────────────────────
    uint256 internal constant T0 = 1_700_000_000;
    uint256 internal constant ADMIN_DELAY = 1 days;
    uint256 internal constant PAYOUT_DELAY = 1 days;
    uint256 internal constant CHALLENGE = 1 hours;
    uint256 internal constant APPEAL_WINDOW = 7 days;
    uint256 internal constant EVIDENCE = 1 days;
    uint256 internal constant UNBOND = 1 days;
    uint256 internal constant VER_MIN_BOND = 5_000_000;
    uint256 internal constant SILENCE_SLASH = 1_000_000;
    uint256 internal constant EQUIV_SLASH = 2_000_000;

    uint8 internal constant MODE = 1;
    uint256 internal constant HB_INTERVAL = 300;
    uint256 internal constant GRACE = 600;
    uint256 internal constant TIMEOUT_DELTA = HB_INTERVAL + GRACE + 1;
    uint256 internal constant TOTAL = 1_000_000; // 1 USDC
    uint64 internal constant DURATION = 3_600;
    /// @dev R6: the heartbeat clock stops when a stream's duration has elapsed, so tests that expect a
    ///      timeout far after activation need a stream that is still running at that time.
    uint64 internal constant LONG_DURATION = 30 days;

    bytes32 internal constant SCORE_SLOT = keccak256("SCORE");
    bytes32 internal constant TASK_SLOT = keccak256("TASK");
    bytes32 internal constant RECEIPT_SLOT = keccak256("RECEIPT");
    bytes32 internal constant DISPUTE_SLOT = keccak256("DISPUTE");

    // ── actors ───────────────────────────────────────────────────────────────
    address internal owner = makeAddr("owner");
    address internal keeper = makeAddr("keeper");
    address internal stranger = makeAddr("stranger");
    address internal treasuryAddr = makeAddr("treasury");
    address internal operator = makeAddr("operator");
    address internal guardian = makeAddr("guardian");
    address internal arbiter = makeAddr("arbiter");
    address internal agent;
    uint256 internal agentPk;
    address internal funder;
    uint256 internal funderPk;
    address internal verifier;
    uint256 internal verifierPk;

    // ── contracts ────────────────────────────────────────────────────────────
    MockERC20 internal usdc;
    PulseRegistryV3 internal registry;
    PulseVerifierRegistry internal verifiers;
    PulseTaskV3 internal task;
    PulseScoreV3 internal score;
    PulsePolicy internal policy;
    PulseModuleRegistry internal modules;
    PulseStreamV3 internal stream;
    PulseOnboardingRouter internal router;
    ModuleStub internal disputeStub;
    ModuleStub internal receiptStub;
    uint256 internal agentId;

    function setUp() public virtual {
        vm.warp(T0);
        (agent, agentPk) = makeAddrAndKey("agent");
        (funder, funderPk) = makeAddrAndKey("funder");
        (verifier, verifierPk) = makeAddrAndKey("verifier");

        usdc = new MockERC20("Mock USDC", "mUSDC", 6);
        registry = new PulseRegistryV3(owner, PAYOUT_DELAY);
        verifiers = new PulseVerifierRegistry(owner, IERC20(address(usdc)), VER_MIN_BOND, UNBOND, address(this), EVIDENCE);
        task = new PulseTaskV3(
            owner, IRegistryV3(address(registry)), IVerifierRegistry(address(verifiers)), CHALLENGE, ADMIN_DELAY,
            SILENCE_SLASH, EQUIV_SLASH, address(this), APPEAL_WINDOW, EVIDENCE
        );
        score = new PulseScoreV3(owner, IRegistryV3(address(registry)), address(0), ADMIN_DELAY, address(this));
        policy = new PulsePolicy(owner, ADMIN_DELAY, 1, 365 days);
        modules = new PulseModuleRegistry(owner, ADMIN_DELAY);
        stream = new PulseStreamV3(
            owner, IERC20(address(usdc)), IRegistryV3(address(registry)), policy, modules, ADMIN_DELAY, address(this)
        );
        router = new PulseOnboardingRouter(IRegistryV3(address(registry)), IStreamV3(address(stream)));
        disputeStub = new ModuleStub();
        receiptStub = new ModuleStub();

        // one-shot bootstraps (this test contract is the bootstrapper)
        address[] memory w = new address[](1);
        w[0] = address(stream);
        score.bootstrapWriters(w);
        task.bootstrapStream(address(stream));
        verifiers.bootstrapSlasher(address(task));
        stream.bootstrapRouter(address(router));

        // timelocked module slots
        vm.startPrank(owner);
        modules.proposeModule(SCORE_SLOT, address(score));
        modules.proposeModule(TASK_SLOT, address(task));
        modules.proposeModule(DISPUTE_SLOT, address(disputeStub));
        modules.proposeModule(RECEIPT_SLOT, address(receiptStub));
        vm.stopPrank();
        vm.warp(T0 + ADMIN_DELAY);
        vm.startPrank(owner);
        modules.commitModule(SCORE_SLOT);
        modules.commitModule(TASK_SLOT);
        modules.commitModule(DISPUTE_SLOT);
        modules.commitModule(RECEIPT_SLOT);
        vm.stopPrank();

        vm.prank(agent);
        agentId = registry.registerAgent(bytes32("agentalpha"), "ipfs://alpha", bytes32(0), 0, address(0));

        address[5] memory users = [funder, agent, verifier, keeper, stranger];
        for (uint256 i; i < users.length; ++i) {
            usdc.mint(users[i], 1_000_000_000); // 1,000 USDC
            vm.startPrank(users[i]);
            usdc.approve(address(stream), type(uint256).max);
            usdc.approve(address(verifiers), type(uint256).max);
            vm.stopPrank();
        }
    }

    // ── stream helpers ───────────────────────────────────────────────────────

    function _p(uint256 total, uint64 dur) internal view returns (StreamParams memory) {
        return StreamParams(agentId, total, dur, MODE, 10_000, 0);
    }

    function _propose(uint256 total, uint64 dur) internal returns (uint256 sid) {
        vm.prank(funder);
        sid = stream.proposeStream(_p(total, dur));
    }

    function _active(uint256 total, uint64 dur) internal returns (uint256 sid) {
        sid = _propose(total, dur);
        vm.prank(agent);
        stream.acceptStream(sid);
    }

    function _activeDefault() internal returns (uint256) {
        return _active(TOTAL, DURATION);
    }

    function _selfStream(uint256 total, uint64 dur) internal returns (uint256 sid) {
        vm.prank(agent);
        sid = stream.proposeStream(_p(total, dur));
    }

    function _st(uint256 sid) internal view returns (IStreamV3.Stream memory) {
        return stream.getStream(sid);
    }

    function _warpTimeout(uint256 sid) internal {
        IStreamV3.Stream memory s = stream.getStream(sid);
        vm.warp(s.lastHeartbeat + s.heartbeatInterval + s.gracePeriod + 1);
    }

    /// @dev floor(floor(total*1e18/dur) * t / 1e18), capped at total.
    function _earned(uint256 total, uint256 dur, uint256 t) internal pure returns (uint256) {
        if (t > dur) t = dur;
        return (((total * 1e18) / dur) * t) / 1e18;
    }

    function _bal(address who) internal view returns (uint256) {
        return usdc.balanceOf(who);
    }

    function _pend(address who) internal view returns (uint256) {
        return stream.pendingPayouts(who);
    }

    function _newPolicy(uint16 penalty, uint16 bounty, uint256 fixedFee, uint256 bondMin, uint16 bondBps)
        internal pure returns (PulsePolicy.Policy memory)
    {
        return PulsePolicy.Policy(penalty, bounty, fixedFee, bondMin, bondBps, 200_000, 1, 365 days);
    }

    /// @dev Propose + mature + commit a new policy; returns the new policy id.
    function _setPolicy(PulsePolicy.Policy memory p) internal returns (uint256) {
        vm.prank(owner);
        policy.proposePolicy(p);
        vm.warp(vm.getBlockTimestamp() + ADMIN_DELAY);
        vm.prank(owner);
        policy.commitPolicy();
        return policy.currentPolicyId();
    }

    function _setTreasury(address t) internal {
        vm.prank(owner);
        stream.proposeTreasury(t);
        vm.warp(vm.getBlockTimestamp() + ADMIN_DELAY);
        vm.prank(owner);
        stream.commitTreasury();
    }

    // ── task helpers ─────────────────────────────────────────────────────────

    /// @dev Two 50/50 milestones: m0 due in 1d (verdict by 2d), m1 due in 3d (verdict by 4d).
    function _ms2() internal view returns (MilestoneInput[] memory ms) {
        ms = new MilestoneInput[](2);
        ms[0] = MilestoneInput(keccak256("spec0"), "ipfs://s0", 5000, uint64(vm.getBlockTimestamp() + 1 days), uint64(vm.getBlockTimestamp() + 2 days));
        ms[1] = MilestoneInput(keccak256("spec1"), "ipfs://s1", 5000, uint64(vm.getBlockTimestamp() + 3 days), uint64(vm.getBlockTimestamp() + 4 days));
    }

    function _ms1() internal view returns (MilestoneInput[] memory ms) {
        ms = new MilestoneInput[](1);
        ms[0] = MilestoneInput(keccak256("spec0"), "ipfs://s0", 10_000, uint64(vm.getBlockTimestamp() + 1 days), uint64(vm.getBlockTimestamp() + 2 days));
    }

    function _taskParams(uint16 liveBps, uint256 total, uint64 dur) internal view returns (StreamParams memory) {
        return StreamParams(agentId, total, dur, MODE, liveBps, 0);
    }

    /// @dev Funder proposes a task stream (not yet accepted).
    function _proposeTask(uint16 liveBps, uint256 total, uint64 dur, address ver, bool reqReg, MilestoneInput[] memory ms)
        internal returns (uint256 sid, uint256 tid)
    {
        vm.prank(funder);
        (sid, tid) = stream.proposeStreamWithTask(_taskParams(liveBps, total, dur), ver, reqReg, ms);
    }

    /// @dev Standard accepted task stream: 40% liveness / 60% milestones, 10 USDC, 2 days.
    function _activeTask(address ver, bool reqReg) internal returns (uint256 sid, uint256 tid) {
        (sid, tid) = _proposeTask(4000, 10_000_000, 2 days, ver, reqReg, _ms2());
        vm.prank(agent);
        stream.acceptStream(sid);
    }

    function _registerVerifier(address v, uint256 bond) internal {
        vm.prank(v);
        verifiers.register("ipfs://verifier", bond);
    }

    bytes32 internal constant OUT = keccak256("output");

    function _submit(uint256 tid, uint256 idx) internal {
        vm.prank(agent);
        task.submitDeliverable(tid, idx, OUT, "ipfs://out");
    }

    function _verdictSig(
        uint256 pk, uint256 taskId, uint256 idx, bytes32 out, bool passed, bytes32 ev, uint64 dl, bytes32 nonce
    ) internal view returns (bytes memory) {
        return _verdictSigFor(address(task), pk, taskId, idx, out, passed, ev, dl, nonce);
    }

    function _verdictSigFor(
        address taskAddr, uint256 pk, uint256 taskId, uint256 idx, bytes32 out, bool passed, bytes32 ev, uint64 dl,
        bytes32 nonce
    ) internal view returns (bytes memory) {
        bytes32 sh = keccak256(abi.encode(task.VERDICT_TYPEHASH(), taskId, idx, out, passed, ev, dl, nonce));
        bytes32 ds = keccak256(abi.encode(
            keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
            keccak256("PulseRank Task"), keccak256("1"), block.chainid, taskAddr
        ));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, keccak256(abi.encodePacked("\x19\x01", ds, sh)));
        return abi.encodePacked(r, s, v);
    }

    /// @dev Verifier attests the standard output; deadline +1d, nonce derived from idx and verdict.
    function _attest(uint256 tid, uint256 idx, bool passed) internal {
        uint64 dl = uint64(vm.getBlockTimestamp() + 1 days);
        bytes32 nonce = bytes32(uint256(idx + 1));
        bytes memory sig = _verdictSig(verifierPk, tid, idx, OUT, passed, bytes32(0), dl, nonce);
        task.attest(tid, idx, OUT, passed, bytes32(0), dl, nonce, sig);
    }

    /// @dev submit, attest, wait out the challenge window and finalize.
    function _finishMilestone(uint256 tid, uint256 idx, bool passed) internal {
        _submit(tid, idx);
        _attest(tid, idx, passed);
        vm.warp(vm.getBlockTimestamp() + CHALLENGE);
        task.finalize(tid, idx);
    }

    function _setArbiter() internal {
        vm.prank(owner);
        task.proposeArbiter(arbiter);
        vm.warp(vm.getBlockTimestamp() + ADMIN_DELAY);
        vm.prank(owner);
        task.commitArbiter();
    }

    // ── registry helpers ─────────────────────────────────────────────────────

    function _card(address cardOwner, bytes32 name, address payoutA, address op, uint64 expiry, bytes32 nonce)
        internal pure returns (AgentCard memory)
    {
        return AgentCard(cardOwner, name, "ipfs://card", keccak256("profile"), 5, payoutA, op, expiry, nonce);
    }

    function _cardSig(uint256 pk, AgentCard memory c) internal view returns (bytes memory) {
        bytes32 sh = keccak256(abi.encode(
            registry.AGENT_CARD_TYPEHASH(), c.owner, c.name, keccak256(bytes(c.profileURI)), c.profileHash,
            c.minDailyRate, c.payout, c.operator, c.expiry, c.nonce
        ));
        bytes32 ds = keccak256(abi.encode(
            keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
            keccak256("PulseRank AgentCard"), keccak256("1"), block.chainid, address(registry)
        ));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, keccak256(abi.encodePacked("\x19\x01", ds, sh)));
        return abi.encodePacked(r, s, v);
    }
}
