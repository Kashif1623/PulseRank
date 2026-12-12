## Implementation Plan: Mobile and PC layout, Circle wallet as owner now, upgradeable-by-design registries

### Summary
1. Make the PulseRank dApp usable on phones and PCs.
2. Keep the current Circle developer-controlled wallet (0x1BC3...82E8) as owner for now; hand over to a multisig later with the two-step handover command (already rehearsed on Arc Testnet).
3. Build the Card Registry and Receipt Registry so fixes and additions do not need a new contract address: non-custodial UUPS proxies behind a timelock, plus data-driven schemas.

### Findings (code only, no screenshots yet)
- src/App.tsx header puts logo, tour button, language selector and Connect in one row; crowded at 360 px.
- TabBar now has 5 tabs (Agent Card added) in a nowrap row; overflows on small phones.
- Content is capped at max-w-4xl; wasted space on large screens.
- Floating AI button, watermark and wallet modal can overlap bottom-right on mobile.

### Architecture
- Mobile: bottom tab bar with safe-area padding, compact header (logo + Connect, other items in a small menu), 44 px tap targets, cards instead of tables, floating items lifted above the bar.
- Desktop (1024 px+): wider container, Leaderboard and activity chart side by side.
- Test at 360, 390, 768 and 1280 px; first try to make the headless browser work in the sandbox (missing system libraries), otherwise ask for a phone screenshot.
- Owner: Circle wallet now, multisig later through transferOwnership + acceptOwnership. Until then: audit first, delays of at least 2 days, small amounts, pauseIntake available.
- Registries (no funds, no payable functions, no token transfers): UUPS proxy, upgrade only by owner after a timelock with events, storage gaps and storage-layout tests; schemaId registry, version and metadata fields, issuer trust lists as data.

### Files to Create/Modify
1. src/App.tsx, src/index.css, index.html, src/AiWidget.tsx, src/StreamCard.tsx, src/AgentCardPanel.tsx, src/Docs.tsx: responsive layout.
2. contracts/records/PulseCardRegistry.sol, PulseReceiptRegistry.sol (upgradeable, schema-driven).
3. contracts/test/records/*.t.sol: unit, fuzz and upgrade tests.
4. README.md, docs/V3-REPORT.md.

### Build Sequence
1. Responsive layout, verified with a real browser render if possible.
2. Registries: write, test, review, Slither, testnet deploy and live test.
3. Lint, typecheck, build, report; push only on the owner's OK.

### Done When
- No horizontal scroll or clipped controls at 360 px; desktop uses the width.
- Wallet modal, tour and AI button never overlap.
- A new schema or an implementation upgrade works on the same address, proven by tests.
- Lint, typecheck, build and tests pass.

### Honest limits
- Upgradeable means trusting whoever can upgrade; timelock, events and a multisig reduce that risk but do not remove it.
- The Circle credentials protect the owner wallet and must be guarded like a multisig.
- Mobile fixes so far come from reading code, not from seeing the screen.
