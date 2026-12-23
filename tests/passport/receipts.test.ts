import { describe, expect, test } from "bun:test";
import type { ClassifiedRow, PassportRow } from "../../src/passport/compute";
import {
  badgeName, badgeSnippets, buildReceipt, csvEscape, heartbeatsCsv, mapLimit, streamsCsv, toCsv, utc, type ReceiptContext,
} from "../../src/passport/receipts";
import type { HeartbeatRow } from "../../src/passport/heartbeats";

const FUNDER = "0x00000000000000000000000000000000000000f1";
const ctx: ReceiptContext = {
  chainId: 84532, chainName: "Base Sepolia", isTestnet: true, agentId: 2n, agentName: "Sentinel", owner: "0x00000000000000000000000000000000000000a1",
  core: "0x00000000000000000000000000000000000000c0", passportUrl: "https://www.pulserank.tech/agent/84532/2",
};
function row(over: Partial<PassportRow> = {}): PassportRow {
  return {
    streamId: 7n, funder: FUNDER, status: 3, selfFunded: false, totalAmount: 1_000_000n, livenessEarned: 999_999n, livenessRefund: 1n,
    trancheEarnedNow: 0n, trancheRefundedNow: 0n, unresolvedNow: 0n, agentEarnedNow: 999_999n, durationSecs: 60n, startTime: 1_800_000_000n,
    settledAt: 1_800_000_060n, outcome: 0, activeElapsedAtSettle: 60n, fullDuration: true, taskId: 0n, tagged: true, category: 2,
    proposedBlock: 100n, settledBlock: 120n, taggedBlock: 130n, ...over,
  };
}
const classified = (r: PassportRow, bucket: ClassifiedRow["bucket"] = "verified"): ClassifiedRow => ({ row: r, bucket, milestonesOpen: false });
const HASH_A = "0x" + "a".repeat(64);
const HASH_B = "0x" + "b".repeat(64);

