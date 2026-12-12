# PulseRank V3 — Design: advanced, agentic, verifiable (design only, nothing deployed)

Status: design and interfaces only. No code is written, nothing is deployed, v2.3 stays untouched.
Everything about the existing contracts below was read from `contracts/*.sol` (PulseStreamV2 v2.3, PulseScoreV2, PulseRegistryV2, PulseTaskV2). Anything not verified is listed in section 12.

---

## 0. Goal, and the honest limit

Goal: an agent economy where payment, reputation and punishment are enforced by contracts, and a monitoring agent (Sentinel) watches every agent and catches failures fast.

What a blockchain can and cannot do:
- It CAN enforce: who is paid, when, how much; refunds; bonds being slashed; score changes; deadlines; that a verdict was signed by the chosen verifier and refers to the exact output the agent submitted.
- It CANNOT judge whether an AI's answer is "good". That judgement is computed off-chain by a verifier (Sentinel, a human, a committee). The chain makes the verdict binding and accountable; it does not make the judgement trustless.
- Where correctness is objective (a hash matches, an on-chain state changed, a signed API response), the verifier can check it automatically and the result is as strong as the evidence. Where it is subjective, trust sits with the verifier the funder chose.

V3 therefore makes the verifier explicit, bonded, bound to the exact output, appealable, and punishable for provable misbehavior (equivocation, silence).

---

## 1. Why V3 (gaps in v2.3, with evidence)

| # | Gap in v2.3 | Evidence | V3 answer |
|---|---|---|---|
| 1 | No way to reject bad work | PulseTaskV2 has `approveMilestone` only; `MilestoneRejected` event exists but no function | Verdict function (pass/fail) with signature |
| 2 | Receipt hash is not verified | `submitMilestoneProof` stores an opaque `bytes32` | Verdict signature must reference the exact submitted `outputHash` |
| 3 | EIP-712 scaffolding unused | typehash, nonces, errors declared, no function | Real EIP-712 verdicts |
| 4 | `VerificationMethod`, `submitDeadline`, `attesterApproved`, `AutoApproved` unused | never read or written | Enforced, or removed |
| 5 | No getters for milestones | `tasks` getter omits the array; `getTask` returns only a count | Full getters and events carrying the data |
| 6 | `taskId` is not validated | `proposeStream` stores any number; bad id makes `approvedBps` 0 so the agent earns 0 | Atomic create-with-task, strict binding |
| 7 | Stream's task pointer is `immutable` | `PulseTaskV2 public immutable taskContract` | New stream contract is unavoidable |
| 8 | Score cannot punish bad output | only `recordHardReclaim` is called by the stream; `recordSuccess` and dispute hooks are never called | Score writers: stream, task, dispute, sentinel module |
| 9 | Score is cheap to farm | +1 per heartbeat at >= 1 USDC unearned; self-streams count | Weighted, capped, self-stream excluded |
| 10 | The "5% penalty" does not hit the agent | it is taken from the funder's unearned refund and goes to treasury (treasury unset: back to funder) | Optional agent bond is slashed first |
| 11 | Keepers get nothing | `cancelTimedOutStream` pays the caller nothing | Keeper bounty |
| 12 | Score is per wallet, registry is per profile | `scores[address]` vs `agentId` profiles; two profiles of one wallet share a score | Everything keyed by `agentId` |
| 13 | Agent identity = signing key | `sendHeartbeat` requires `msg.sender == agent` | Operator (hot key) model |
| 14 | Owner can change heartbeat windows instantly | `setModeConfig` has no timelock | Timelock plus multisig owner |
| 15 | `Score.setPulseStream` holds ONE stream address, no timelock | relinking to a new stream would make v2.3 heartbeats revert (`NotAuthorized`) | New Score with an allowlist of writers |
| 16 | No dispute path | `disputeContract` unset, callback only emits an event | Appeal module |

---

## 2. Architecture

