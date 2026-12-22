// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {IRegistryV3, IScoreV3, IStreamV3, IPulseStreamReadV3} from "./IPulseV3.sol";
import {PulseReceipts} from "./PulseReceipts.sol";
import {PulseWorkTags} from "./PulseWorkTags.sol";

/// @dev Reads that the stream core exposes as public state but its interface does not list.
interface IPassportCore {
    function selfFunded(uint256 streamId) external view returns (bool);
    function scoreContract() external view returns (address);
    function trancheEarned(uint256 streamId) external view returns (uint256);
    function trancheRefunded(uint256 streamId) external view returns (uint256);
    function unresolvedTrancheAmount(uint256 streamId) external view returns (uint256);
}

interface IScoreInitialized {
    function initialized(uint256 agentId) external view returns (bool);
}

/// @title PulsePassportViews
/// @notice Read-only data behind a PulseRank Agent Passport. Holds no funds, writes nothing, has no owner.
/// @dev Everything returned is read from the bound core, its registry, its score module and the work tags.
///      Nothing here can be edited by an agent. The frontend turns these raw rows into the verified-work
///      numbers (see src/passport/compute.ts); every counted row can be audited one by one.
///      Self-funding is checked LIVE as well as from the core's stored flag, so adding the funder as an
///      operator after the fact cannot make a self-paid stream look external while that role exists.
///      LIMITS (the UI must say so): a funder wallet the agent controls but never linked in the registry is
///      indistinguishable from an independent client; the score is a governance-controlled protocol metric
///      (its module can be replaced through the timelocked module registry); a row is accounting from the
///      core, not proof that off-chain work was delivered.
contract PulsePassportViews {
    error ZeroAddress();
    error NotAContract();

    uint256 public constant MAX_ROWS = 50;

    IPulseStreamReadV3 public immutable core;
    PulseWorkTags public immutable tags;

    struct Snapshot {
        uint256 chainId;
        uint256 asOfBlock;
        uint256 agentId;
        address owner;
        address payout;
        bytes32 name;             // immutable, set at registration
        string profileURI;        // SELF-DECLARED by the agent: never a verified fact
        uint64 registeredAt;
        bool active;
        address scoreModule;      // the score contract these numbers come from (provenance)
        bool scoreInitialized;
        uint256 score;
        string tier;
        IScoreV3.Stats stats;
        uint256 totalStreams;
    }

    struct Row {
        uint256 streamId;
        address funder;
        uint8 status;              // StreamStatus: 0 Proposed, 1 Active, 2 Paused, 3 Completed, 4 Reclaimed, 5 Cancelled
        bool selfFunded;           // funder is the agent's owner, operator, or payout address (stored flag OR live check)
        uint256 totalAmount;
        uint256 livenessEarned;    // final liveness earnings; Completed and Reclaimed rows only
        uint256 livenessRefund;    // unearned liveness money (includes any timeout penalty); same rows
        uint256 trancheEarnedNow;  // CURRENT cumulative milestone earnings (can still grow after settlement)
        uint256 trancheRefundedNow;
        uint256 unresolvedNow;     // milestone money still undecided right now
        uint256 agentEarnedNow;    // livenessEarned + trancheEarnedNow for settled rows, else 0
        uint64 durationSecs;
        uint256 startTime;
        uint256 settledAt;         // settlement receipt timestamp; zero until settled
        uint8 outcome;             // settlement receipt outcome code (distinguishes the settle / reclaim paths)
        uint256 activeElapsedAtSettle; // Completed rows: active seconds counted at settlement, capped at duration
        bool fullDuration;         // Completed rows: the whole active duration had elapsed when it settled
        uint256 taskId;
        bool tagged;               // the funder labelled this stream
        uint8 category;            // valid only when tagged
        uint256 proposedBlock;     // block of the funding receipt: the StreamProposed transaction is in this block
        uint256 settledBlock;      // block of the settlement receipt (settled rows), else zero
        uint256 taggedBlock;       // block of the WorkTagged transaction (tagged rows), else zero
    }

    struct Page {
        Row[] rows;
        uint256 totalStreams;
        uint256 nextEnd;           // pass as endExclusive for the next (older) page; 0 = history fully covered
        uint256 asOfBlock;
    }

    constructor(IPulseStreamReadV3 core_, PulseWorkTags tags_) {
        if (address(core_) == address(0) || address(tags_) == address(0)) revert ZeroAddress();
        if (address(core_).code.length == 0 || address(tags_).code.length == 0) revert NotAContract();
        core = core_;
        tags = tags_;
    }

    /// @notice Identity, score and counters of an agent. Reverts for an unknown agent id.
    function agentSnapshot(uint256 agentId) external view returns (Snapshot memory s) {
        IRegistryV3.Agent memory a = core.registry().getAgent(agentId);
        address scoreModule = IPassportCore(address(core)).scoreContract();
        s.chainId = block.chainid;
        s.asOfBlock = block.number;
        s.agentId = agentId;
        s.owner = a.owner;
        s.payout = a.payout;
        s.name = a.name;
        s.profileURI = a.profileURI;
        s.registeredAt = a.registeredAt;
        s.active = a.active;
        s.scoreModule = scoreModule;
        s.totalStreams = core.agentStreamCount(agentId);
        if (scoreModule != address(0)) {
            s.scoreInitialized = IScoreInitialized(scoreModule).initialized(agentId);
            s.score = IScoreV3(scoreModule).scoreOf(agentId);
            s.tier = IScoreV3(scoreModule).tierOf(agentId);
            s.stats = IScoreV3(scoreModule).statsOf(agentId);
        }
    }

    /// @notice A page of the agent's streams, newest first, ending before list position `endExclusive`
    ///         (use type(uint256).max for the newest page). At most MAX_ROWS rows per call.
    function passportPage(uint256 agentId, uint256 endExclusive, uint256 maxScan) external view returns (Page memory p) {
        uint256 count = core.agentStreamCount(agentId);
        uint256 end = endExclusive > count ? count : endExclusive;
        uint256 n = maxScan > MAX_ROWS ? MAX_ROWS : maxScan;
        if (n > end) n = end;
        p.totalStreams = count;
        p.nextEnd = end - n;
        p.asOfBlock = block.number;
        p.rows = new Row[](n);
        if (n == 0) return p;
        IRegistryV3 reg = core.registry();
        address payoutNow = reg.payoutOf(agentId);
        for (uint256 k = 0; k < n; k++) {
            p.rows[k] = _row(reg, agentId, payoutNow, core.agentStreams(agentId, end - 1 - k));
        }
    }

    function _row(IRegistryV3 reg, uint256 agentId, address payoutNow, uint256 id) internal view returns (Row memory r) {
        IStreamV3.Stream memory s = core.getStream(id);
        r.streamId = id;
        r.funder = s.funder;
        r.status = uint8(s.status);
        r.selfFunded = IPassportCore(address(core)).selfFunded(id)
            || reg.isAuthorizedFor(agentId, s.funder)
            || s.funder == payoutNow
            || (s.payout != address(0) && s.funder == s.payout);
        r.totalAmount = s.totalAmount;
        r.durationSecs = s.durationSecs;
        r.startTime = s.startTime;
        r.taskId = s.taskId;
        // Milestone money is read as it is NOW: tranches can resolve long after the settlement receipt.
        if (s.milestoneTotal != 0) {
            IPassportCore c = IPassportCore(address(core));
            r.trancheEarnedNow = c.trancheEarned(id);
            r.trancheRefundedNow = c.trancheRefunded(id);
            r.unresolvedNow = c.unresolvedTrancheAmount(id);
        }
        // Completed (3), Reclaimed (4) and Cancelled (5) have a core settlement receipt.
        if (r.status >= 3) {
            PulseReceipts.SettlementReceipt memory sr = core.settlementReceiptOf(id);
            r.settledAt = sr.timestamp;
            r.settledBlock = sr.blockNumber;
            r.outcome = sr.outcome;
            if (r.status != 5) {
                r.livenessEarned = s.earnedAmount;
                r.livenessRefund = _sub(s.livenessTotal, s.earnedAmount);
                r.agentEarnedNow = r.livenessEarned + r.trancheEarnedNow;
            }
            if (r.status == 3) {
                uint256 elapsed = _sub(sr.timestamp, s.startTime + s.pausedDuration);
                r.activeElapsedAtSettle = elapsed > s.durationSecs ? s.durationSecs : elapsed;
                r.fullDuration = elapsed >= s.durationSecs;
            }
        }
        (r.tagged, r.category, r.taggedBlock) = tags.tagInfoOf(address(core), id);
        r.proposedBlock = core.fundingReceiptOf(id).blockNumber;
    }

    /// @dev Saturating subtraction. The core's own arithmetic makes an underflow unreachable for settled rows,
    ///      but one odd stream must never make a whole passport page revert.
    function _sub(uint256 a, uint256 b) private pure returns (uint256) {
        return a > b ? a - b : 0;
    }
}
