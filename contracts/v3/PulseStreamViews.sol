// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {IRegistryV3, IScoreV3, IStreamV3, IPulseStreamReadV3, StreamStatus} from "./IPulseV3.sol";
import {PulseModuleRegistry} from "./PulseModuleRegistry.sol";
import {PulseReceipts} from "./PulseReceipts.sol";
import {PulseStreamLogic} from "./PulseStreamLogic.sol";

/// @notice Immutable read-only companion; all stream state is read through public getters.
/// @dev No storage writes, custody, approvals or implementation routing. Receipt domains
/// always bind the CORE address, not this companion. Core forwarding aliases are retained.
contract PulseStreamViews {
    IPulseStreamReadV3 public immutable core;

    /// @notice Bind a core; deployment from its constructor needs no calls back into it.
    constructor(IPulseStreamReadV3 core_) { core = core_; }

    /// @notice Isolate score ABI decoding from custody. The core catches this entire call.
    /// @dev Sentinel means unavailable; core emits ScoreUpdateFailed and records zero delta.
    function observeScore(address module, uint256 agentId) external view returns (uint256) {
        try IScoreV3(module).scoreOf{gas: 30_000}(agentId) returns (uint256 value) {
            return value <= 1000 ? value : type(uint256).max;
        } catch { return type(uint256).max; }
    }

    /// @notice Return a funding receipt using the original addendum's alias.
    function receiptOf(uint256 streamId) external view returns (PulseReceipts.FundingReceipt memory) {
        return core.fundingReceiptOf(streamId);
    }

    /// @notice Hash a saved funding receipt under the core's live chain/address domain.
    function receiptDigest(PulseReceipts.FundingReceipt calldata r) external view returns (bytes32) {
        return PulseStreamLogic.typedDigest(address(core), PulseReceipts.hash(r));
    }

    /// @notice Hash a saved settlement receipt under the core's live chain/address domain.
    function receiptDigest(PulseReceipts.SettlementReceipt calldata r) external view returns (bytes32) {
        return PulseStreamLogic.typedDigest(address(core), PulseReceipts.hash(r));
    }

    /// @notice Hash a tranche receipt under the core domain, independently of other receipts.
    function receiptDigest(PulseReceipts.TrancheReceipt calldata r) external view returns (bytes32) {
        return PulseStreamLogic.typedDigest(address(core), PulseReceipts.hash(r));
    }

    /// @notice Return the domain used by every receipt hash, retaining IERC5267 metadata.
    function eip712Domain() external view returns (
        bytes1 fields, string memory name, string memory version, uint256 chainId,
        address verifyingContract, bytes32 salt, uint256[] memory extensions
    ) {
        return (hex"0f", "PulseRank Receipt", "1", block.chainid, address(core), bytes32(0), new uint256[](0));
    }

    /// @notice Return the EIP-712 domain separator for external receipt tooling.
    function domainSeparator() external view returns (bytes32) {
        return PulseStreamLogic.domainSeparator(address(core));
    }

    /// @notice V2 parties alias; agent means profile owner, not payout or hot key.
    function getStreamParties(uint256 streamId) external view returns (address funder, address agent) {
        IStreamV3.Stream memory s = core.getStream(streamId);
        return (s.funder, IRegistryV3(core.registry()).ownerOf(s.agentId));
    }

    /// @notice Return the current SCORE slot, not a historical stream's snapshot.
    function scoreContract() external view returns (address module) {
        PulseModuleRegistry m = PulseModuleRegistry(core.modules());
        (module,) = m.currentModule(m.SCORE());
    }

    /// @notice Return the current TASK slot, not a historical stream's snapshot.
    function taskContract() external view returns (address module) {
        PulseModuleRegistry m = PulseModuleRegistry(core.modules());
        (module,) = m.currentModule(m.TASK());
    }

    /// @notice Return the current DISPUTE slot, not a historical stream's snapshot.
    function disputeContract() external view returns (address module) {
        PulseModuleRegistry m = PulseModuleRegistry(core.modules());
        (module,) = m.currentModule(m.DISPUTE());
    }

    /// @notice V2 treasury timelock alias.
    function pendingTreasuryEffectiveAt() external view returns (uint256 at) {
        (, at,) = core.pendingTreasury();
    }

    /// @notice V2 dispute timelock alias.
    function disputeContractEffectiveAt() external view returns (uint256 at) {
        (, at,) = core.pendingDisputeContract();
    }

    /// @notice V2 token getter alias.
    function USDC() external view returns (address) { return core.usdc(); }

    /// @notice V2 stream getter alias, returning the complete V3 struct.
    function streams(uint256 streamId) external view returns (IStreamV3.Stream memory) {
        return core.getStream(streamId);
    }

    /// @notice Sum all claimable payouts and escrow buckets using core getters only.
    function accountedBalance() external view returns (uint256) {
        return core.totalPendingPayouts() + core.totalLivenessEscrow()
            + core.totalBondEscrow() + core.totalUnresolvedTranches();
    }

    // ── R6: live agent status and work, read from chain state only ──────────────────────────────

    /// @notice Heartbeat health of a stream or an agent. Worst case wins when several streams run.
    enum Liveness { Idle, Alive, DueSoon, AtRisk, TimedOut }

    /// @notice Summary of one page of an agent's streams (newest first). Merge pages like this:
    ///         - take the worst `liveness`, the newest `lastHeartbeatAt`, the earliest non-zero `nextDeadline`;
    ///         - SUM `runningStreams`, `pausedStreams`, `awaitingSettlement`, `taskStreams` and `scanned`;
    ///         - `totalStreams` is a global value repeated on every page: keep it ONCE, never sum it.
    ///         Heartbeat counts and full history come from the core's HeartbeatSent / lifecycle events.
    /// @dev Anyone may create (and cancel) proposals for any agent, so a single page of recent streams is NOT
    ///      authoritative: keep reading pages until `nextEnd == 0` to cover the whole history.
    struct AgentOverview {
        Liveness liveness;          // worst health among running streams in this page; Idle when none is running
        uint256 lastHeartbeatAt;    // newest lastHeartbeat among running streams (0 when none)
        uint256 nextDeadline;       // earliest lastHeartbeat + interval + grace among running streams (0 when none)
        uint256 runningStreams;     // Active and duration not yet elapsed
        uint256 pausedStreams;      // paused by the funder
        uint256 awaitingSettlement; // Active but fully elapsed: anyone may settle
        uint256 taskStreams;        // running streams bound to a task (milestone work)
        uint256 totalStreams;       // every stream ever created for the agent
        uint256 scanned;            // streams examined in this page
        uint256 nextEnd;            // pass as `endExclusive` to read the next (older) page; 0 = history fully covered
    }

    uint256 public constant MAX_SCAN = 100;

    /// @notice The marker the core puts in HeartbeatSent.statusHash for the heartbeat recorded at activation.
    function initialHeartbeatMarker() external pure returns (bytes32) {
        return keccak256("pulserank.heartbeat.initial");
    }

    /// @notice Number of streams ever created for an agent.
    function agentStreamCount(uint256 agentId) public view returns (uint256) {
        return core.agentStreamCount(agentId);
    }

    /// @notice Heartbeat health of one stream: Idle for anything not currently running.
    function streamLiveness(uint256 streamId) external view returns (Liveness) {
        (bool running,,,, Liveness l) = _classify(core.getStream(streamId));
        return running ? l : Liveness.Idle;
    }

    /// @notice First (newest) page of an agent's streams, at most `maxScan` (capped at MAX_SCAN).
    function agentOverview(uint256 agentId, uint256 maxScan) external view returns (AgentOverview memory) {
        return agentOverviewPage(agentId, type(uint256).max, maxScan);
    }

    /// @notice A page of the agent's streams ending before list position `endExclusive` (use type(uint256).max
    ///         for the newest page), reading at most `maxScan` streams (capped at MAX_SCAN), newest first.
    function agentOverviewPage(uint256 agentId, uint256 endExclusive, uint256 maxScan)
        public view returns (AgentOverview memory o)
    {
        uint256 count = core.agentStreamCount(agentId);
        o.totalStreams = count;
        uint256 end = endExclusive > count ? count : endExclusive;
        uint256 n = maxScan > MAX_SCAN ? MAX_SCAN : maxScan;
        if (n > end) n = end;
        o.scanned = n;
        o.nextEnd = end - n;
        for (uint256 k = 0; k < n; k++) {
            IStreamV3.Stream memory s = core.getStream(core.agentStreams(agentId, end - 1 - k));
            (bool running, bool paused, bool elapsed, uint256 deadline, Liveness l) = _classify(s);
            if (paused) o.pausedStreams++;
            if (elapsed) o.awaitingSettlement++;
            if (!running) continue;
            o.runningStreams++;
            if (s.taskId != 0) o.taskStreams++;
            if (s.lastHeartbeat > o.lastHeartbeatAt) o.lastHeartbeatAt = s.lastHeartbeat;
            if (o.nextDeadline == 0 || deadline < o.nextDeadline) o.nextDeadline = deadline;
            if (l > o.liveness) o.liveness = l;
        }
    }

    /// @notice Ids of the agent's running streams in the newest page of at most `maxScan` streams.
    function agentRunningStreams(uint256 agentId, uint256 maxScan) external view returns (uint256[] memory ids) {
        (ids,) = agentRunningStreamsPage(agentId, type(uint256).max, maxScan);
    }

    /// @notice Running stream ids in one page (newest first) and the `endExclusive` for the next older page.
    function agentRunningStreamsPage(uint256 agentId, uint256 endExclusive, uint256 maxScan)
        public view returns (uint256[] memory ids, uint256 nextEnd)
    {
        uint256 count = core.agentStreamCount(agentId);
        uint256 end = endExclusive > count ? count : endExclusive;
        uint256 n = maxScan > MAX_SCAN ? MAX_SCAN : maxScan;
        if (n > end) n = end;
        nextEnd = end - n;
        uint256[] memory tmp = new uint256[](n);
        uint256 found;
        for (uint256 k = 0; k < n; k++) {
            uint256 id = core.agentStreams(agentId, end - 1 - k);
            (bool running,,,,) = _classify(core.getStream(id));
            if (running) tmp[found++] = id;
        }
        ids = new uint256[](found);
        for (uint256 i = 0; i < found; i++) ids[i] = tmp[i];
    }

    function _classify(IStreamV3.Stream memory s)
        internal view returns (bool running, bool paused, bool elapsed, uint256 deadline, Liveness l)
    {
        if (s.status == StreamStatus.Paused) return (false, true, false, 0, Liveness.Idle);
        if (s.status != StreamStatus.Active) return (false, false, false, 0, Liveness.Idle);
        if (block.timestamp - s.startTime - s.pausedDuration >= s.durationSecs) {
            return (false, false, true, 0, Liveness.Idle);
        }
        uint256 due = s.lastHeartbeat + s.heartbeatInterval;
        deadline = due + s.gracePeriod;
        if (block.timestamp > deadline) l = Liveness.TimedOut;
        else if (block.timestamp > due) l = Liveness.AtRisk;
        else if (block.timestamp + s.heartbeatInterval / 5 >= due) l = Liveness.DueSoon;
        else l = Liveness.Alive;
        return (true, false, false, deadline, l);
    }
}
