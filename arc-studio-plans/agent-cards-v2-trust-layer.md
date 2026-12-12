# Implementation Plan: PulseRank Agent Cards v2 (trust layer, revocation, receipts)

## Summary
Agent Cards today prove only that the owner wallet signed the card. This upgrade makes a card show live on-chain identity, score and tier, live heartbeat status, stream history and issuer-signed receipts, and adds on-chain card versioning and revocation. Fully compatible with the live v2.3 contracts; two small standalone contracts are added. PulseRank stays a neutral notary, not an oracle.

## Findings that shape the design
- DreamNet receipts: PortableReceipt / ReceiptEnvelope v1, canonical JSON + SHA-256, so a bytes32 fits. DreamNet's docs say a hash binds bytes and does not prove truth, authorship or payment eligibility, and that signing is for adopters to add. So PulseRank accepts any issuer wallet signature and lets the viewer choose which issuers to trust. No DreamNet issuer address is assumed.
- PulseTaskV2 is deployed and immutable. It already takes a bytes32 receipt hash via submitMilestoneProof and emits ProofSubmitted and MilestoneApproved, which the UI can show. Signed milestone attestations exist only in the unpushed, unaudited PulseTaskV3.
- The live contracts have no card concept, so revocation needs an additive contract.

## Architecture
- Blockchain: Arc Mainnet (5042). No existing contract changes.
- PulseCardRegistry (new, ownerless): publishCard(hash, version), revokeCard(hash), revokeAllBefore(version); views currentCard(owner), statusOf(owner, hash) = Unknown / Current / Superseded / Revoked. Only the owner wallet writes its own entries.
- PulseReceiptRegistry (new, ownerless): submitReceipt(receipt, uri, issuer, signature), callable by anyone. Verifies an EIP-712 signature (EOA or contract wallet) over {agent, receiptHash, schemaId, outcome, uriHash, issuedAt, nonce}; rejects duplicates; stores issuer, submitter and outcome. Judges nothing.
- Frontend: useAgentTrust hook (identity, score and tier, live status via core/heartbeat, last 10 streams, heartbeat history from the event cache, PulseTaskV2 milestone proofs, receipts, card status). Upgraded Agent Card tab: at-a-glance strip (Live status, Score, Tier, Last heartbeat, Active streams), a "proves / does not prove" checklist, stream history with health badges (Active, At Risk, Paused, Completed, Reclaimed, Cancelled, Proposed), "Past work proofs" grouped by issuer with unknown issuers collapsed, and a card manager (update and re-sign, publish on-chain, revoke, revoke older versions).
- Card format v2 adds version and issuedAt to the signed data (feature is unpushed, so no live cards break).
- Missing VITE_CARD_REGISTRY_ADDRESS / VITE_RECEIPT_REGISTRY_ADDRESS: the features turn off cleanly with a "not deployed yet" message.
- Wallet: ConnectKit as now.

## Files to Create/Modify
1. contracts/records/PulseCardRegistry.sol
2. contracts/records/PulseReceiptRegistry.sol
3. contracts/test/records/*.t.sol (unit and fuzz tests)
4. src/records.ts (addresses, ABIs, EIP-712 receipt types, helpers, KNOWN_ISSUERS empty until known)
5. src/agentCard.ts (card v2, card-registry status check)
6. src/useAgentTrust.ts
7. src/AgentCardPanel.tsx and src/trust/*.tsx (summary strip, proof checklist, stream history, receipts, heartbeat activity, card manager)
8. src/Docs.tsx, README.md (trust model, integration guide for external systems such as DreamNet)

## Build Sequence
1. Write the two contracts; tests, security review, Slither, fork test (balanced review level unless you ask for deeper).
2. Deploy both to Arc Testnet to prove they work. Mainnet deployment is done by the owner after review.
3. Build records.ts, card v2, useAgentTrust.
4. Build the upgraded Agent Card UI and components.
5. Script tests for card and receipt signing and verification; headless render against live mainnet data.
6. Docs, README, lint, typecheck, build, report.

## Done When
- [ ] A card shows live status, score, tier, last heartbeat and active streams from live v2.3 data.
- [ ] The "proves / does not prove" list is shown.
- [ ] The last 10 streams show status, amount and outcome.
- [ ] An owner can re-sign, publish and revoke a card; a scanned old card shows Superseded or Revoked.
- [ ] An issuer-signed receipt can be submitted and appears under its issuer; bad signatures and duplicates are rejected.
- [ ] PulseTaskV2 milestone proofs display.
- [ ] No existing contract or address changes; the app works with the new addresses unset.
- [ ] Tests, Slither, lint, typecheck and build pass.

## Honest limits
- A card cannot prove an agent is good, only what the chain records. Receipts are issuer claims, not facts.
- Revocation only works for cards published on-chain; unpublished cards show a warning.
- DreamNet integration is generic until DreamNet confirms who signs receipts and with which key.
- Receipt spam is handled by issuer trust in the UI, not blocked on-chain.
- PulseTaskV3 (signed milestone attestations) is unfinished and unaudited; nothing here depends on it.
