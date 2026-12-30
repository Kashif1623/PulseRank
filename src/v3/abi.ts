/**
 * The slice of the PulseStreamV3 and PulseRegistryV3 ABIs the Funder screen uses. Written by hand from
 * contracts/v3/IPulseV3.sol (the contracts are not changed); tests/v3/write.test.ts pins every function selector to the
 * value the compiler reports, so a typo here fails a test instead of a transaction.
 */
import { parseAbi } from "viem";

/** StreamParams: a plain (liveness-only) stream is livenessBps 10000 with no agent bond. */
export const streamParamsComponents = [
  { name: "agentId", type: "uint256" },
  { name: "totalAmount", type: "uint256" },
  { name: "durationSecs", type: "uint64" },
  { name: "mode", type: "uint8" },
  { name: "livenessBps", type: "uint16" },
  { name: "agentBond", type: "uint256" },
] as const;

const streamComponents = [
  { name: "funder", type: "address" },
  { name: "agentId", type: "uint256" },
  { name: "payout", type: "address" },
  { name: "totalAmount", type: "uint256" },
  { name: "durationSecs", type: "uint64" },
  { name: "mode", type: "uint8" },
  { name: "livenessBps", type: "uint16" },
  { name: "agentBond", type: "uint256" },
  { name: "livenessTotal", type: "uint256" },
  { name: "milestoneTotal", type: "uint256" },
  { name: "ratePerSecX18", type: "uint256" },
  { name: "startTime", type: "uint256" },
  { name: "lastHeartbeat", type: "uint256" },
  { name: "earnedAmount", type: "uint256" },
  { name: "pausedAt", type: "uint256" },
  { name: "pausedDuration", type: "uint256" },
  { name: "heartbeatInterval", type: "uint256" },
  { name: "gracePeriod", type: "uint256" },
  { name: "taskId", type: "uint256" },
  { name: "status", type: "uint8" },
  { name: "policyId", type: "uint256" },
  { name: "penaltyBps", type: "uint16" },
  { name: "keeperBountyBps", type: "uint16" },
  { name: "keeperFixedFee", type: "uint256" },
  { name: "scoreModule", type: "address" },
  { name: "taskModule", type: "address" },
  { name: "disputeModule", type: "address" },
  { name: "receiptModule", type: "address" },
  { name: "scoreVersion", type: "uint256" },
  { name: "taskVersion", type: "uint256" },
  { name: "disputeVersion", type: "uint256" },
  { name: "receiptVersion", type: "uint256" },
  { name: "treasury", type: "address" },
] as const;

const errorFragments = parseAbi([
  "error ZeroAddress()",
  "error InvalidMode()",
  "error InvalidBps()",
  "error InvalidDuration()",
  "error AmountTooLow()",
  "error AgentInactive()",
  "error NotAuthorized()",
  "error UnknownStream(uint256 streamId)",
  "error WrongStatus()",
  "error IntakePaused()",
  "error HeartbeatTooEarly()",
  "error StreamNotTimedOut()",
  "error NoPayout()",
]);

const registryErrors = parseAbi([
  "error InvalidName()",
  "error NameTaken(bytes32 name)",
  "error UnknownAgent(uint256 agentId)",
  "error NotAgentOwner()",
  "error InvalidOperator()",
  "error OperatorLimit()",
  "error SignatureExpired()",
  "error NonceUsed()",
  "error InvalidSignature()",
]);

/** The signed card the registry accepts (EIP-712 type AgentCard, nine fields). */
export const agentCardComponents = [
  { name: "owner", type: "address" },
  { name: "name", type: "bytes32" },
  { name: "profileURI", type: "string" },
  { name: "profileHash", type: "bytes32" },
  { name: "minDailyRate", type: "uint256" },
  { name: "payout", type: "address" },
  { name: "operator", type: "address" },
  { name: "expiry", type: "uint64" },
  { name: "nonce", type: "bytes32" },
] as const;