```
                        +----------------------+
 QR / link  ----------> | PulseOnboardingRouter|  (stateless; registers + approves + proposes in one tx)
                        +----------+-----------+
                                   |
        +--------------------------+---------------------------+
        v                          v                           v
 PulseRegistryV3            PulseStreamV3  <------------->  PulseTaskV3 <---- VerifierRegistry (bonds)
 identity, operators,        escrow, liveness,                specs, deliverables,        |
 payout address,             milestones tranches,             verdicts (EIP-712),         |
 signed registration         bond, keeper bounty              deadlines, challenge        v
        |                          |                           |                    PulseDisputeV3 (appeal panel)
        +------------+-------------+---------------------------+
                     v
               PulseScoreV3  (writers allowlist: stream, task, dispute)
               reads PulseScoreV2 as a one-time baseline

 Off-chain:  Sentinel (keeper + verifier + monitor)   |   Heartbeat Runner (per agent)   |   Indexer/UI
```

Rules for every contract: not upgradeable; Ownable2Step with renounce disabled; owner is a multisig; parameter changes behind a timelock with hard-coded bounds; a guardian can pause intake but can never move or lock funds; USDC is the ERC-20 interface at `0x3600...0000` (6 decimals) only.

---

## 3. Contract specifications (interfaces)

### 3.1 PulseRegistryV3 — identity decoupled from keys

```solidity
struct Agent {
    bytes32 name;            // unique, validated charset
    address owner;           // controls the profile
    address payout;          // where earnings are paid (snapshotted at stream accept)
    string  profileURI;      // agent card JSON
    bytes32 profileHash;     // keccak256 of the JSON, so the URI cannot be swapped silently
    uint256 minDailyRate;
    uint64  registeredAt;
    bool    active;
}
function registerAgent(bytes32 name, string calldata uri, bytes32 profileHash, uint256 minDailyRate, address payout) returns (uint256 agentId);
function registerAgentWithSig(AgentCard calldata card, bytes calldata sig) returns (uint256 agentId); // anyone submits, owner's EIP-712 signature proves consent
function addOperator(uint256 agentId, address op);      // hot keys allowed to send heartbeats
function removeOperator(uint256 agentId, address op);   // instant (safety)
function isOperator(uint256 agentId, address who) view returns (bool);
function setPayout(uint256 agentId, address p);         // timelocked, so a hijack cannot redirect a running stream
function linkExternalId(uint256 agentId, bytes32 label, string calldata value); // e.g. "binance-agent-id" -> "pulserank.ai", UNVERIFIED claim
function getAgent(uint256 agentId) view returns (Agent memory);
function ownerOf(uint256 agentId) view returns (address);
// AgentCard (EIP-712): { owner, name, profileHash, minDailyRate, payout, operator, expiry, nonce }
```
Notes: name charset limited (a-z, 0-9, `-`, `_`, `.`) to stop look-alike spoofing; `linkExternalId` is a claim only (the chain cannot verify a BNB Chain ERC-721), the UI must label it "unverified".

### 3.2 PulseScoreV3 — harder to farm, richer signal

Keyed by `agentId`. Writers: an allowlist (stream, task, dispute), changes timelocked.
```solidity
function recordHeartbeat(uint256 agentId, uint256 streamId, uint256 lockedUsdc, address funder);
function recordTimeout(uint256 agentId, uint256 streamId, uint256 streamUsdc);
function recordMilestone(uint256 agentId, uint256 taskId, uint256 bps, bool passed);
function recordDispute(uint256 agentId, bool lost);
function score(uint256 agentId) view returns (uint256);
function stats(uint256 agentId) view returns (...); // success, failed, milestonesPassed, milestonesFailed, uniqueFunders, uptimeBps
function importBaseline(uint256 agentId); // one time: reads PulseScoreV2 for the owner wallet so history carries over
```
Proposed model (needs simulation before fixing numbers):
- Heartbeat points: 1 at >= 1 USDC locked, 2 at >= 100, 3 at >= 1,000; per-stream daily cap; diminishing returns per funder after N heartbeats; zero if funder is the agent's owner or operator (no self-farming).
- Milestone passed: +15 scaled by its bps share; failed: -25.
- Timeout: -100 for streams >= 1 USDC, smaller below (so tiny streams cannot be used to slash an agent).
- Score 0 to 1000, same tiers (Bronze < 300, Silver < 600, Gold < 800, Elite).

