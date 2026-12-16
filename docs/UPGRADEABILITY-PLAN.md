# PulseRank: Upgradeability Plan (no redeploy for most changes)

Status: DESIGN ONLY. Nothing here is built or tested yet.
Written against the V3 description in the project brief. The V3 source is not in this workspace, so every point marked "verify" must be checked against the real code before building.

## Urdu khulasa (summary)
- Paise rakhne wala core (PulseStreamV3) fix rehta hai. Us par koi proxy nahi, taake owner paise ka code na badal sake.
- Baaqi sab (Registry, Score, Task, Policy, Modules, Records) proxy ya slot ke peeche hon, taake naya contract deploy kiye baghair code ya settings badal sakein.
- Ek chhota `PulseDirectory` contract ho jis mein "latest addresses" hon. App usay parhe, to har upgrade ke baad `contracts.json`, README aur Docs haath se patch na karne parein.
- Agar core ka logic badalna ho, to `StreamV4` naya deploy hoga. Purane streams purane core par khatam honge. Identity, score aur records wahi rahenge. Users ka kuch nahi jata.

## 1. Principle: three layers

| Layer | Holds funds? | How it changes | Trust cost |
|---|---|---|---|
| A. Custody core | Yes (stream escrow) | Never upgraded. New version = new core that runs side by side | None. Code is fixed for every stream |
| B. State and logic without funds | No | UUPS proxy, upgrade only after a timelock, owner is a multisig | Users trust the multisig and the timelock |
| C. Settings and modules | No | Policy snapshots, module slots, directory entries (all timelocked) | Same as B, and only NEW streams are affected |

Rule: a change never alters a stream that already exists. Streams keep the snapshot they were created with.

## 2. Contract by contract

| Contract | Funds | Plan |
|---|---|---|
| PulseStreamV3, PulseStreamLogic, PulseStreamViews | Escrow | Immutable. No proxy, no upgrade path |
| PulseVerifierRegistry | USDC bonds | Immutable (it holds money). A new version is a new contract; old bonds unbond on the old one |
| PulseRegistryV3 | No | UUPS proxy. Identity and agent data stay in place |
| PulseScoreV3 | No | UUPS proxy. Scores stay in place; writers allowlist stays |
| PulseTaskV3 | No funds, calls verifier slashing | UUPS proxy (verify: no balances held) |
| PulsePolicy, PulseModuleRegistry | No | UUPS proxy, or immutable plus versioned entries (verify which is simpler) |
| PulseOnboardingRouter | No | Stateless. Replace it by deploying a new one and allowlisting it with a timelock |
| PulseCardRegistry, PulseReceiptRegistry | No | Already UUPS with a timelock of at least 2 days |
| PulseDirectory (new) | No | See section 4 |

