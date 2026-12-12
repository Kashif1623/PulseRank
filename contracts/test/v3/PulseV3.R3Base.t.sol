// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Vm} from "forge-std/Vm.sol";
import {PulseV3Base, PulseTaskV3, MilestoneInput, StreamStatus} from "./PulseV3.Base.t.sol";
import {PulseReceipts} from "../../v3/PulseReceipts.sol";
import {IScoreV3, ITaskV3} from "../../v3/IPulseV3.sol";

/// @dev Score module that misbehaves on every call: reverts, burns all forwarded gas, returns short
///      garbage for scoreOf (writes revert), or reports an out-of-range score (writes succeed silently).
contract ScoreBreaker {
    enum Mode { Revert, Burn, Garbage, Huge }

    Mode public mode;

    constructor(Mode m) {
        mode = m;
    }

    fallback() external {
        Mode m = mode;
        if (m == Mode.Revert) revert("broken");
        if (m == Mode.Burn) {
            while (true) {}
        }
        if (m == Mode.Garbage) {
            if (msg.sig == IScoreV3.scoreOf.selector) {
                assembly {
                    mstore(0, 0x1234)
                    return(30, 2)
                }
            }
            revert("garbage");
        }
        if (msg.sig == IScoreV3.scoreOf.selector) {
            assembly {
                mstore(0, 5000)
                return(0, 32)
            }
        }
    }
}

/// @dev Receipt module stub. Ok records every hook; Revert reverts; Burn consumes all forwarded gas.
contract ReceiptHookStub {
    enum Mode { Ok, Revert, Burn }

    /// @dev kind: 0 funding, 1 settlement, 2 tranche. Kept cheap (one log + one counter) so it fits the 100k hook cap.
    event Hit(uint8 indexed kind, uint256 indexed streamId, uint256 indexed gasSeen, uint256 idx, bytes32 digest, address caller);

    Mode public mode;
    uint256 public count;

    function setMode(Mode m) external {
        mode = m;
    }

    function onFundingReceipt(uint256 streamId, bytes32 digest) external {
        _hit(0, streamId, 0, digest);
    }

    function onSettlementReceipt(uint256 streamId, bytes32 digest) external {
        _hit(1, streamId, 0, digest);
    }

    function onTrancheReceipt(uint256 streamId, uint256 idx, bytes32 digest) external {
        _hit(2, streamId, idx, digest);
    }

    function _hit(uint8 kind, uint256 streamId, uint256 idx, bytes32 digest) internal {
        if (mode == Mode.Revert) revert("hook");
        if (mode == Mode.Burn) {
            while (true) {}
        }
        ++count;
        emit Hit(kind, streamId, gasleft(), idx, digest, msg.sender);
    }
}

/// @dev Malicious stand-in for the stream bound to a task. Observes task state inside the callback and
///      tries to re-enter every finalizing entry point of the task.
contract EvilStream {
    PulseTaskV3 public t;
    uint256 public tid;
    uint256 public reenterTried;
    uint256 public reenterOk;
    mapping(uint256 => uint256) public callbacks;
    mapping(uint256 => bool) public obsFinalized;
    mapping(uint256 => uint8) public obsStatus;
    mapping(uint256 => bool) public lastPassed;

    function create(PulseTaskV3 t_, address funder, uint256 agentId, address verifier, bool reqReg, MilestoneInput[] calldata ms)
        external returns (uint256)
    {
        t = t_;
        tid = t_.createTask(funder, agentId, verifier, reqReg, ms);
        return tid;
    }

    function close(uint256 taskId) external returns (uint256) {
        return t.closeTask(taskId);
    }

    function taskStreamStatus(address, uint256) external pure returns (StreamStatus) {
        return StreamStatus.Active;
    }

    function onMilestoneFinalWithOutcome(uint256 taskId, uint256 idx, bool passed, PulseReceipts.TrancheOutcome) external {
        ++callbacks[idx];
        lastPassed[idx] = passed;
        ITaskV3.Milestone memory m = t.getMilestone(taskId, idx);
        obsFinalized[idx] = m.finalized;
        obsStatus[idx] = uint8(m.status);
        bytes[4] memory attempts = [
            abi.encodeCall(t.finalize, (taskId, idx)),
            abi.encodeCall(t.finalizeMissed, (taskId, idx)),
            abi.encodeCall(t.resolveExpiredAppeal, (taskId, idx)),
            abi.encodeCall(t.resolveAppeal, (taskId, idx, true))
        ];
        for (uint256 i; i < attempts.length; ++i) {
            (bool ok,) = address(t).call(attempts[i]);
            ++reenterTried;
            if (ok) ++reenterOk;
        }
    }
}