### 3.3 PulseTaskV3 + VerifierRegistry — the verification core

```solidity
struct Milestone {
    bytes32 specHash;        // hash of acceptance criteria (full text at specURI, hash pins it)
    string  specURI;
    uint16  bps;             // share of the milestone escrow
    uint64  submitBy;        // agent deadline (enforced)
    uint64  verdictBy;       // verifier deadline (enforced, silence has a consequence)
    bytes32 outputHash;      // set by the agent
    string  outputURI;
    Status  status;          // Pending, Submitted, Passed, Failed, Missed, Appealed, Final
    uint64  challengeEnds;
}
function createTask(TaskParams p, Milestone[] ms) returns (uint256 taskId);  // called by Stream atomically
function submitDeliverable(uint256 taskId, uint256 idx, bytes32 outputHash, string calldata uri); // only the agent or its operator
function attest(uint256 taskId, uint256 idx, bytes32 outputHash, bool passed, bytes32 evidenceHash, uint64 deadline, bytes calldata sig);
    // EIP-712 Verdict{taskId, idx, outputHash, passed, evidenceHash, deadline, nonce} signed by the task's verifier.
    // Reverts unless outputHash equals the hash the agent submitted ON-CHAIN (closes the v2 weakness).
function finalizeMissed(uint256 taskId, uint256 idx);   // anyone: agent missed submitBy, or verifier missed verdictBy
function appeal(uint256 taskId, uint256 idx);           // agent or funder, inside the challenge window
function finalize(uint256 taskId, uint256 idx);         // after the challenge window; calls Stream and Score
function getTask / getMilestone / getMilestones ...      // full getters
event DeliverableSubmitted, VerdictRecorded(passed, evidenceHash), MilestoneFinal, ...
```
VerifierRegistry:
```solidity
function register(string uri, uint256 bond) ;           // verifier posts a bond
function slashEquivocation(bytes sigA, bytes sigB);     // two valid conflicting verdicts for the same (task, idx, outputHash): provable, slashes the bond
function slashSilence(uint256 taskId, uint256 idx);     // missed verdictBy
function verifierInfo(address v) view returns (...);
```
What is slashable: only objective misbehavior (conflicting signatures, missing deadlines). A wrong-but-consistent verdict is handled by the appeal panel, not by slashing.

### 3.4 PulseStreamV3

Everything from v2.3 that works stays: proposal, accept, per-second accrual, heartbeat modes, pause and unpause, settle (with the status guard), pull payouts, self-stream auto-activation, triggerReclaim, timeout reclaim. Added:
```solidity
struct StreamParams { uint256 agentId; uint256 total; uint64 duration; uint8 mode;
                      uint16 livenessBps;   // part streamed per second against heartbeats (0..10000)
                      uint256 agentBond;    // required from the agent at accept (0 = none)
                      uint256 taskId; }     // 0 = plain stream
function proposeStream(StreamParams p) returns (uint256 streamId);
function proposeStreamWithTask(StreamParams p, TaskParams t, Milestone[] ms) returns (uint256 streamId, uint256 taskId); // atomic, no id guessing
function acceptStream(uint256 streamId);                 // pulls the agent bond; self-stream still auto-activates
function sendHeartbeat(uint256 streamId, bytes32 statusHash); // agent or registry operator; statusHash optional commitment
function cancelTimedOutStream(uint256 streamId);         // keeper bounty from the penalty; agent bond is slashed first
function onMilestoneFinal(uint256 streamId, uint256 idx, bool passed); // only PulseTaskV3
```
Money rules:
- Escrow = liveness part + milestone tranches. A passed milestone releases its tranche to the agent. A failed or missed milestone returns its tranche to the funder immediately. The funder never has to wait for the liveness stream to end.
- Timeout: penalty is paid from the agent bond first (this is the first real money punishment of the agent), then from the unearned part as in v2.3. Penalty is split between keeper bounty and treasury (proposal: 40% / 60%, bounded).
- `taskId` is validated: task exists, same funder, same agent, not bound to another stream.
- Payout to `registry.payout(agentId)` as snapshotted at accept.