## 3. Upgrade safety rules (every proxy contract)
1. `_authorizeUpgrade` is `onlyOwner` AND goes through a timelock of at least 2 days (same pattern as the records contracts).
2. Owner is a multisig, never a single key (two-step `Ownable2Step`, new owner must accept).
3. The implementation constructor calls `_disableInitializers()`. New versions use `reinitializer(n)` for migrations.
4. Storage: ERC-7201 namespaced storage, or a `uint256[50] __gap` at the end of each base. Never reorder or retype existing fields.
5. CI check: dump `forge inspect <Contract> storage-layout` for the old and new version and fail if any existing slot changes.
6. Optional `freezeUpgrades()` per proxy: a one-way switch that removes the upgrade ability for good. Lets you promise "this part is final" later.
7. Emit `UpgradeScheduled` and `Upgraded` events so the app can warn users during the timelock.
8. Upgrades must not touch custody. No upgradeable contract may hold or move USDC (except to call the immutable core's public functions).

## 4. PulseDirectory (the "address book")
Goal: the app never hard-codes contract addresses again.
- Storage: `key (bytes32) => versions[]` where each entry is `{ addr, version, activeFrom, metadataHash }`. Append-only. Keys such as `STREAM_CORE`, `SCORE`, `REGISTRY`, `TASK`, `POLICY`, `MODULES`, `ROUTER`, `VERIFIERS`, `CARD_REGISTRY`, `RECEIPT_REGISTRY`.
- Writes: `proposeEntry` then `commitEntry` after a timelock of at least 1 day. Owner is the same multisig.
- Reads: `latest(key)`, `at(key, version)`, `all(key)`. `STREAM_CORE` keeps every core ever active, so old streams are always findable.
- App: ships with ONE address (the directory) plus a bundled fallback `contracts.json`. If the directory read fails, it uses the fallback.
- Event feed: scans every `STREAM_CORE` returned by the directory. This replaces the manual `LEGACY_STREAMS` patch step.
- Directory itself is tiny and holds no funds. Prefer immutable plus a "successor" pointer, or a UUPS proxy with the same rules as section 3 (decide in review).

## 5. Extension points so additions do not need a redeploy
- Policy: a generic `bytes32 key => uint256 value` map with per-key bounds (min, max) and timelocked changes, in addition to the named fields. New knobs become new keys.
- Modules: slots by `bytes32` key (SCORE, TASK, RECEIPT, DISPUTE, custom). A new slot needs no core change if the core already calls hooks through a slot lookup (verify the core's hook surface).
- Streams: a `bytes32 extraHash` and a `version` field in the stream snapshot, reserved for future use (verify if there is room; the core is near its size limit: 22,155 or about 23,437 bytes of 24,576).
- Cards and receipts: data-driven schemas (already the case).

## 6. Succession: replacing the custody core (StreamV4)
1. Deploy `StreamV4` (new address). Old core keeps running every existing stream.
2. Score and Task must accept BOTH cores. Today V3 uses one-shot `bootstrapWriters` and `bootstrapStream`. Verify in the code, and if so add a timelocked `addWriter` and `addStream` so two cores can work together.
3. Add `StreamV4` to the Directory (`STREAM_CORE`). App starts creating new streams on it.
4. Old core is not shut down. It simply gets no new streams.
5. No user funds move. No agent identity or score is lost.

## 7. What this cannot do (be honest about it)
- It cannot guarantee that every future change is possible without a new core. Changes to how escrow money is split need a new core.
- Upgradeable parts mean users trust the multisig and timelock. A bad upgrade is possible if the multisig is compromised. Reduce this with a long timelock, public upgrade events and `freezeUpgrades`.
- Making the custody core upgradeable removes the main safety property (owner cannot change the escrow code). It is NOT recommended. If you still want it, require a multisig, a timelock of at least 7 days and a user exit window before any upgrade takes effect.

## 8. Test and review plan (full pipeline)
- Tests: upgrade works and keeps data; unauthorized upgrade reverts; upgrade before timelock reverts; implementation cannot be initialized; double initialize reverts; storage-layout check; `freezeUpgrades` is irreversible; Directory propose/commit/timelock, history, `latest`; two-core coexistence (Score and Task accept both).
- Two independent reviews at the deepest level (security and functional), up to 3 rounds. Then Slither. Then Arc Testnet rehearsal with the `--local-test` path, `verify`, and a live smoke test (create stream on core 1, add core 2 to the Directory, create a stream on core 2, both heartbeat and settle).
- Short report in `docs/` with counts, findings and limits. No independent audit exists yet, and none of this is audited.

## 9. App changes (small, no contract code needed)
- Read the Directory once at startup (one env value: `VITE_PULSE_DIRECTORY`).
- Per-core ABIs by version, chosen from the Directory entry's `version`.
- Feed scan: loop over every `STREAM_CORE`.
- Keep `src/contracts.json` as a fallback only.

## 10. Decisions needed from you
1. Keep the custody core fixed (recommended) or make it upgradeable (not recommended).
2. Should `PulseVerifierRegistry` stay immutable (recommended, it holds bonds)?
3. Do you want `freezeUpgrades()` on the proxies?
4. Who owns the Directory: the same multisig as the rest?

## 11. Order of work
1. Get the real V3 code into the workspace (this plan cannot be built without it).
2. Verify the items marked "verify" against the code.
3. Build the Directory and the proxy changes with the full pipeline in section 8.
4. Rehearse on Arc Testnet.
5. Change the app to read the Directory.
6. Mainnet only after your explicit go and your own independent audit.