/// @dev Malicious verifier registry: permissive, but re-enters the task from every callback and records
///      what the task already committed at that moment.
contract EvilVerifierRegistry {
    uint256 public immutable equivocationEvidenceWindow;
    PulseTaskV3 public t;
    uint256 public tid;
    uint256 public reenterTried;
    uint256 public reenterOk;
    uint256 public unlocks;
    uint256 public slashes;
    bool public acceptedSeenAtLock;
    uint256 public finalizedMaskAtLastUnlock;
    uint256 public appealedMaskAtSlash;

    constructor(uint256 w) {
        equivocationEvidenceWindow = w;
    }

    function arm(PulseTaskV3 t_, uint256 tid_) external {
        t = t_;
        tid = tid_;
    }

    function isActive(address) external pure returns (bool) {
        return true;
    }

    function lockObligation(address, uint256) external {
        if (address(t) != address(0)) acceptedSeenAtLock = t.verifierAccepted(tid);
    }

    function unlockObligation(address, uint256) external {
        ++unlocks;
        if (address(t) == address(0)) return;
        ITaskV3.Milestone[] memory ms = t.getMilestones(tid);
        uint256 mask;
        for (uint256 i; i < ms.length; ++i) {
            if (ms[i].finalized) mask |= uint256(1) << i;
        }
        finalizedMaskAtLastUnlock = mask;
        _reenter(ms.length);
    }

    function slash(address, uint256, address) external {
        ++slashes;
        if (address(t) == address(0)) return;
        ITaskV3.Milestone[] memory ms = t.getMilestones(tid);
        uint256 mask;
        for (uint256 i; i < ms.length; ++i) {
            if (uint8(ms[i].status) == 5) mask |= uint256(1) << i; // MilestoneStatus.Appealed
        }
        appealedMaskAtSlash = mask;
        _reenter(ms.length);
    }

    function _reenter(uint256 n) internal {
        for (uint256 i; i < n; ++i) {
            bytes[3] memory attempts = [
                abi.encodeCall(t.finalize, (tid, i)),
                abi.encodeCall(t.finalizeMissed, (tid, i)),
                abi.encodeCall(t.resolveExpiredAppeal, (tid, i))
            ];
            for (uint256 j; j < attempts.length; ++j) {
                (bool ok,) = address(t).call(attempts[j]);
                ++reenterTried;
                if (ok) ++reenterOk;
            }
        }
    }
}

/// @dev Shared helpers for the review-round-3 suites.
abstract contract PulseV3R3Base is PulseV3Base {
    bytes32 internal constant SCORE_FAIL_T = keccak256("ScoreUpdateFailed(uint256,bytes4)");
    bytes32 internal constant HOOK_FAIL_T = keccak256("ReceiptHookFailed(uint256,bytes4)");
    bytes32 internal constant TRANCHE_RCPT_T = keccak256("TrancheSettlementReceipt(uint256,uint256,uint8,uint256,uint256,int256,uint256)");

    function _swapModule(bytes32 slot, address m) internal {
        vm.prank(owner);
        modules.proposeModule(slot, m);
        skip(ADMIN_DELAY);
        vm.prank(owner);
        modules.commitModule(slot);
    }

    /// @dev Count stream-emitted `topic0` logs for a stream id, optionally restricted to one selector payload.
    function _count(Vm.Log[] memory logs, bytes32 topic0, uint256 sid, bytes4 sel, bool anySel)
        internal view returns (uint256 n)
    {
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != address(stream) || logs[i].topics.length < 2) continue;
            if (logs[i].topics[0] != topic0 || uint256(logs[i].topics[1]) != sid) continue;
            if (anySel || bytes32(logs[i].data) == bytes32(sel)) ++n;
        }
    }

    function _scoreFails(Vm.Log[] memory logs, uint256 sid, bytes4 sel) internal view returns (uint256) {
        return _count(logs, SCORE_FAIL_T, sid, sel, false);
    }

    function _scoreFailsAny(Vm.Log[] memory logs, uint256 sid) internal view returns (uint256) {
        return _count(logs, SCORE_FAIL_T, sid, bytes4(0), true);
    }

    function _hookFails(Vm.Log[] memory logs, uint256 sid, bytes4 sel) internal view returns (uint256) {
        return _count(logs, HOOK_FAIL_T, sid, sel, false);
    }

    function _hookFailsAny(Vm.Log[] memory logs, uint256 sid) internal view returns (uint256) {
        return _count(logs, HOOK_FAIL_T, sid, bytes4(0), true);
    }

    /// @dev Any log with this topic0, from any emitter.
    function _hasTopic(Vm.Log[] memory logs, bytes32 topic0) internal pure returns (bool) {
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics.length > 0 && logs[i].topics[0] == topic0) return true;
        }
        return false;
    }

    struct HitRec {
        uint8 kind;
        uint256 streamId;
        uint256 gasSeen;
        uint256 idx;
        bytes32 digest;
        address caller;
    }

    bytes32 internal constant HIT_T = keccak256("Hit(uint8,uint256,uint256,uint256,bytes32,address)");

    /// @dev Decode every ReceiptHookStub.Hit emitted by `h`, in order.
    function _hits(Vm.Log[] memory logs, address h) internal pure returns (HitRec[] memory out) {
        uint256 n;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == h && logs[i].topics.length == 4 && logs[i].topics[0] == HIT_T) ++n;
        }
        out = new HitRec[](n);
        uint256 k;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != h || logs[i].topics.length != 4 || logs[i].topics[0] != HIT_T) continue;
            (uint256 idx, bytes32 digest, address caller) = abi.decode(logs[i].data, (uint256, bytes32, address));
            out[k++] = HitRec(uint8(uint256(logs[i].topics[1])), uint256(logs[i].topics[2]), uint256(logs[i].topics[3]), idx, digest, caller);
        }
    }

    /// @dev Conservation law: stream USDC balance covers every accounted bucket.
    function _assertSolvent() internal view {
        assertGe(_bal(address(stream)), stream.accountedBalance(), "stream underfunded");
    }

    function _claim(address who) internal returns (uint256 got) {
        uint256 before_ = _bal(who);
        vm.prank(who);
        stream.claimPayout();
        got = _bal(who) - before_;
    }
}
