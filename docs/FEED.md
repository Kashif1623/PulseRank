# Live Event Feed: how it loads

## Why it changed
Arc's public RPC allows only a few requests per second and does not support event filters (`eth_newFilter`).
The old feed opened six filter watchers and scanned the whole history with one request per contract per
9,000-block range. A new visitor could send thousands of requests in half a minute, most of them rejected
("rate limit exceeded"), and the page kept retrying.

## What it does now
1. **Snapshot.** `src/feedSnapshot.json` holds every event of the watched contracts from their first deployment up
   to a block. A first-time visitor marks that range as already read and fetches only the blocks after it.
2. **One request per range for all contracts.** The current stream, the task contract and every legacy stream are
   read together in one `eth_getLogs` (an address list), not one request per contract.
3. **One shared live poller** (`src/liveFeed.ts`): every 15 s while the tab is visible, one block-number read and,
   only if blocks arrived, one `eth_getLogs` over the new blocks. No filters.
4. **Rate limits are waited out.** A 429 retries the same range after a growing pause; ranges are only split for
   other errors, so a busy RPC never makes the page send more requests.
5. **Slower background reads.** The leaderboard stream list refreshes every 30 s; each verdict reads its agent's score
   once a minute and shares the stream list instead of polling three contracts per row.

## Order and display
Events are sorted by block number, then log index, newest first. Contract-state events only fill the feed while no
chain event is known yet. Times show the date, for example `Dec 23, 14:05:09`. "Loading older history..." is shown
only while the scan is running; when it ends the line disappears (or says how many days are shown if the snapshot
did not reach the first deployment).

## Rebuilding the snapshot
Run `bun run feed:snapshot` after a redeploy or when the snapshot is weeks old (the app reads every block after it, about
19 requests per day of age). It reads public chain data only, at the RPC's pace (about 6 minutes for the full history),
and refuses to write the file unless the whole history was read. A snapshot made for a different contract list is
ignored by the app, and `bun test tests/feed` fails until it is rebuilt.
