## Implementation Plan: production fixes (mobile wallet modal, wallet-switch reload, heartbeat chart)

### Summary
Inspection was limited to what the public pages return (no browser, no network/console view, no Vercel dashboard). Code review points to ONE main cause behind issues 2 and 3: the event feed scan restarts from scratch on every page load and takes far too long. Issue 1 needs a screenshot or emulated mobile render to fix reliably.

### What I found
- Both live pages (www.pulserank.tech, pulse-rank-ruddy.vercel.app) still show "Scanning recent blocks..." and "No activity recorded yet" (issue 3). Every agent shows the OLD plain "Alive" badge, so the deployed build looks older than GitHub main (0405138). A Vercel deployment may have failed or not triggered.
- src/feedScan.ts: scans from the contract deploy blocks (stream 29,504,956; task 29,209,925; legacy stream 29,210,038) in 20,000-block steps, one request after another. At ~2 blocks/s the head is ~6M blocks later, so 1,000+ requests on a fresh browser. It saves events and the cursor only AFTER the whole scan finishes, so any reload/tab kill/app switch loses all progress. 20,000 blocks also exceeds the public Arc RPC limit of 10,000, so it fails, waits and halves each time.
- No code calls location.reload; SIWE is not implemented, so there is no signature to persist. A reload "loop" is most likely the phone killing the heavy page while the user is in the wallet app, then restarting the scan.
- src/main.tsx uses a default QueryClient: every return from a wallet app refetches all queries at once.
- src/config.ts sets the WalletConnect appUrl to https://www.pulserank.tech for every domain; on pulse-rank-ruddy.vercel.app the metadata does not match the origin (Reown can flag/block).
- Mobile modal: ConnectKit's modal is above our overlays (tour z-index 10000, AI widget and watermark 9999); bottom-right fixed items (watermark, AI button) overlap the mobile sheet. The actual styling problem was not seen.

### Architecture
- Issue 3: scan newest-first in 9,000-block ranges, ~7 day lookback, save events + progress after EVERY batch (resume on reload); backfill older history in the background, pause while hidden; paint the chart immediately from live contract state (stream start / last heartbeat); real status text instead of a permanent "Scanning..."; max 3 parallel requests.
- Issue 2: explicit wagmi storage with fallback (session/in-memory) when localStorage is blocked; calmer QueryClient (no refetch on focus, short stale time, fewer retries) and one debounced refresh on return; pause scans/polls while hidden; handle back-forward cache restores; persist onboarding-tour dismissal; WalletConnect appUrl from the real origin; viewport-fit=cover.
- Issue 1: reproduce at 375x812 and 360x640 with a mobile emulator and fix what it shows (likely 100dvh limits, safe-area padding, hide watermark/AI button while the modal is open, scoped CSS so Tailwind base styles do not affect ConnectKit).
- Wallet: ConnectKit stays.

### Files to Create/Modify
1. src/feedScan.ts: newest-first, resumable, bounded scan with per-batch persistence.
2. src/ActivityFeed.tsx and the chart component: instant paint from contract state, honest loading/error states.
3. src/main.tsx: calmer QueryClient, visibility and bfcache handling.
4. src/config.ts: storage fallback, origin-based WalletConnect metadata.
5. src/index.css, index.html: modal and mobile layout fixes, viewport-fit=cover.
6. src/OnboardingTour.tsx: persist dismissal reliably.
7. README.md: Reown allowlist and hosting variables note.

### Build Sequence
1. Fix the scan and chart, with a script test simulating RPC rate limiting and a reload mid-scan.
2. Wallet and session fixes.
3. Reproduce and fix the mobile modal with an emulator screenshot.
4. Lint, typecheck, build, report.
5. After approval: commit, push, then re-check both live URLs after Vercel redeploys.

### Done When
- [ ] Chart shows recent heartbeats within seconds on a fresh browser with a clear loading/error line.
- [ ] Reload mid-scan resumes instead of restarting.
- [ ] Returning from a wallet app does not refetch everything at once or re-show the tour.
- [ ] WalletConnect modal fits 360px-wide phones with nothing overlapping.
- [ ] Lint, typecheck, build pass; live site shows the new badges after redeploy.

### What I need from the user
- Vercel: confirm latest commit (0405138) deployed; VITE_WALLETCONNECT_PROJECT_ID, VITE_ALCHEMY_API_KEY, VITE_ALCHEMY_ARC_MAINNET_URL set there (without Alchemy only the slow public RPC is used).
- Reown dashboard: allow pulse-rank-ruddy.vercel.app and www.pulserank.tech.
- Alchemy dashboard: allow both domains for the key.
- A screenshot of the broken mobile modal if possible.

### Honest limits
- Live network traffic and the mobile modal were not seen; reload and modal causes are inferred from code. The scan problem is certain from the code.
- Mobile browsers cannot be forced to keep a page alive; the fix is to resume and stop wasting work.
- Older history backfills slowly on first visit; a server-side index would remove that wait.

## Ready to build?
