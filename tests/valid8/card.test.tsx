import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { LOOKUP_NOTE, NO_RECEIPT_TEXT, PAYMENT_WINDOW_CLOSED, Valid8View, valid8NetworkNote } from "../../src/passport/Valid8Card";
import type { SignedReceipt, Valid8Block } from "../../src/valid8/load";

const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
const BASE = { name: "Base Sepolia", isTestnet: true, chainId: 84532 };

const signed = (over: Partial<SignedReceipt> = {}): SignedReceipt => ({
  status: "signed", id: "v8clr_f7b1606f42e0c8b645e1a334", note: "A demo screening PulseRank requested for this wallet as payer. No payment was made.",
  receiptHash: "0xe427f19dd448b6b5f0afa54a7c7c560b79918f0561c7a350c7748397c25f5ea6", decision: "allow", issuedAt: "2026-12-31T22:50:15.000Z",
  expiresAt: "2026-12-31T22:50:45.000Z", lifetimeSecs: 30, expired: true, keyId: "v8clr_070800ab3b1ac135", network: "eip155:8453", ofac: "not_detected",
  verifyUrl: "https://quicksilveralgo.com/api/x402/clearance/verify?receiptId=v8clr_f7b1606f42e0c8b645e1a334", ...over,
});
const block = (...s: SignedReceipt[]): Valid8Block => ({ items: s, signed: s, checked: s.length });
const html = (b: Valid8Block | undefined, loading = false, chain = BASE) => renderToStaticMarkup(<Valid8View block={b} loading={loading} chain={chain} />);

describe("a verified receipt", () => {
  test("the main status is 'Verified, issued [date time UTC]' with the green Cleared and Signature valid tags", () => {
    const h = html(block(signed()));
    expect(h).toContain("Valid8 Clearance Receipts");
    expect(h).toContain("Verified, issued 2026-12-31 22:50 UTC");
    expect(h).toContain("Cleared: allow");
    expect(h).toContain("Signature valid");
    expect(h).toContain("rgba(16,185,129,0.12)");                       // the green pill
    expect(h).not.toContain(NO_RECEIPT_TEXT);
  });
  test("expiry is a small muted detail, not a status: 'payment window closed (by design)'", () => {
    const h = html(block(signed()));
    expect(PAYMENT_WINDOW_CLOSED).toBe("payment window closed (by design)");
    expect(h).toContain("Valid for 30 seconds · payment window closed (by design)");
    expect(h).not.toContain(">Expired<");
    expect(h).not.toContain("Not expired");
    expect(h).not.toMatch(/Receipts are valid for about 30 seconds|always shows as expired/);
    const muted = h.match(/<p class="mt-1\.5 text-\[11px\]"[^>]*data-valid8-window[^>]*>/)?.[0] ?? "";
    expect(muted).toContain("text-[11px]");                              // small
    expect(muted).toContain("#64748b");                                  // muted (the subtle grey)
  });
  test("the receipt's actual lifetime is shown: 30 seconds, 5 minutes, 1 hour, 1 day, 7 days", () => {
    const cases: [number, string][] = [[30, "30 seconds"], [300, "5 minutes"], [3600, "1 hour"], [86400, "1 day"], [604800, "7 days"]];
    for (const [secs, words] of cases) expect(html(block(signed({ lifetimeSecs: secs })))).toContain(`Valid for ${words}`);
    expect(html(block(signed({ lifetimeSecs: null })))).toContain("Lifetime not stated");
  });
  test("a receipt whose window is still open says when it closes, and is not a different kind of row", () => {
    const h = html(block(signed({ expired: false, lifetimeSecs: 86400, expiresAt: "2027-01-01T22:50:15.000Z" })));
    expect(h).toContain("Valid for 1 day · payment window open until 2027-01-01 22:50 UTC");
    expect(h).toContain("Verified, issued 2026-12-31 22:50 UTC");
    expect(h).not.toContain("closed (by design)");
  });
  test("deny and review receipts keep their own decision tag (and are still verified, because the signature is)", () => {
    const deny = html(block(signed({ decision: "deny" })));
    expect(deny).toContain("Blocked: deny");
    expect(deny).not.toContain("Cleared");
    expect(deny).toContain("Verified, issued");
    expect(deny).toContain("Signature valid");
    expect(html(block(signed({ decision: "review" })))).toContain("Needs review");
    expect(html(block(signed({ decision: null })))).not.toContain("Cleared");
  });
  test("a time that cannot be read still says Verified", () => {
    expect(html(block(signed({ issuedAt: null })))).toMatch(/>Verified</);
  });
});

