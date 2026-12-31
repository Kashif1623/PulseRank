# Valid8 fixtures

- `vectors.json`, `buyer_list.json`, `policy_fetch.json`: the x402 Mode 1 receipt-first conformance vectors (117 + 16 + 4 = 137 cases), copied byte for byte from
  https://github.com/TyFuGotchu/valid8tion-x402 (`test-fixtures/receipt-first`, MIT licence), the suite pinned in x402 PR #4953 at commit `1955161`.
  SHA-256: vectors `0d1f5e9b…`, buyer_list `198a84c5…`, policy_fetch `48b65caf…`. Keys, sites and addresses in them are made up.
- `real-clearance.json`: one real receipt issued by Valid8's free issue endpoint for the valid8-test-agent wallet (no payment was made).
- `verify-expired.json`: what Valid8's free verify route answered for that receipt after it expired (receipts last 30 seconds).
- `jwks.json`: Valid8's published signing key (https://valid8tion.xyz/.well-known/jwks.json) when the receipt was issued.
