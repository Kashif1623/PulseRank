// Canonical JSON for Valid8 receipts. Pure.
//  - canonicalizeJcs: strict RFC 8785 (the form the x402 receipt-first digest uses). Throws on anything that has no canonical form.
//  - canonicalJsonV1: the plainer "sorted keys" form Valid8 uses to sign the older Pre-Settlement Clearance Receipt.

const MAX_SAFE = 2 ** 53;

function assertWellFormed(s: string): void {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const d = s.charCodeAt(i + 1);
      if (!(d >= 0xdc00 && d <= 0xdfff)) throw new Error("unpaired surrogate");
      i++;
    } else if (c >= 0xdc00 && c <= 0xdfff) throw new Error("unpaired surrogate");
  }
}

export function canonicalizeJcs(value: unknown): string {
  if (value === null) return "null";
  switch (typeof value) {
    case "boolean": return value ? "true" : "false";
    case "string": assertWellFormed(value); return JSON.stringify(value);
    case "number":
      if (!Number.isFinite(value) || Math.abs(value) >= MAX_SAFE) throw new Error("number has no canonical form");
      return JSON.stringify(value);
    case "object": {
      if (Array.isArray(value)) return `[${value.map((v) => canonicalizeJcs(v)).join(",")}]`;
      const rec = value as Record<string, unknown>;
      const keys = Object.keys(rec).sort();
      return `{${keys.map((k) => { assertWellFormed(k); return `${JSON.stringify(k)}:${canonicalizeJcs(rec[k])}`; }).join(",")}}`;
    }
    default: throw new Error("value has no canonical form");
  }
}

export function canonicalJsonV1(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJsonV1(v)).join(",")}]`;
  const rec = value as Record<string, unknown>;
  const keys = Object.keys(rec).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJsonV1(rec[k])}`).join(",")}}`;
}
