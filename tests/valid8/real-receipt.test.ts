// A real receipt Valid8 issued for the valid8-test-agent wallet, checked offline with Valid8's published key.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { clearanceReceiptHash, findPublishedKey, isReceiptExpired, verifyClearanceSignature, verifyMode1Signature } from "../../src/valid8/verify";

interface ClearanceShape {
  receiptId: string; receiptHash: string; expiresAt: string;
  payment: { amount: string }; policy: { decision: string }; signature: { value: string };
  [k: string]: unknown;
}
const j = (f: string) => JSON.parse(readFileSync(new URL(`./fixtures/${f}`, import.meta.url), "utf8"));
const real = j("real-clearance.json") as { receiptId: string; receiptHash: string; receipt: ClearanceShape; receiptV2: Record<string, unknown> };
const jwks = j("jwks.json");
const served = j("verify-expired.json") as { receipt: ClearanceShape; expired: boolean; valid: boolean; reasons: string[] };

describe("Pre-Settlement Clearance Receipt", () => {
  test("the receipt Valid8 issued verifies against its published key", () => {
    const r = verifyClearanceSignature(real.receipt, jwks);
    expect(r).toEqual({ valid: true, reason: null, keyId: "v8clr_070800ab3b1ac135" });
  });
  test("the receipt Valid8's verify route serves later (after expiry) is the same signed object and verifies", () => {
    expect(served.receipt).toEqual(real.receipt);
    expect(verifyClearanceSignature(served.receipt, jwks).valid).toBe(true);
  });
  test("its receiptHash is recomputed from the fields, not trusted", () => {
    expect(clearanceReceiptHash(real.receipt)).toBe(real.receiptHash);
    const swapped = { ...real.receipt, receiptHash: "0x" + "ab".repeat(32) };
    expect(verifyClearanceSignature(swapped, jwks).reason).toBe("receipt_hash_mismatch");
  });
  test("any edited field fails", () => {
    const edited = structuredClone(real.receipt);
    edited.payment.amount = "5001";
    edited.receiptHash = clearanceReceiptHash(edited);        // even a consistent hash cannot rescue an edited body
    expect(verifyClearanceSignature(edited, jwks).reason).toBe("signature_invalid");
    const decision = structuredClone(real.receipt);
    decision.policy.decision = "deny";
    expect(verifyClearanceSignature(decision, jwks).valid).toBe(false);
  });
  test("a damaged or missing signature fails without throwing", () => {
    const bad = structuredClone(real.receipt);
    bad.signature.value = bad.signature.value.slice(0, -4) + "AAAA";
    expect(verifyClearanceSignature(bad, jwks).valid).toBe(false);
    bad.signature.value = "***not base64***";
    expect(verifyClearanceSignature(bad, jwks).reason).toBe("signature_malformed");
    const { signature: _s, ...unsigned } = real.receipt;
    expect(verifyClearanceSignature(unsigned, jwks).reason).toBe("signature_missing");
    for (const junk of [null, undefined, 5, "x", [], {}]) expect(verifyClearanceSignature(junk, jwks).valid).toBe(false);
  });
  test("a key that is not published fails, and so does no key set", () => {
    expect(verifyClearanceSignature(real.receipt, { keys: [] }).reason).toBe("key_not_published");
    expect(verifyClearanceSignature(real.receipt, null).reason).toBe("key_not_published");
    const other = { keys: [{ ...jwks.keys[0], kid: "someone-else" }] };
    expect(verifyClearanceSignature(real.receipt, other).reason).toBe("key_not_published");
    const wrongKey = { keys: [{ ...jwks.keys[0], x: "552VlLIoGXPqzI2s8tI_oykEVX33DehmUtMsY2qn4EA" }] };
    expect(verifyClearanceSignature(real.receipt, wrongKey).reason).toBe("signature_invalid");
  });
});

describe("the same check in x402 Mode 1 form", () => {
  test("verifies, and an edit does not", () => {
    expect(verifyMode1Signature(real.receiptV2, jwks)).toBe("SIGNATURE_VALID");
    expect(verifyMode1Signature({ ...real.receiptV2, verdict: "deny" }, jwks)).toBe("BAD_SIGNATURE");
  });
});

describe("expiry", () => {
  const exp = real.receipt.expiresAt as string;
  test("expired exactly at, and after, expiresAt; not before", () => {
    const t = Date.parse(exp);
    expect(isReceiptExpired(exp, t - 1)).toBe(false);
    expect(isReceiptExpired(exp, t)).toBe(true);
    expect(isReceiptExpired(exp, t + 60_000)).toBe(true);
  });
  test("an unreadable or missing expiry counts as expired", () => {
    for (const v of [undefined, null, "", "soon", 12345]) expect(isReceiptExpired(v, 0)).toBe(true);
  });
  test("Valid8's own answer agrees: expired, with a signature that is still valid", () => {
    expect(served.expired).toBe(true);
    expect(served.reasons).toContain("receipt_expired");
  });
});

describe("published key parsing", () => {
  test("accepts the real JWK and rejects duplicates, wrong types and non-canonical keys", () => {
    expect(findPublishedKey(jwks, "v8clr_070800ab3b1ac135")?.length).toBe(32);
    expect(findPublishedKey({ keys: [jwks.keys[0], jwks.keys[0]] }, "v8clr_070800ab3b1ac135")).toBeNull();
    expect(findPublishedKey({ keys: [{ ...jwks.keys[0], kty: "RSA" }] }, "v8clr_070800ab3b1ac135")).toBeNull();
    expect(findPublishedKey({ keys: [{ ...jwks.keys[0], x: jwks.keys[0].x.slice(0, 42) }] }, "v8clr_070800ab3b1ac135")).toBeNull();
    expect(findPublishedKey(jwks, 42)).toBeNull();
  });
});