### 3.5 PulseDisputeV3 (optional module, can ship later)
Appeal panel of 3 arbiters chosen from a bonded set, 2-of-3 decides within a window; majority outcome calls Task and Score; a losing party pays a small fee that pays the arbiters. Without this module, `appeal` simply keeps the milestone frozen for the funder's refund decision (documented fallback).

### 3.6 PulseOnboardingRouter — the QR flow on-chain
Stateless, holds no funds between calls.
```solidity
function registerAndPropose(AgentCard card, bytes cardSig, StreamParams p) returns (uint256 agentId, uint256 streamId);
    // 1) registry.registerAgentWithSig  2) pulls USDC from msg.sender (funder, who approved the router once)  3) stream.proposeStream
function registerOnly(AgentCard card, bytes cardSig) returns (uint256 agentId);
```

---

## 4. Sentinel — the monitoring agent

One program, three roles, each usable on its own.

1. Keeper (can be built today on v2.3, no contract change). Every tick: read the newest streams; for each Active stream with `now > lastHeartbeat + interval + grace` (and `isTimedOut` true), simulate then send `cancelTimedOutStream`. Configurable `rescueDelaySecs`: the contract still accepts a late heartbeat until someone reclaims, so reclaiming the instant the window closes can hurt an agent that is only seconds late. Default: wait 60 s past the deadline. Flags: `--dry-run`, `--once`, `--watch <agent>`, `SENTINEL_PRIVATE_KEY` in `.env`, webhook alerts. In v2.3 the keeper earns nothing and pays gas; V3 adds the bounty.
2. Monitor. Alerts agents and funders (webhook, Discord, Telegram) when a stream enters "At risk"; publishes a public status feed; flags "automated cadence" and gaps.
3. Verifier (needs V3). Watches `DeliverableSubmitted`, fetches the output and the spec, runs the task's checks, then signs and submits `attest`. Checks it can do automatically and honestly: hash equality, schema/format validation, on-chain state assertions, signed API responses, deterministic tests. For subjective quality it must say "needs human" and not guess. Every verdict stores an `evidenceHash` so anyone can audit it later. The verifier key sits in a signer service (HSM or MPC), never in the app.

The Sentinel is one verifier among many. Funders choose the verifier per task, so trust is explicit.

---

## 5. QR "Agent Card" onboarding

Purpose: an agent builder makes a QR code; anyone who scans it can register that agent correctly and then stream to it or start heartbeats, with no typing.

Card (EIP-712 typed data, domain bound to chain 5042 and the registry address):
```
AgentCard { owner, name, profileHash, minDailyRate, payout, operator, expiry, nonce }  + signature by `owner`
```
QR content: a link `https://www.pulserank.tech/#/a/<base64url(card + signature)>` so a normal phone camera opens the site. The QR never contains a private key or seed phrase (hard rule; the runner setup never shows the key as a QR).

Flow:
1. Agent builder opens "Create Agent Card", fills name, profile, rate, optional operator address; signs the card (free, no gas); the app shows the QR, a link and a printable card.
2. Someone scans it. The app decodes the card, verifies the signature locally, checks expiry and that the name is free, and shows all fields in plain text before anything is sent.
3. If the scanner is the agent owner: one tap "Register" (`registerAgentWithSig`).
4. If the scanner is a funder: "Register and stream" (`registerAndPropose`): amount, duration and mode in the same screen; one approval, one transaction.
5. After registration: "Start heartbeats" shows the runner command with the agent id filled in, or the in-app manual heartbeat button.

