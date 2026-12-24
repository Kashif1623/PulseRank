# EURC and USDC swap via Peach (Arc Mainnet)

A panel in the funding form lets a wallet that holds EURC swap it to USDC before funding a stream. It uses
Peach Router V2 in "direct allowance" mode: the wallet approves the router for the exact swap amount, then the
router pulls it and sends USDC back to the same wallet.

## What the panel shows
Amount and balance, slippage (0.1 / 0.5 / 1 percent or custom up to 5 percent), the live rate, the expected USDC,
the **minimum received**, the route (liquidity venues), the router address with an explorer link, and how long the
quote stays valid. After the swap it shows the transaction link and the USDC actually credited, read from the receipt.
It is only active on Arc Mainnet (chain 5042). On test networks it states that Peach is Arc Mainnet only.

## Pinned values (nothing is taken from the API)
| Item | Value |
|---|---|
| API host | `https://api.peach.ag/arc` (no API key is used or required) |
| Router V2 and only allowed spender | `0xb3401Af65D38cc51cAeC2DaC2D75cbC33525023d` |
| EURC (6 decimals) | `0xbEf5f6d51CB62b58e6A8f77868681825C6fe21c1` |
| USDC ERC-20 interface (6 decimals) | `0x3600000000000000000000000000000000000000` |

The SDK `@masterpeach/arc-aggregator-sdk` is pinned to 1.4.1. Its **default host is the old `api-arc.cipheron.org`,
which returned a different router (`0x9e31...`)**; the code always sets the host above and still rejects any router
that is not the pinned one.

## Safety checks before anything is signed
- The quote's transaction target, execution router and approval spender must all equal the pinned router, also
  inside the signed execution plan the SDK decodes from the calldata. A different router is refused.
- Tokens must be EURC in and USDC out; the amount must be exactly what was asked (no partial fill); payer, executor
  and recipient must be the connected wallet; native value must be zero; no custom fee; the minimum received must be
  at least what the chosen slippage allows; the quote must still be valid and not valid for suspiciously long.
- The approval is built and re-checked to be `approve(router, exactAmount)`, never unlimited. It is skipped when the
  existing allowance already covers the swap.
- Just before signing, the exact transaction is simulated with `eth_call`; if it would fail, it is not sent.

## Limits you should know
- The router is an **upgradeable proxy** controlled by Peach. Exact approvals limit what it can ever pull to the swap
  amount, but you still trust Peach's contracts for the swap itself. This code has had no independent audit.
- Bytes of the calldata that are not decoded into the plan (route data, signature) cannot be checked off chain; the
  on-chain router verifies them and the pre-send simulation catches a transaction that would fail.
- Rates and routes come from Peach and change quickly; the minimum received is the protection.
- Nothing here was executed with real funds by Arc Studio. Mainnet swaps are signed by your wallet only.

## Switch it off
Set `VITE_PEACH_SWAP=off` in the hosting environment to hide the panel.

## Both directions
A two-button switch picks **EURC to USDC** or **USDC to EURC**. Each direction has exactly one pinned token pair, router
and spender; a quote for any other token, or for the opposite direction, is refused (`TOKEN_MISMATCH`). The approval is
for the **input** token and exactly the swap amount. Read-only quotes (no transaction) were requested from
`https://api.peach.ag/arc` for both directions and both came back on the official V2 router
`0xb3401Af65D38cc51cAeC2DaC2D75cbC33525023d` and passed every check here. For a USDC input, **Max** leaves 0.05 USDC
because USDC also pays the network fee on Arc.

## The swap receipt
After a confirmed swap, **Receipt** opens a slip built from the **confirmed transaction** (its receipt and block), never
from the quote: Arc Mainnet (5042), block, UTC time, direction, exact amount paid and received, the effective rate, the
pinned router, the transaction hash with an explorer link, and a QR that opens that transaction. It carries the note
"Onchain swap receipt — not a tax invoice; verify directly on explorer." Save PNG (2x, white), Save PDF (print dialog)
and Share (the PNG as a file; otherwise the link is copied and the PNG saved). If the block time cannot be read the slip
says so instead of showing a guess.

## Not tested live
No swap has been sent from this project. The receipt, both directions and every check run on recorded real quotes and
clearly labelled mock confirmations. A real swap with real EURC or USDC, the live approval and the OS share sheet and
print dialog have not been exercised.

## Tests
`bun test tests/peach`: pure validation and error mapping, the exact-approval builder, quote parsing and
tamper tests against a recorded real API response (`tests/peach/fixtures/quote-eurc-usdc.json` and `quote-usdc-eurc.json`, replayed with a fake
fetch), and the panel's states. `tests/peach/capture-fixture.ts` re-records the fixture from the live API.
