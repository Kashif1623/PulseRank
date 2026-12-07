/**
 * Feature flags. Anything switched off here stays in the repo but is not shown or loaded,
 * so it can be switched on later without a rewrite.
 *
 *  tasks      PulseTaskV2 milestones (the contract is deployed; the UI always funds with taskId 0).
 *  disputes   Dispute flow (the dispute contract address is not set on-chain yet).
 *  rewards    Weekly agent rewards (design only).
 */
export const FEATURES = {
  tasks: false,
  disputes: false,
  rewards: false,
} as const;
