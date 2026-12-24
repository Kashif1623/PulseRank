import { describe, expect, test } from "bun:test";
import { quoteInputState } from "../../src/peach/validate";

describe("when 'Get quote' is available", () => {
  test("no EURC in the wallet: muted, with the reason", () => {
    const s = quoteInputState("10", 0n);
    expect(s.ok).toBe(false);
    expect(s.reason).toContain("no EURC");
  });
  test("nothing typed, or an amount of zero: muted", () => {
    for (const t of ["", "  ", "0", "0.0", "0.000000", ".", "00"]) {
      const s = quoteInputState(t, 25_000_000n);
      expect(s.ok).toBe(false);
      expect(s.reason).not.toBeNull();
    }
    expect(quoteInputState("0", 25_000_000n).reason).toBe("Amount must be more than 0.");
    expect(quoteInputState("", 25_000_000n).reason).toBe("Enter an amount.");
  });
  test("text that is not a number, or has more than 6 decimals: muted", () => {
    for (const t of ["abc", "1,5", "-1", "1e3", "1.1234567", "1 2"]) expect(quoteInputState(t, 25_000_000n).ok).toBe(false);
    expect(quoteInputState("1.1234567", 25_000_000n).reason).toContain("6 decimals");
  });
  test("more than the balance: muted; exactly the balance or less: available", () => {
    expect(quoteInputState("25.000001", 25_000_000n)).toEqual({ ok: false, reason: "That is more EURC than this wallet holds." });
    expect(quoteInputState("25", 25_000_000n)).toEqual({ ok: true, reason: null });
    expect(quoteInputState("0.000001", 25_000_000n)).toEqual({ ok: true, reason: null });
  });
  test("while the balance is still loading, a valid amount is not blocked", () => {
    expect(quoteInputState("5", undefined)).toEqual({ ok: true, reason: null });
    expect(quoteInputState("0", undefined).ok).toBe(false);
  });
});
