# Card Registry and Receipt Registry report

Two small, non-custodial UUPS contracts that sit next to the live PulseRank contracts. They hold no funds, change nothing in v2.3 or V3, and are written so common changes need no code upgrade.

## What they do
- **PulseCardRegistry**: an agent owner wallet publishes the hash of its signed Agent Card with a version. A newer version supersedes the older one, a card can be revoked, and `revokeAllBefore(version)` revokes every older card. `statusOf(owner, hash)` returns Unknown, Current, Superseded or Revoked.
- **PulseReceiptRegistry**: a neutral notary. Anyone can submit a receipt that an issuer signed (EIP-712, wallet or ERC-1271 contract wallet). The registry records which issuer signed which receipt hash for which agent, with duplicate and replay protection. It never judges whether a receipt is true. The UI decides which issuers to show.

## Designed to be fixed or extended without a new address
- Data-driven: a schema registry (new receipt or card kinds), version and a bounded metadata field, issuer labels as display data.
- Upgrades keep the same proxy address and all data. They are timelocked (minimum 2 days) and announced by an event: `proposeUpgrade`, wait, then `upgradeToAndCall`. Storage has reserved gaps. A new-field upgrade was tested.
- Owner today: the Circle wallet that deploys. Move it to a multisig with `handover`.

## Verification
- 193 Foundry tests pass (initialization, access, signatures including ERC-1271, tampering of every field, replay, duplicates, pagination, schemas, upgrades with state preserved, no funds, fuzz and an invariant).
- Security review (two reviewers, deepest level): no high or critical findings. Fixed: upgrade delay minimum raised from 1 hour to 2 days. Documented: nobody can stop an unsolicited token transfer to a contract address, so never send tokens to these addresses. Not done: richer error parameters (low).
- Arc Testnet rehearsal with a throwaway key (`scripts/deploy-records-circle.ts --local-test`): both implementations and proxies deployed, first schemas registered, all checks pass, a second run is idempotent. Live smoke test: card v1 Current, Superseded by v2, v2 Revoked; a signed receipt recorded; replay and a tampered receipt rejected. Addresses are in `contracts/deployments/records-arc-testnet.json`.

## Not done / yours to do
- Not deployed on mainnet. Arc Studio does not send mainnet transactions. After your own review: `bun run deploy:records plan`, then `deploy --confirm` with the Circle wallet, then `verify`, then keep the proxy addresses (the app does not read them yet; the UI that uses them is still to be built).
- The app does not read these registries yet (card revocation badge, receipt list). That UI is still to be built.
- No independent audit. Slither has not been run on these two contracts.