describe("CSV escaping", () => {
  test("quotes, commas and new lines are wrapped; quotes are doubled", () => {
    expect(csvEscape('a,b')).toBe('"a,b"');
    expect(csvEscape('say "hi"')).toBe('"say ""hi"""');
    expect(csvEscape("line1\nline2")).toBe('"line1\nline2"');
    expect(csvEscape("plain")).toBe("plain");
    expect(csvEscape("")).toBe("");
  });
  test("text a spreadsheet could run as a formula is defused", () => {
    expect(csvEscape("=HYPERLINK(\"http://evil\")")).toBe(`"'=HYPERLINK(""http://evil"")"`);
    expect(csvEscape("+1+1")).toBe("'+1+1");
    expect(csvEscape("-2+3")).toBe("'-2+3");
    expect(csvEscape("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(csvEscape("\tcmd")).toBe("'\tcmd");
  });
  test("numbers, bigints, booleans and empty cells are written as they are", () => {
    expect(csvEscape(42)).toBe("42");
    expect(csvEscape(123456789012345678901n)).toBe("123456789012345678901");
    expect(csvEscape(true)).toBe("true");
    expect(csvEscape(null)).toBe("");
    expect(csvEscape(undefined)).toBe("");
  });
  test("rows end with CRLF and keep their column count", () => {
    const out = toCsv(["a", "b"], [[1, "x,y"], [2, "z"]]);
    expect(out).toBe('a,b\r\n1,"x,y"\r\n2,z\r\n');
  });
});

describe("streams CSV: settled streams only", () => {
  test("only Completed and Reclaimed rows, with block numbers and transaction links", () => {
    const rows = [classified(row()), classified(row({ streamId: 8n, status: 4 }), "reclaimed"), classified(row({ streamId: 9n, status: 1 }), "running"), classified(row({ streamId: 10n, status: 5 }), "cancelled")];
    const csv = streamsCsv(rows, new Map([["7", { proposedTx: HASH_A, settledTx: HASH_B }]]), ctx);
    const lines = csv.trim().split("\r\n");
    expect(lines).toHaveLength(3);                                       // header + 2 settled
    const header = lines[0].split(",");
    const first = lines[1].split(",");
    expect(first).toHaveLength(header.length);
    const col = (name: string) => first[header.indexOf(name)];
    expect(col("stream_id")).toBe("7");
    expect(col("outcome")).toBe("Completed");
    expect(col("credited_usdc")).toBe("0.999999");
    expect(col("returned_usdc")).toBe("0.000001");
    expect(col("full_duration")).toBe("yes");
    expect(col("funded_block")).toBe("100");
    expect(col("settled_block")).toBe("120");
    expect(col("settled_tx")).toBe(HASH_B);
    expect(col("settled_tx_link")).toContain(HASH_B);
    expect(col("started_utc")).toBe("2027-01-15 08:00:00 UTC");
    expect(lines[2].split(",")[header.indexOf("outcome")]).toBe("Reclaimed");
    expect(lines[2].split(",")[header.indexOf("settled_tx")]).toBe("");  // not looked up: left empty, never invented
  });
  test("an agent name that looks like a formula cannot run in a spreadsheet", () => {
    const csv = streamsCsv([classified(row())], new Map(), { ...ctx, agentName: "=cmd|' /C calc'!A0" });
    const cell = csv.split("\r\n")[1].split(",")[3];
    expect(cell.startsWith("'=")).toBe(true);            // the leading apostrophe makes a spreadsheet treat it as text
    expect(csv.split("\r\n")[1]).not.toMatch(/(^|,)=cmd/);
  });
  test("no settled streams gives only the header", () => {
    expect(streamsCsv([classified(row({ status: 1 }), "running")], new Map(), ctx).trim().split("\r\n")).toHaveLength(1);
  });
});

describe("heartbeats CSV", () => {
  const beats: HeartbeatRow[] = [
    { streamId: 7n, timestamp: 1_800_000_030, earnedAmount: 5n, kind: "regular", block: 110n, index: 2, txHash: HASH_B as `0x${string}` },
    { streamId: 7n, timestamp: 1_800_000_000, earnedAmount: 0n, kind: "initial", block: 100n, index: 1, txHash: HASH_A as `0x${string}` },
  ];
  test("one row per heartbeat, the first marked as the stream start", () => {
    const lines = heartbeatsCsv(beats, ctx).trim().split("\r\n");
    expect(lines).toHaveLength(3);
    expect(lines[2]).toContain("initial (stream start, no score)");
    expect(lines[1]).toContain(",regular,");
    expect(lines[1]).toContain(HASH_B);
  });
});

describe("receipt slip", () => {
  test("every line and transaction is the chain's own record, with block and links", () => {
    const slip = buildReceipt(classified(row()), { proposedTx: HASH_A, settledTx: HASH_B, settledEvent: "StreamCompleted", taggedTx: HASH_A }, ctx, { proposedAt: 1_799_999_990 });
    const by = Object.fromEntries(slip.lines.map((l) => [l.label, l.value]));
    expect(slip.title).toBe("Stream receipt #7");
    expect(by["Credited to the agent"]).toBe("0.999999 USDC");
    expect(by["Unspent, returned to funder"]).toBe("0.000001 USDC");
    expect(by["Time counted"]).toBe("60 of 60 seconds (full duration)");
    expect(by["Network"]).toContain("test network");
    expect(by["Counted on the passport as"]).toBe("Counted");
    expect(slip.txs.map((t) => [t.label, t.block])).toEqual([["Funded", "100"], ["Settled", "120"], ["Client label", "130"]]);
    expect(slip.txs[0].at).toBe(utc(1_799_999_990));
    expect(slip.txs.every((t) => t.href.startsWith("https://"))).toBe(true);
    expect(slip.passportUrl).toBe(ctx.passportUrl);
    expect(slip.notes.join(" ")).toContain("not proof that the work was delivered");
  });
  test("a reclaimed stream says so, and a missing transaction is left out (not made up)", () => {
    const slip = buildReceipt(classified(row({ status: 4, tagged: false }), "reclaimed"), { settledTx: HASH_B, settledEvent: "StreamReclaimed" }, ctx);
    expect(slip.txs.map((t) => t.label)).toEqual(["Reclaimed"]);
    expect(slip.lines.find((l) => l.label === "Outcome")?.value).toBe("Reclaimed");
    expect(slip.lines.some((l) => l.label === "Time counted")).toBe(false);
  });
  test("self-funded and milestone caveats are carried onto the slip", () => {
    const slip = buildReceipt({ row: row({ selfFunded: true, unresolvedNow: 3_000_000n }), bucket: "selfFunded", milestonesOpen: true }, undefined, ctx);
    expect(slip.lines.find((l) => l.label === "Counted on the passport as")?.value).toContain("Self-funded");
    expect(slip.lines.find((l) => l.label.startsWith("Milestone"))?.value).toBe("3.000000 USDC");
    expect(slip.lines.find((l) => l.label.startsWith("Label"))?.label).toContain("self-funded");
    expect(slip.txs).toHaveLength(0);
  });
});

describe("share badge", () => {
  const b = badgeSnippets({ chainId: 84532, agentId: 2n, agentName: "Sentinel", chainName: "Base Sepolia" });
  test("a link to the live passport and nothing else (no numbers that could go stale)", () => {
    expect(b.url).toBe("https://www.pulserank.tech/agent/84532/2");
    expect(b.html).toContain('href="https://www.pulserank.tech/agent/84532/2"');
    expect(b.html).toContain('rel="noopener"');
    expect(b.markdown).toBe("[PulseRank Passport: Sentinel \\(Base Sepolia\\)](https://www.pulserank.tech/agent/84532/2)");
    expect(b.html + b.markdown + b.text).not.toMatch(/USDC|score|\d+ streams/i);
  });
  test("a hostile agent name cannot break out of the HTML or Markdown", () => {
    const evil = badgeSnippets({ chainId: 84532, agentId: 2n, agentName: '"><script>alert(1)</script>[x](javascript:1)', chainName: "Base Sepolia" });
    expect(evil.html).not.toContain("<script");
    expect(evil.html.match(/href=/g)).toHaveLength(1);                       // the only link is the passport
    expect(evil.html).toContain('href="https://www.pulserank.tech/agent/84532/2"');
    expect(evil.html.match(/[<>]/g)).toHaveLength(4);                        // just <a ...> and </a>
    expect(evil.markdown.match(/\]\(/g)).toHaveLength(1);                    // one link, no injected second one
    expect(evil.markdown.endsWith("(https://www.pulserank.tech/agent/84532/2)")).toBe(true);
    expect(badgeName("<img src=x onerror=1>", 5n)).toBe("img srcx onerror1");
    expect(badgeName("***", 5n)).toBe("Agent #5");
    expect(badgeName("x".repeat(80), 5n)).toHaveLength(32);
  });
});

describe("mapLimit", () => {
  test("never runs more than the limit at once and keeps the order", async () => {
    let active = 0; let peak = 0;
    const out = await mapLimit([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
      active++; peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      return n * 2;
    });
    expect(out).toEqual([2, 4, 6, 8, 10, 12, 14]);
    expect(peak).toBeLessThanOrEqual(3);
  });
  test("empty input", async () => { expect(await mapLimit([], 3, async (x) => x)).toEqual([]); });
});
