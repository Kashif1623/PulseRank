// Every score on screen says which version it came from, and one note explains why V2.3 and V3 numbers differ.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { SCORE_SCALE_NOTE, SCORE_VERSION_INFO, ScoreScaleNote, ScoreVersionTag } from "../../src/ScoreVersionTag";
import { tierLabel } from "../../src/scoreDisplay";

const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");

describe("ScoreVersionTag", () => {
  test("V2.3 tag names Arc Mainnet and carries its version", () => {
    const html = renderToStaticMarkup(<ScoreVersionTag version="V2.3" />);
    expect(html).toContain(">V2.3<");
    expect(html).toContain('data-score-version="V2.3"');
    expect(html).toContain("Arc Mainnet");
  });
  test("V3 tag names a test network and never mentions mainnet", () => {
    const html = renderToStaticMarkup(<ScoreVersionTag version="V3" />);
    expect(html).toContain(">V3<");
    expect(html).toContain('data-score-version="V3"');
    expect(html).toContain("test network");
    expect(SCORE_VERSION_INFO.V3.title).not.toMatch(/mainnet/i);
  });
  test("the two tags look different", () => {
    expect(SCORE_VERSION_INFO["V2.3"].fg).not.toBe(SCORE_VERSION_INFO.V3.fg);
  });
});

describe("the scale note", () => {
  test("uses the agreed wording", () => {
    expect(SCORE_SCALE_NOTE).toBe(
      "V2.3 scores are from Arc Mainnet and V3 scores are from testnet. They come from separate contracts and histories, so compare agents within the same version.",
    );
    expect(SCORE_SCALE_NOTE).not.toMatch(/different scales|not directly comparable/i);
    expect(renderToStaticMarkup(<ScoreScaleNote />)).toContain(SCORE_SCALE_NOTE);
  });
  test("is shown once above both leaderboard tabs", () => {
    const app = read("src/App.tsx");
    const home = app.slice(app.indexOf("function LeaderboardHome"));
    const note = home.indexOf("<ScoreScaleNote />");
    expect(note).toBeGreaterThan(-1);
    expect(note).toBeLessThan(home.indexOf("<LeaderboardPanel"));
    expect(note).toBeGreaterThan(home.indexOf('role="tablist"'));
  });
});

describe("a version tag sits next to every score", () => {
  const app = read("src/App.tsx");
  test("each leaderboard row tags its score V2.3", () => {
    const cell = app.slice(app.indexOf("{a.score}") - 200, app.indexOf("{a.score}") + 200);
    expect(cell).toContain('<ScoreVersionTag version="V2.3" />');
  });
  test("the leaderboard header columns line up with the rows, so Score sits above the score", () => {
    const cols = [...app.matchAll(/gridTemplateColumns: "(1\.5rem minmax\(0,1fr\) [^"]+)"/g)].map((m) => m[1]);
    expect(cols.length).toBeGreaterThanOrEqual(2);
    expect(new Set(cols).size).toBe(1);
  });
  test("the Agent tab reputation card is tagged V2.3", () => {
    expect(app).toMatch(/Reputation Score <ScoreVersionTag version="V2.3" \/>/);
  });
  test("the AI inspector score is tagged V2.3 and the chart axis says V2.3", () => {
    expect(read("src/AiWidget.tsx")).toContain('<ScoreVersionTag version="V2.3" />');
    expect(read("src/ActivityChart.tsx")).toContain("Score (V2.3)");
  });
  test("the V3 passport list tags only real scores, and the passport page tags its score V3", () => {
    const list = read("src/passport/PassportsList.tsx");
    expect(list).toContain('{r.scoreInitialized && <ScoreVersionTag version="V3" />}');
    expect(read("src/passport/PassportSections.tsx")).toContain('<ScoreVersionTag version="V3" />');
  });
  test("a V3 file never says V2.3 and a V2.3 file never says V3", () => {
    for (const f of ["src/passport/PassportsList.tsx", "src/passport/PassportSections.tsx"]) {
      expect(read(f)).not.toContain('version="V2.3"');
    }
    for (const f of ["src/App.tsx", "src/AiWidget.tsx"]) {
      expect(read(f)).not.toContain('version="V3"');
    }
  });
});

describe("only the display changed, not the scoring", () => {
  test("the score contracts and the tier rules are untouched", () => {
    expect(tierLabel(0, "Bronze")).toBe("Unrated");
    expect(tierLabel(300, "Silver")).toBe("Silver");
    expect(read("contracts/PulseScoreV2.sol")).toContain("INITIAL_SCORE = 400");
    expect(read("contracts/v3/PulseScoreV3.sol")).toContain("INITIAL_SCORE = 400");
  });
});