export const streamV3Abi = [
  {
    type: "function", name: "proposeStream", stateMutability: "nonpayable",
    inputs: [{ name: "p", type: "tuple", components: streamParamsComponents }],
    outputs: [{ name: "streamId", type: "uint256" }],
  },
  { type: "function", name: "pauseStream", stateMutability: "nonpayable", inputs: [{ name: "streamId", type: "uint256" }], outputs: [] },
  { type: "function", name: "unpauseStream", stateMutability: "nonpayable", inputs: [{ name: "streamId", type: "uint256" }], outputs: [] },
  { type: "function", name: "settleStream", stateMutability: "nonpayable", inputs: [{ name: "streamId", type: "uint256" }], outputs: [] },
  {
    type: "function", name: "getStream", stateMutability: "view",
    inputs: [{ name: "streamId", type: "uint256" }],
    outputs: [{ name: "", type: "tuple", components: streamComponents }],
  },
  { type: "function", name: "acceptStream", stateMutability: "nonpayable", inputs: [{ name: "streamId", type: "uint256" }], outputs: [] },
  { type: "function", name: "sendHeartbeat", stateMutability: "nonpayable", inputs: [{ name: "streamId", type: "uint256" }, { name: "statusHash", type: "bytes32" }], outputs: [] },
  { type: "function", name: "triggerReclaim", stateMutability: "nonpayable", inputs: [{ name: "streamId", type: "uint256" }], outputs: [] },
  { type: "function", name: "cancelTimedOutStream", stateMutability: "nonpayable", inputs: [{ name: "streamId", type: "uint256" }], outputs: [] },
  { type: "function", name: "cancelProposal", stateMutability: "nonpayable", inputs: [{ name: "streamId", type: "uint256" }], outputs: [] },
  { type: "function", name: "claimPayout", stateMutability: "nonpayable", inputs: [], outputs: [] },
  { type: "function", name: "pendingPayouts", stateMutability: "view", inputs: [{ name: "account", type: "address" }], outputs: [{ name: "", type: "uint256" }] },
  { type: "function", name: "isTimedOut", stateMutability: "view", inputs: [{ name: "streamId", type: "uint256" }], outputs: [{ name: "", type: "bool" }] },
  { type: "function", name: "nextStreamId", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "uint256" }] },
  // Emitted by the core when a stream is funded (the receipt log that carries the new stream id).
  {
    type: "event", name: "StreamFundingReceipt",
    inputs: [
      { name: "streamId", type: "uint256", indexed: true },
      { name: "funder", type: "address", indexed: false },
      { name: "agentId", type: "uint256", indexed: false },
      { name: "agentOwner", type: "address", indexed: false },
      { name: "token", type: "address", indexed: false },
      { name: "totalAmount", type: "uint256", indexed: false },
      { name: "durationSecs", type: "uint64", indexed: false },
      { name: "mode", type: "uint8", indexed: false },
      { name: "taskId", type: "uint256", indexed: false },
      { name: "policyId", type: "uint256", indexed: false },
      { name: "penaltyBps", type: "uint16", indexed: false },
      { name: "requiredBond", type: "uint256", indexed: false },
      { name: "timestamp", type: "uint256", indexed: false },
    ],
  },
  ...errorFragments,
] as const;

export const registryV3Abi = [
  { type: "function", name: "getAgentsByOwner", stateMutability: "view", inputs: [{ name: "account", type: "address" }], outputs: [{ name: "", type: "uint256[]" }] },
  {
    type: "function", name: "getAgent", stateMutability: "view",
    inputs: [{ name: "agentId", type: "uint256" }],
    outputs: [{
      name: "", type: "tuple",
      components: [
        { name: "name", type: "bytes32" }, { name: "owner", type: "address" }, { name: "payout", type: "address" },
        { name: "profileURI", type: "string" }, { name: "profileHash", type: "bytes32" }, { name: "minDailyRate", type: "uint256" },
        { name: "registeredAt", type: "uint64" }, { name: "active", type: "bool" },
      ],
    }],
  },
  { type: "function", name: "isAuthorizedFor", stateMutability: "view", inputs: [{ name: "agentId", type: "uint256" }, { name: "who", type: "address" }], outputs: [{ name: "", type: "bool" }] },
  { type: "function", name: "payoutOf", stateMutability: "view", inputs: [{ name: "agentId", type: "uint256" }], outputs: [{ name: "", type: "address" }] },
  { type: "function", name: "agentIdByName", stateMutability: "view", inputs: [{ name: "name", type: "bytes32" }], outputs: [{ name: "", type: "uint256" }] },
  {
    type: "function", name: "registerAgent", stateMutability: "nonpayable",
    inputs: [{ name: "name", type: "bytes32" }, { name: "uri", type: "string" }, { name: "profileHash", type: "bytes32" }, { name: "minDailyRate", type: "uint256" }, { name: "payout", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function", name: "registerAgentWithSig", stateMutability: "nonpayable",
    inputs: [{ name: "card", type: "tuple", components: agentCardComponents }, { name: "sig", type: "bytes" }],
    outputs: [{ name: "agentId", type: "uint256" }],
  },
  {
    type: "function", name: "isValidCardSignature", stateMutability: "view",
    inputs: [{ name: "card", type: "tuple", components: agentCardComponents }, { name: "sig", type: "bytes" }],
    outputs: [{ name: "", type: "bool" }],
  },
  { type: "function", name: "addOperator", stateMutability: "nonpayable", inputs: [{ name: "agentId", type: "uint256" }, { name: "op", type: "address" }], outputs: [] },
  {
    type: "event", name: "AgentRegistered",
    inputs: [
      { name: "agentId", type: "uint256", indexed: true }, { name: "owner", type: "address", indexed: true }, { name: "name", type: "bytes32", indexed: true },
      { name: "payout", type: "address", indexed: false }, { name: "profileURI", type: "string", indexed: false }, { name: "profileHash", type: "bytes32", indexed: false },
      { name: "minDailyRate", type: "uint256", indexed: false },
    ],
  },
  ...registryErrors,
] as const;