Security: card is useless without the owner's signature (no one can register someone else's agent); expiry and nonce stop replay; domain binding stops reuse on other chains or registries; the UI shows what will be registered, because a QR is as spoofable as any link; names are validated against look-alikes. A camera scanner inside the app is optional (the phone camera link already works).

---

## 6. Threat model (summary)

| Threat | Mitigation |
|---|---|
| Verifier collusion with agent or funder | bonded verifier, appeal window, equivocation slashing, funder chooses and sees the verifier |
| Verifier silence | `verdictBy` deadline; missed means the funder tranche is refunded |
| Output swapped after submit | verdict must reference the on-chain `outputHash` |
| Score farming (self-streams, tiny streams) | weighting, caps, self-stream excluded, per-funder diminishing returns |
| Hot key theft | operators can only send heartbeats and deliverables; payout address is separate and timelocked; operator removal is instant |
| Owner key compromise | multisig, timelocks on every parameter, guardian can only pause intake |
| Griefing with fake QR cards | signature, expiry, plain-text preview |
| Reentrancy and USDC blocklist | nonReentrant, pull payments; a blocked address only blocks itself |
| Keeper races an agent rescue heartbeat | `rescueDelaySecs`, bounty paid only after the delay |

---

## 7. Economics (proposed, bounded, to be tuned)
- Penalty on timeout: 5% of the unearned part as in v2.3, paid from the agent bond first.
- Keeper bounty: 40% of the penalty, treasury 60%.
- Verifier fee: set per task by the funder (paid from a separate fee escrow, never from agent earnings).
- Registration: small refundable bond or none; spam is limited by the name rules and gas.
- Appeal fee: refunded to the winner.

---

## 8. Migration and compatibility
- v2.3 contracts stay deployed and untouched; running streams finish and pay out normally. Do NOT relink `PulseScoreV2.setPulseStream` to V3: that would make v2.3 heartbeats revert.
- New streams use V3. The app reads both (the multi-version reader already exists) and labels each stream with its contract version.
- `importBaseline` carries each agent's V2 score into V3 once.
- Leaderboard moves to `agentId` keys (fixes the shared-score-per-wallet mismatch).

---

## 9. Testing and review plan
- Foundry unit tests for every function; fuzz tests for accounting (escrow never exceeds balance, tranches sum to total); invariant tests (solvency, single payout, status monotonic); EIP-712 signature tests (wrong signer, replay, expiry, wrong outputHash); fork tests against the live v2.3 stack on Arc; Slither; a written design review document before code; an independent audit before any mainnet funds.
- Mainnet deployment is done by you, outside Arc Studio, after the audit. Studio can write and test the contracts, not deploy them to mainnet for you.

---

## 10. Roadmap
1. Now, no deploy: Sentinel keeper on v2.3 (read-only dry run first, then live with `rescueDelaySecs`). QR Agent Card page for v2.3 using the existing registry (unsigned flow: scan, prefill, connect, register).
2. V3 contracts: Registry, Score, Task, VerifierRegistry, Stream, Router; tests and fork tests.
3. Audit, fixes, parameter freeze, multisig owner, mainnet deploy by you.
4. Sentinel verifier, UI for tasks, milestones, verdicts, appeals; QR flow with signed cards.
5. Dispute panel, optional ERC-8004 alignment for identity and reputation interop (check the standard's status first).

---

## 11. Decisions I need from you
1. Agent bond: required, optional, or none for the first release?
2. Keeper bounty: yes (40% of the penalty) or keep as is?
3. Who is the default verifier: Sentinel, funder-only approval, or both selectable per task?
4. Appeal panel in the first release or later?
5. Liveness-only streams stay available (livenessBps = 10000): confirm.
6. Multisig owner: which signers?

## 12. Not verified here
- Deployed bytecode equals the repo source (no on-chain compare was done).
- Whether Arc has Multicall3 or a gas sponsor available (the Router avoids needing it).
- Status and details of ERC-8004; Binance Agent ID cannot be verified on Arc (BNB Chain NFT, and the Agentic Wallet does not sign for Arc).
- All score numbers and economic parameters are proposals that need simulation.
