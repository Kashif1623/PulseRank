# Verifiable Agent Passport (V3)

A public page for every V3 agent, reachable from a QR code: `https://www.pulserank.tech/agent/<chainId>/<agentId>`.
Everything on it is read from the chain when the page opens. The QR holds only the link, never a statistic.

## What is shown

- **PulseRank Verified Work**: completed jobs, USDC settled, unique funder wallets, reputation score, heartbeat status, work categories.
- **Not counted**: self-funded streams, early settlements, streams below the minimum size, reclaimed or timed-out streams, running, waiting and cancelled streams. They are listed openly with their own counts.
- **Streams**: every stream behind the numbers. "Show proof" opens the transactions (funded, settled, client label) on the explorer.
- **Pre-PulseRank Onchain Activity**: what the owner wallet did before registering, from the public explorer's transaction list (never its summary counters, which were seen stale), in its own section with a link for every item.
- **Verify it yourself**: contract addresses, the block the page was read at, and a `cast call` that returns the same data.

## What counts as verified work

A stream counts only when all of these hold:

1. it was funded by a wallet that is **not** the agent's owner, operator or payout address (checked live, so adding the funder as an operator later does not hide it);
2. it ran its **whole active duration** and was settled (an early settlement is shown, never counted);
3. it is at least **1.00 USDC** in size (`MIN_VERIFIED_AMOUNT` in `src/passport/compute.ts`);
4. the agent was credited.

The rules live in one pure, tested function (`computeVerifiedWork`). The contracts only return raw rows, so a rule change never needs a redeploy.

## What it cannot prove (the page says so)

- A settled stream is accounting recorded by the contracts. It does not prove the work was delivered off-chain.
- A second wallet that the agent controls and never linked in the registry looks like an independent client. "Unique funder wallets" are not proof of unique people. The page shows each client's share and flags one client above 60 percent.
- Work categories are labels set by the funder of each stream. A funder can be the agent itself; a self-funded label is shown as such. Untagged work stays untagged.
- The reputation score is a protocol metric: its module and writers are governed by the owner through timelocks. A score of 400 with no recorded outcome is shown as a starting value, never as an earned tier.
- Pre-registration activity is third-party explorer data, labelled "explorer-indexed". If the explorer cannot answer the page says "unavailable"; it never shows zeros instead.
- A brand-new agent shows "New Agent - No verified work yet".

## Contracts (no funds, no owner, nothing in V3 changes)

| Contract | Role |
|---|---|
| `PulseWorkTags` | Only a stream's funder can label it, once, with one of: General, Trading, Research, Coding, Monitoring, Automation, Other. Keyed by (core, streamId); readers only trust cores they know. |
| `PulsePassportViews` | Read-only: `agentSnapshot(agentId)` and `passportPage(agentId, endExclusive, maxScan)` (up to 50 rows per call, newest first, `nextEnd` cursor). Each row carries the exact blocks of its funding receipt, settlement receipt and label, so any transaction is found with a one-block `eth_getLogs` query (public RPCs often cap the range at 200 blocks). |

`PulseStreamV3` stays under the size limit. One reviewed core change came with this work: a funder that is the stream's **payout address** earns no score point (+41 bytes, 23,933 of 24,576).

## Chains

Enabled today: **Base Sepolia (84532)** and **Arc Testnet (5042002)**. Arc mainnet and Base mainnet are not enabled and are not deployed from Arc Studio. A chain is enabled when both `contracts/deployments/v3-<network>.json` and `contracts/deployments/passport-<network>.json` exist. `scripts/deploy-passport.ts` writes the second file.

```bash
forge build
bun run scripts/deploy-passport.ts --rpc <testnet rpc>            # dry run: reads the chain, sends nothing
LOCAL_TEST_PRIVATE_KEY=<throwaway key> \
  bun run scripts/deploy-passport.ts --rpc <testnet rpc> --confirm  # type DEPLOY PASSPORT
bun run scripts/gen-passport-abi.ts                                # after a contract change: refresh the frontend ABI
```

The script is testnet and local only. It refuses mainnets and refuses a V3 core that predates the passport views. Mainnet deployment is the owner's job, outside Arc Studio, after an independent audit.

