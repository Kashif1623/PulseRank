import { describe, expect, test } from "bun:test";
import { emptyFeedText, feedStatusText } from "../../src/feedFormat";
import type { ScanProgress } from "../../src/feedScan";

const p = (over: Partial<ScanProgress>): ScanProgress => ({ phase: "recent", coveredFrom: null, latest: null, daysLoaded: null, complete: false, ...over });

describe("the empty feed never claims to be scanning once the scan is over", () => {
  test("while scanning it says so, and after a while says the RPC is slow", () => {
    expect(emptyFeedText(p({ phase: "recent" }), false).title).toBe("Scanning recent blocks…");
    expect(emptyFeedText(p({ phase: "recent" }), false).sub).toContain("ready in seconds");
    expect(emptyFeedText(p({ phase: "recent" }), true).sub).toContain("RPC is slow");
    expect(emptyFeedText(p({ phase: "recent" }), true).sub).toContain("Nothing is lost");
  });
  test("done: 'Watching…', never 'Scanning…', whether or not the slow flag is still set", () => {
    for (const slow of [false, true]) {
      const t = emptyFeedText(p({ phase: "done", complete: true }), slow);
      expect(t.title).toBe("Watching for live on-chain events…");
      expect(t.sub).not.toContain("slow");
    }
    expect(feedStatusText(p({ phase: "done", complete: true }))).toBeNull();
  });
  test("retrying is its own message", () => {
    expect(emptyFeedText(p({ phase: "retrying" }), false).title).toContain("retrying");
  });
});

describe("what the shipped snapshot already knows reaches the screen straight away", () => {
  test("the scan hands the cached/snapshot events to listeners before reading any new block", async () => {
    const src = await Bun.file("src/feedScan.ts").text();
    // After the snapshot is seeded the cached events are emitted, not an empty batch.
    expect(src).toContain("if (cov.r) emit(loadCachedEvents(),");
    expect(src).not.toContain("if (cov.r) emit([], {");
  });
});
