import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

// ProtocolStatus talks to wagmi; the shared mock gives it fixed contract answers.
import { installWagmiMock, wagmiState } from "../helpers/wagmi-mock";
const ok = (result: unknown) => ({ status: "success", result });
installWagmiMock();
wagmiState.contracts = [ok("0x00000000000000000000000000000000000000a1"), ok("0x0000000000000000000000000000000000000000"), ok("0x0000000000000000000000000000000000000000"), ok(0n), ok("0x0000000000000000000000000000000000000000"),
  ok([300n, 600n]), ok([1800n, 1800n]), ok([3600n, 7200n])];

const { tierLabel, UNRATED } = await import("../../src/scoreDisplay");
const { compactSecs, modeWindowLabel, DEFAULT_MODE_TIMING } = await import("../../src/core/heartbeat");
const { CodeBlock } = await import("../../src/Docs");
const { ProtocolStatus } = await import("../../src/ProtocolStatus");
const read = (f: string) => Bun.file(`src/${f}`).text();

describe("an agent with no scored work is Unrated, not Bronze", () => {
  test("score 0 / 1000 is Unrated; a real score keeps its contract tier", () => {
    expect(UNRATED).toBe("Unrated");
    expect(tierLabel(0, "Bronze")).toBe("Unrated");
    expect(tierLabel(Number.NaN, "Bronze")).toBe("Unrated");
    expect(tierLabel(150, "Bronze")).toBe("Bronze");        // a scored agent that earned Bronze is still Bronze
    expect(tierLabel(400, "Silver")).toBe("Silver");
  });
  test("the leaderboard and the Agent tab use it, and no default 'Bronze' is left", async () => {
    const app = await read("App.tsx");
    expect(app).toContain('tier = "Unrated"');
    expect(app).not.toContain('tier = "Bronze"');
    expect(app).toContain("tierLabel(score, sr[1] as string)");
    expect(app).toContain("tier: tierLabel(Number(sr[0]), sr[1] as string)");
    expect(await read("scoreDisplay.ts")).toContain('Unrated: "#64748b"');   // its own muted colour, not Bronze's orange (shared with the V3 ranking)
    expect(app).toContain("TIER_COLOR");
  });
});

describe("heartbeat windows stay on one clean line", () => {
  test("compact labels: 5m, 30m, 1h, 2h, no stray 'min'", () => {
    expect([300, 600, 1800, 3600, 7200].map(compactSecs)).toEqual(["5m", "10m", "30m", "1h", "2h"]);
    expect(compactSecs(5400)).toBe("1h 30m");
    expect(compactSecs(90)).toBe("1m 30s");
    expect(compactSecs(59)).toBe("59s");
    expect([1, 2, 3].map((m) => modeWindowLabel(DEFAULT_MODE_TIMING[m].interval, DEFAULT_MODE_TIMING[m].grace))).toEqual(["5m / 10m", "30m / 30m", "1h / 2h"]);
  });
  test("the Funder's heartbeat mode buttons use them and cannot wrap", async () => {
    const app = await read("App.tsx");
    expect(app).toContain("modeWindowLabel(DEFAULT_MODE_TIMING[1].interval");
    expect(app).not.toContain('sub: "5 min / 10 min"');
    expect(app).not.toContain('sub: "30 min / 30 min"');
    expect(app).toContain('className="text-xs mt-0.5 whitespace-nowrap"');
  });
  test("Docs, Live protocol status: '5m / 10m grace' per mode on one line", () => {
    const out = renderToStaticMarkup(<ProtocolStatus />);
    for (const v of ["5m / 10m grace", "30m / 30m grace", "1h / 2h grace"]) {
      const at = out.indexOf(v);
      expect(at).toBeGreaterThan(-1);
      expect(out.slice(Math.max(0, at - 160), at)).toContain("whitespace-nowrap");     // the value cannot wrap onto a second line
    }
    expect(out).not.toContain("ping every");
    expect(out).not.toContain("00s");                                                   // no "30m 00s" clutter
  });
});

describe("the --auto-settle command no longer gets cut off on a phone", () => {
  test("the code box scrolls sideways inside itself and keeps its copy button", () => {
    const code = "bun run runner --auto-accept --auto-settle   # a long command that is wider than a 390px screen " + "x".repeat(80);
    const out = renderToStaticMarkup(<CodeBlock lang="bash" code={code} />);
    expect(out).toContain("--auto-settle");
    expect(out).toContain("min-w-0");                        // lets the box shrink instead of widening the page
    expect(out).toContain("max-w-full");
    expect(out).toContain("overflow-x-auto");               // the long line scrolls inside the box
    expect(out).toContain('tabindex="0"');                  // and can be scrolled with the keyboard
    expect(out).toContain("overscroll-behavior-x:contain");
    expect(out.indexOf("<button")).toBeGreaterThan(-1);     // the copy button sits in the header row, above the scrolling code
    expect(out.indexOf("<button")).toBeLessThan(out.indexOf("<pre"));
  });
});

describe("the stream amount field says the minimum once, in plain words", () => {
  test("no raw 'units' text and no duplicated minimum", async () => {
    const app = await read("App.tsx");
    expect(app).not.toContain("200,000 units");
    expect(app).not.toContain("On-chain minimum: 0.20 USDC");
    expect(app.match(/min 0\.20 USDC/g)?.length).toBe(1);
    expect(app).toContain("Amount too low — minimum is 0.20 USDC on-chain.");   // the one error, shown only when it applies
  });
});
