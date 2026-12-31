import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { NO_RECEIPT_TEXT, Valid8View, WALLET_LOOKUP_NOTE, valid8NetworkNote } from "../../src/passport/Valid8Card";
import type { SignedReceipt, Valid8Block } from "../../src/valid8/load";

const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
const BASE = { name: "Base Sepolia", isTestnet: true };

const signed = (over: Partial<SignedReceipt> = {}): SignedReceipt => ({
  status: "signed", id: "v8clr_f7b1606f42e0c8b645e1a334", note: "A demo screening PulseRank requested for this wallet as payer. No payment was made.",
  receiptHash: "0xe427f19dd448b6b5f0afa54a7c7c560b79918f0561c7a350c7748397c25f5ea6", decision: "allow", issuedAt: "2026-12-31T16:34:12.000Z",
  expiresAt: "2026-12-31T16:34:42.000Z", expired: true, keyId: "v8clr_070800ab3b1ac135", network: "eip155:8453", ofac: "not_detected",
  verifyUrl: "https://quicksilveralgo.com/api/x402/clearance/verify?receiptId=v8clr_f7b1606f42e0c8b645e1a334", ...over,
});
const block = (...s: SignedReceipt[]): Valid8Block => ({ items: s, signed: s, checked: s.length });
const html = (b: Valid8Block | undefined, loading = false, chain = BASE) => renderToStaticMarkup(<Valid8View block={b} loading={loading} chain={chain} />);

describe("Valid8 Clearance Receipts block", () => {
  test("a signed, expired receipt: decision, signature, expiry, time, screening, note, link", () => {
    const h = html(block(signed()));
    expect(h).toContain("Valid8 Clearance Receipts");
    expect(h).toContain("Cleared: allow");
    expect(h).toContain("Signature valid");
    expect(h).toContain(">Expired<");
    expect(h).toContain("Issued 2026-12-31 16:34 UTC, valid for 30 seconds");
    expect(h).toContain("Sanctions screening: not detected");
    expect(h).toContain("No payment was made.");
    expect(h).toContain("Receipts are valid for about 30 seconds");
    expect(h).toContain('href="https://quicksilveralgo.com/api/x402/clearance/verify?receiptId=v8clr_f7b1606f42e0c8b645e1a334"');
    expect(h).not.toContain(NO_RECEIPT_TEXT);
  });
  test("a receipt that has not expired says so and drops the 30-second explanation", () => {
    const h = html(block(signed({ expired: false })));
    expect(h).toContain("Not expired");
    expect(h).not.toContain("Receipts are valid for about 30 seconds");
  });
  test("deny and review are shown as what they are", () => {
    expect(html(block(signed({ decision: "deny" })))).toContain("Blocked: deny");
    expect(html(block(signed({ decision: "review" })))).toContain("Needs review");
    expect(html(block(signed({ decision: null })))).not.toContain("Cleared");
  });
  test("no receipts, failed receipts and an empty block all read 'No Valid8 receipt', never an error", () => {
    const failed: Valid8Block = { items: [{ status: "none", id: "v8clr_x", reason: "bad_signature" }], signed: [], checked: 1 };
    for (const b of [undefined, { items: [], signed: [], checked: 0 }, failed]) {
      const h = html(b);
      expect(h).toContain(NO_RECEIPT_TEXT);
      expect(h).not.toMatch(/error|failed|invalid|could not|try again/i);
    }
  });
  test("while loading it says it is checking, not that there is none", () => {
    const h = html(undefined, true);
    expect(h).toContain("Checking Valid8");
    expect(h).not.toContain(NO_RECEIPT_TEXT);
  });
  test("it says it is separate from the score and that wallet lookup is coming", () => {
    const h = html(undefined);
    expect(h).toContain("separate from the PulseRank score and never changes it");
    expect(h).toContain(WALLET_LOOKUP_NOTE);
    expect(WALLET_LOOKUP_NOTE).toContain("Wallet lookup is coming from Valid8");
  });
  test("the network note is version-aware and never calls V3 mainnet", () => {
    const t = valid8NetworkNote(BASE);
    expect(t).toContain("Testnet data");
    expect(t).toContain("V3 passport on Base Sepolia, a test network");
    expect(valid8NetworkNote({ name: "Arc Testnet", isTestnet: true })).toContain("Arc Testnet");
    expect(html(undefined)).toContain(t);
    expect(valid8NetworkNote({ name: "Some Chain", isTestnet: false })).not.toContain("Testnet data");
  });
});

describe("the block is separate from the score", () => {
  test("no score or evidence code imports Valid8, and the card has no write path", () => {
    for (const f of ["src/passport/compute.ts", "src/passport/scoreEvidence.ts", "src/passport/sybilSignals.ts", "src/scoreDisplay.ts", "src/passport/list.ts"]) {
      expect(read(f)).not.toMatch(/valid8/i);
    }
    const card = read("src/passport/Valid8Card.tsx");
    expect(card).not.toMatch(/writeContract|sendTransaction|method: "POST"/);
    for (const f of ["src/valid8/api.ts", "src/valid8/load.ts"]) expect(read(f)).not.toMatch(/method: "(POST|PUT|DELETE)"|x402\/clearance\/issue|X-PAYMENT|PAYMENT-SIGNATURE/);
  });
  test("the passport page shows it right after the Aevum block", () => {
    const page = read("src/passport/PassportPage.tsx");
    expect(page.indexOf("<Valid8Card")).toBeGreaterThan(page.indexOf("<AevumCard"));
    expect(page.indexOf("<Valid8Card")).toBeLessThan(page.indexOf("<SharePanel"));
  });
});