## Tests

- `forge test --match-path 'contracts/test/v3/PulseV3.*t.sol'`: 450 pass, including the passport reader, tags, tranche money before and after settlement, self-funded detection, paging and size guards.
- `bun test tests/passport`: 52 pass: counting rules, explorer history, proof lookup (a node that refuses ranges over 200 blocks), page text, and QR round trips decoded with the same jsQR the app uses.

## Pro passport: registry record, profile, receipts

- **Registry record:** ACTIVE or DEACTIVATED (from the registry's `active` flag), the payout wallet and every change to it
  (proposed, took effect, or still pending), and the linked IDs the owner set, each with its transaction. These are
  read from the registry's own events through the chain explorer, so the history needs the explorer; if it cannot answer
  the page says so and still shows the status and payout wallet read straight from the contract.
- **Agent profile:** the `pulserank-agent/v1` file the agent published, always labelled self-declared unless its own
  website vouches for it. Schema and rules: [METADATA-SCHEMA.md](METADATA-SCHEMA.md).
- **Receipt slip:** every settled stream has a one-page slip (amounts, block numbers, times, transaction links, a QR to
  the live passport). "Print or save as PDF" uses the browser's print dialog.
- **CSV:** one file for settled streams, one for heartbeats (the first one at stream start is marked). Cells that a
  spreadsheet could run as a formula are defused. A transaction that cannot be found stays empty.
- **Badge:** an HTML and a Markdown link to the live passport. It carries no numbers, so it cannot go stale.
- **Agents list:** where agents declared categories, the V3 list offers a category filter and a "website vouches only"
  toggle. Categories there are self-declared and are not verified work.

## Aevum, concentration and the health check
- **Aevum track record** (`src/passport/aevum.ts`). Read-only `GET https://app.aevumprotocol.io/api/record?address=<owner>`, 5 second timeout,
  cached 5 minutes per wallet (a failed request is retried after a minute). The `score` field is read: right, wrong and abandoned counts,
  and "too few calls to judge (N counted of 5 needed)" when Aevum's status or its minimum says so. Abandoned calls count as wrong, and the block says so.
  `score.hitRate` is already a percentage (66.7 means 66.7%), so it is shown as is ("Hit rate 66.7% over 6 counted calls"), and only once
  5 or more calls are counted. `scoreV2Beta` is ignored. The one other thing read is `summary.running`, and only for a wallet with nothing
  counted yet: it shows "1 call locked, not graded yet" or "N calls locked, not graded yet" instead of "No Aevum record found". A wallet with
  no counted calls and nothing running shows "No Aevum record found"; a failure hides the block. It never touches the PulseRank score.
  Checked against Aevum's own house agent `0x5d41840C921cC566976D2334fc3a6A3CE70C6aD3` (2 right, 1 wrong, 3 counted of 5, hit rate 66.7, so too few to judge).
- **Client concentration** (`src/passport/concentration.ts`). Unique clients out of counted streams and the top client's share. 3 or more streams
  with a top client at 60 percent or more is "High concentration"; fewer than 3 is "Too few streams"; otherwise "Diverse clients".
  Informational only. PulseRank has no ratings or feedback list, so the people measured are the funders of counted streams; the same helper
  produces "Diverse raters" / "Too few ratings" if a ratings list is ever added.
- **Health check** (`src/passport/health.ts`). Compares the payout wallet with the registered owner. If the agent's profile declares a public
  https endpoint (never http, localhost, private addresses, credentials or ports), a **Run live check** button sends one GET with a 5 second
  limit and reports "Reachable (N ms)" or "Unreachable / CORS blocked — verify directly". It never runs by itself. The request uses
  `no-cors`, so "reachable" only means the server answered; the browser hides its status code.
- **Test agents.** Names like `smoke123456` and profile links starting `ipfs://smoke` are internal test agents. They are left out of lists, filters
  and the assistant's context, and their passport page says it is not shown publicly.

## Example passports

Two public demo agents exist so there is always a passport to look at. Both are on test networks with test USDC.

| Network | Link | Agent | Counted stream |
|---|---|---|---|
| Base Sepolia (84532) | <https://www.pulserank.tech/agent/84532/3> | `pulserank-demo-research` (#3) | stream #5, 1.00 USDC, full duration, label Research |
| Arc Testnet (5042002) | <https://www.pulserank.tech/agent/5042002/2> | `pulserank-demo-research` (#2) | stream #4, 1.00 USDC, full duration, label Research |

What each one shows: 1 counted job, 0.999999 USDC credited (0.000001 USDC is rounding dust returned to the funder), 1 client, the client's "Research" label, the agent's profile file (matching the hash stored on chain), and proof links for the funding, the settlement and the label. The score stays at the 400 starting value: a score outcome needs a stream of at least 1 hour, and these run 60 seconds.

The earlier smoke-test agents (`smoke…` names) are hidden everywhere by design, so they are not examples.

### Creating a demo agent yourself (test networks only)

```bash
FUNDER_PRIVATE_KEY=… DEMO_AGENT_PRIVATE_KEY=… KEEPER_PRIVATE_KEY=… \
  bun run scripts/seed-demo-agent.ts --rpc <testnet rpc> --state <deploy state json> \
  --passport contracts/deployments/passport-<network>.json [--name pulserank-demo-research] [--agent-id N] [--cancel-stuck]
```

Use three different throwaway wallets (never a mainnet key; the script refuses any chain that is not a known testnet). The registry accepts names with `a-z`, `0-9`, `.`, `_` and `-` (3 to 31 characters), so the readable name lives in the profile file. `--agent-id` resumes with an agent you already registered, and `--cancel-stuck` cancels this funder's own waiting proposals for that agent (an interrupted run can leave them holding USDC) and claims the refund before it starts.

## Score evidence (next to the score)

Right under the reputation score the passport shows a small "Score evidence" strip, so a score is never read without its sample size:

- **Sample size:** "No completed jobs yet", "Early sample · 2 jobs" (1 to 4 jobs) or "Established · 12 jobs" (5 or more). A job is a stream the passport counts as work, the same number as "Completed jobs". A small sample carries a one-line warning.
- **Disputes and outcomes:** what the score module recorded ("No disputes recorded", or "N disputes: X won, Y lost"), plus, listed beside it and never added to it, streams that ended by a reclaim or timeout, proposals cancelled before starting, and failed streams. A contract with no dispute counters says "Not tracked on this contract".
- **Response time:** "Not checked" until someone presses "Run live check" in the Health check card; then the measured milliseconds, or "Unreachable / CORS blocked". It is never estimated.
- **Recency:** "Last active 2h ago" from the newest real heartbeat, stream start or settlement; an agent that only registered reads "Registered 3h ago, no streams yet"; none at all reads "No onchain activity yet".

The same four facts go to the AI assistant as page context, and they are printed on each stream's receipt slip. The page itself can be printed (the strip never splits across pages); the slip's "Save PDF" prints only the slip. The numbers come from `src/passport/scoreEvidence.ts`, which reads no network and no clock.

### Trust and reliability signals

Inside the Score evidence card, a smaller block adds three signals from `src/passport/sybilSignals.ts`:

- **Counterparty diversity:** how many different wallets funded the counted jobs, in words ("No counterparties yet", "Single-client history (1 wallet)", "Concentrated (2 wallets across 6 jobs)", "Diverse (8 unique wallets)").
- **Effective record:** raw jobs against weighted jobs, e.g. "5 raw · 1.94 weighted". A wallet's 1st job counts 1, its 2nd 0.5, its 3rd 0.25, so one wallet cannot inflate the record. It is hidden when there are no jobs.
- **Endpoint uptime:** the share of "Run live check" results that answered. Only the checks run in the current visit are used, and the app keeps no check history between visits, so it reads "No uptime checks yet" until you press the button. A percentage is never estimated.

They are informational: they never change the onchain score, and a second wallet the agent controls looks like a client and cannot be detected. The AI assistant receives the same three signals (`trustSignals`) and is told to cite them, and never to invent a check history, when asked whether a score could be gamed or how reliable an endpoint is.
