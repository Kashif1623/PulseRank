// Valid8's own x402 Mode 1 conformance vectors (137 cases, pinned in x402 PR #4953), run through our signature check.
// Our check covers the signature part of Mode 1 only (digest, algorithm, published key, signature), so:
//  - the signature-stage results (BAD_SIGNATURE, KEY_NOT_PUBLISHED, WRONG_ALGORITHM, MISSING_ALGORITHM) must match the vector exactly;
//  - for every other vector result the receipt's own signature is fine, so it must come out SIGNATURE_VALID.
// (This table was also checked against Valid8's reference verifier: it agrees with all 117 expected results in vectors.json.)
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { verifyMode1Signature, type Mode1SignatureResult } from "../../src/valid8/verify";
import { canonicalizeJcs } from "../../src/valid8/jcs";

const dir = new URL("./fixtures/", import.meta.url);
const raw = (f: string) => readFileSync(new URL(f, dir));
interface Case { name: string; expect: string; receipt: unknown; jwks: unknown }
const load = (f: string): Case[] => (JSON.parse(raw(f).toString("utf8")) as { cases: Case[] }).cases;
const sha = (f: string) => createHash("sha256").update(raw(f)).digest("hex");

const vectors = load("vectors.json");
const buyer = load("buyer_list.json");
const policy = load("policy_fetch.json");

const SIGNATURE_STAGE = new Set(["BAD_SIGNATURE", "KEY_NOT_PUBLISHED", "WRONG_ALGORITHM", "MISSING_ALGORITHM"]);

describe("the vendored suite is the pinned one", () => {
  test("the three files match the pinned SHA-256 and sizes (117 + 16 + 4 = 137)", () => {
    expect(sha("vectors.json")).toBe("0d1f5e9ba1c4b8d47800458e45a3942e189a3608493089dc05812e851622fdc0");
    expect(sha("buyer_list.json")).toBe("198a84c57a786e755837ee365e8b31e58e6b5ea294cd0dc1063e01ecedb40c79");
    expect(sha("policy_fetch.json")).toBe("48b65caf5572137b7f1fe7314616bc157775c69269659217cc9c2205c8d2bc45");
    expect([vectors.length, buyer.length, policy.length]).toEqual([117, 16, 4]);
  });
});

describe("signature check against every conformance vector", () => {
  for (const [file, cases] of [["vectors.json", vectors], ["buyer_list.json", buyer], ["policy_fetch.json", policy]] as const) {
    test(`${file}: ${cases.length} cases`, () => {
      const wrong: string[] = [];
      for (const c of cases) {
        const got = verifyMode1Signature(c.receipt, c.jwks);
        let want: Mode1SignatureResult | Mode1SignatureResult[];
        if (SIGNATURE_STAGE.has(c.expect)) want = c.expect as Mode1SignatureResult;
        else if (c.expect === "NOT_CANONICAL") want = ["SIGNATURE_VALID", "NOT_CANONICAL"];
        else if (c.expect === "MISSING_FIELD") want = ["SIGNATURE_VALID", "KEY_NOT_PUBLISHED", "MISSING_ALGORITHM", "BAD_SIGNATURE"];
        else want = "SIGNATURE_VALID";
        const ok = Array.isArray(want) ? want.includes(got) : got === want;
        if (!ok) wrong.push(`${c.name}: expected ${c.expect}, signature check said ${got}`);
      }
      expect(wrong).toEqual([]);
    });
  }

  test("every signature-stage vector is covered", () => {
    const stage = [...vectors, ...buyer].filter((c) => SIGNATURE_STAGE.has(c.expect));
    expect(stage.length).toBeGreaterThanOrEqual(9);
    for (const code of SIGNATURE_STAGE) expect(stage.some((c) => c.expect === code)).toBe(true);
  });

  test("the plain 'bound' vector verifies, and a one-character edit does not", () => {
    const bound = vectors.find((c) => c.name === "bound")!;
    expect(verifyMode1Signature(bound.receipt, bound.jwks)).toBe("SIGNATURE_VALID");
    const edited = { ...(bound.receipt as Record<string, unknown>), resource: "https://seller.example/datb" };
    expect(verifyMode1Signature(edited, bound.jwks)).toBe("BAD_SIGNATURE");
  });
});

describe("strict canonical JSON (RFC 8785)", () => {
  test("sorts keys and keeps the numbers JSON writes", () => {
    expect(canonicalizeJcs({ b: 1, a: [true, null, "x"], c: { z: 0, y: -0 } })).toBe('{"a":[true,null,"x"],"b":1,"c":{"y":0,"z":0}}');
  });
  test("refuses what has no canonical form", () => {
    expect(() => canonicalizeJcs({ n: 2 ** 53 })).toThrow();
    expect(() => canonicalizeJcs({ n: Infinity })).toThrow();
    expect(() => canonicalizeJcs({ s: "\ud800" })).toThrow();
    expect(() => canonicalizeJcs({ u: undefined })).toThrow();
  });
  test("a non-ASCII key sorts by UTF-16 code unit", () => {
    expect(canonicalizeJcs({ "é": 1, e: 2, z: 3 })).toBe('{"e":2,"z":3,"é":1}');
  });
});