describe("every receipt shows its real network", () => {
  test("Base mainnet receipts on a Base Sepolia passport say Base mainnet and are not labelled Base Sepolia", () => {
    const h = html(block(signed()));
    expect(h).toContain("Network: Base mainnet, eip155:8453");
    expect(h).toContain('data-valid8-network="eip155:8453"');
    expect(h).toContain("(not this passport&#x27;s network)");
    expect(h).not.toMatch(/Network: Base Sepolia/);
  });
  test("a Base Sepolia receipt says Base Sepolia (test network), eip155:84532, with no 'not this network' remark on a Base Sepolia passport", () => {
    const h = html(block(signed({ network: "eip155:84532" })));
    expect(h).toContain("Network: Base Sepolia (test network), eip155:84532");
    expect(h).not.toContain("not this passport");
  });
  test("an unknown network is shown as its id alone", () => {
    expect(html(block(signed({ network: "eip155:137" })))).toContain("Network: eip155:137");
  });
});

describe("no signal stays quiet", () => {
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
});

describe("the notes", () => {
  test("the outdated notes are gone everywhere: no 'wallet lookup is coming', no 'not confirmed testnet support'", () => {
    for (const f of ["src/passport/Valid8Card.tsx", "src/valid8/config.ts", "src/valid8/load.ts", "src/valid8/api.ts", "README.md"]) {
      const s = read(f);
      expect(s).not.toMatch(/lookup is coming|has not confirmed testnet|not confirmed testnet|WALLET_LOOKUP_NOTE|no wallet lookup yet/i);
    }
    const h = html(undefined);
    expect(h).not.toMatch(/coming from Valid8|not confirmed|has not confirmed/i);
  });
  test("it says it is separate from the score, and how receipts are found", () => {
    const h = html(undefined);
    expect(h).toContain("separate from the PulseRank score and never changes it");
    expect(h).toContain("checked in your browser");
    expect(h).toContain(LOOKUP_NOTE.replace(/'/g, "&#x27;"));
    expect(LOOKUP_NOTE).toContain("free public lookup");
  });
  test("the network note is version-aware and never calls V3 mainnet", () => {
    const t = valid8NetworkNote(BASE);
    expect(t).toBe("Testnet data: this is a V3 passport on Base Sepolia, a test network. Each receipt shows the network it was issued for.");
    expect(html(undefined)).toContain("Testnet data:");
    expect(valid8NetworkNote({ name: "Arc Testnet", isTestnet: true })).toContain("Arc Testnet");
    expect(valid8NetworkNote({ name: "Some Chain", isTestnet: false })).not.toContain("Testnet data");
  });
});

describe("the block is separate from the score and read-only", () => {
  test("no score or evidence code imports Valid8, and nothing writes, issues or pays", () => {
    for (const f of ["src/passport/compute.ts", "src/passport/scoreEvidence.ts", "src/passport/sybilSignals.ts", "src/scoreDisplay.ts", "src/passport/list.ts"]) {
      expect(read(f)).not.toMatch(/valid8/i);
    }
    const card = read("src/passport/Valid8Card.tsx");
    expect(card).not.toMatch(/writeContract|sendTransaction|method: "POST"/);
    for (const f of ["src/valid8/api.ts", "src/valid8/load.ts", "src/valid8/config.ts"]) expect(read(f)).not.toMatch(/method: "(POST|PUT|DELETE)"|clearance\/issue|X-PAYMENT|PAYMENT-SIGNATURE|precheck|authorize-intent/);
  });
  test("the passport page shows it right after the Aevum block", () => {
    const page = read("src/passport/PassportPage.tsx");
    expect(page.indexOf("<Valid8Card")).toBeGreaterThan(page.indexOf("<AevumCard"));
    expect(page.indexOf("<Valid8Card")).toBeLessThan(page.indexOf("<SharePanel"));
  });
  test("receipts come from the wallet lookup, not a hand-kept id list", () => {
    const cfg = read("src/valid8/config.ts");
    expect(cfg).not.toMatch(/VALID8_KNOWN_RECEIPTS|lookupConfiguredReceipts/);
    expect(read("src/valid8/api.ts")).toContain("/api/x402/clearance/by-wallet");
    expect(read("src/valid8/load.ts")).toContain("lookupByWallet");
  });
});
