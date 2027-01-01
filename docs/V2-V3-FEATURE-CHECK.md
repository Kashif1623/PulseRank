# V2.3 (Arc Mainnet) vs V3 (Base Sepolia, Arc Testnet): feature check

Status after the V3 frontend work (Parts A1 to A3, B, and the port in this round). V2.3 is live on Arc Mainnet (chain 5042). V3 is on
test networks only (Base Sepolia 84532, Arc Testnet 5042002). Nothing here changes a contract or a score.

| Feature | V2.3 (Arc Mainnet) | V3 (test networks) | Verdict | What is left |
|---|---|---|---|---|
| USDC streaming, heartbeat-gated escrow, reclaim | propose, accept, heartbeat, pause, settle, reclaim, claim | same set in the V3 Funder and Agent tabs (struct keyed by agent id, status hash on heartbeats, timelocked mode changes) | Works differently, same result | Live streams and funds on V2.3 cannot move to V3 (they finish on V2.3) |
| Stream again | "Stream Again & Boost Score" on a finished stream | **Stream again** on a finished V3 stream, plus **Stream to this agent** from a scanned V3 card (added now) | Same | none |
| QR scan flows | Agent Card QR (V2 domain), passport link QR | V3 Agent Card (9 fields, per network), passport QR, one scanner for both versions | Works differently | V2 cards keep verifying against the V2 registry |
| Agent registry | register (name, profile), deactivate | register with payout and operator, register by signed card, passport registry history | Works differently | V2.3 agents must register again in V3 (new agent ids); no automatic migration |
| Reputation score | 0 to 1000, starts at 400 on first accepted stream | same scale, keyed by agent id, anti-farming caps, ranking per network | Same scale, different rules | A one-time copy of V2.3 scores needs `V3_SCORE_V2` set when the score contract is deployed (contract-side, not done) |
| Tasks and payments | payments: pull payouts; tasks: contract only, no UI | payments: pull payouts to the payout address (Claim card, refund card); tasks: contract only, no UI | Payments same; tasks missing in both | A tasks UI would be new work for both versions |
| Dashboard and wallet connect | leaderboard, funder, agent, card, docs | leaderboard per network, V3 tabs, Base Sepolia in the wallet list, shared version and network choice | Same | none |
| Activity feed | V2.3 events | V3 events with version tag, filter All / V2.3 / V3 | Same | none |
| Peach EURC to USDC swap | Arc Mainnet only | not available on test networks (the router exists on mainnet only) | Not applicable | none |
| AI assistant | rule-based, optional model (Nipux Blitz-1 first) | same assistant, passport context for V3 | Same | "Scan my wallet" reads Arc Mainnet only, a V3 scan is not built |
| Heartbeat runner and owner scripts | scripts for V2.3 | V2.3 only | Missing in V3 | A V3 runner script (frontend-free, not done) |

## Ported in this round (frontend, testnet only)
- Stream again for finished V3 streams.
- Stream to this agent from a scanned V3 Agent Card (switches to Funder, V3, the card's network, agent id filled in).

## Bigger items, not done (need contract work, deploys or your decisions)
- Score carry-over from V2.3 to V3 (score contract deployed with the V2.3 score address).
- Migrating agents and streams from V2.3 to V3 (no contract path exists).
- A dispute module (V3 only emits a callback event today).
- Independent audit, multisig owner and the mainnet deploy of V3.
- A V3 heartbeat runner script and a V3 "scan my wallet" in the assistant.
