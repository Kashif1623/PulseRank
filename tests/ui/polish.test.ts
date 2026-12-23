import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { TRANSLATED_UI_LANGUAGES, showLanguageSwitcher } from "../../src/uiLanguages";
import { STEPS } from "../../src/OnboardingTour";
import { detectLang, pick } from "../../src/ai/language";

const src = (p: string) => readFileSync(resolve(import.meta.dirname, "../../src", p), "utf8");

describe("P3 language switcher", () => {
  test("only translated languages are offered, so the switcher is hidden today", () => {
    expect(TRANSLATED_UI_LANGUAGES).toEqual(["EN"]);
    expect(showLanguageSwitcher()).toBe(false);
  });
  test("the App renders no switcher while it is hidden", () => {
    const app = src("App.tsx");
    expect(app).toContain("if (!showLanguageSwitcher()) return null;");
    expect(app).not.toContain('["EN", "ZH", "ES"]');
  });
  test("the AI chat language detection is untouched", () => {
    expect(detectLang("mera masla kya hai")).toBe("roman");
    expect(detectLang("what is my score")).toBe("en");
    expect(pick("roman", { en: "a", roman: "b" })).toBe("b");
  });
});

describe("P4 the 400 baseline in the tour", () => {
  const register = STEPS.find(s => /Register/i.test(s.title))!.body;
  const hearts = STEPS.find(s => /Heartbeat/i.test(s.title))!.body;
  test("says the score is 0 until the first accepted stream, then 400 as a starting value", () => {
    expect(register).toContain("shows 0 until you accept your first stream");
    expect(register).toContain("400 (Silver tier)");
    expect(register).toContain("starting value, not earned work");
  });
  test("gives the tier cutoffs that the contracts use", () => {
    expect(register).toContain("Bronze under 300");
    expect(register).toContain("Silver 300 to 599");
    expect(register).toContain("Gold 600 to 799");
    expect(register).toContain("Elite 800 and up");
  });
  test("names V2 and V3 and no longer promises a flat 400 to every agent", () => {
    expect(register).toContain("V2");
    expect(register).toContain("V3");
    expect(register).not.toContain("Agents start with a score of 400");
  });
  test("heartbeat step matches the scoring rules", () => {
    expect(hearts).toContain("+1 score while at least 1 USDC of the stream is still unearned");
    expect(hearts).toContain("loses 100 score points");
    expect(hearts).toContain("funded by your own wallet earns no score");
    expect(hearts).not.toContain("Each heartbeat earns USDC");
  });
});

describe("P1 / P2 / M6 layout guards", () => {
  test("P1 the stat labels never truncate and use tighter tracking on phones", () => {
    const app = src("App.tsx");
    const i = app.indexOf("{s.label}</span>");
    const tag = app.slice(app.lastIndexOf("<span", i), i);
    expect(tag).toContain("whitespace-nowrap");
    expect(tag).not.toContain("truncate");
    expect(tag).toContain("tracking-wide sm:tracking-widest");
  });
  test("P2 the LIVE badge sits next to the title, not at the right edge under the AI button", () => {
    const app = src("App.tsx");
    const live = app.slice(app.lastIndexOf("<span", app.indexOf("            LIVE")), app.indexOf("            LIVE"));
    expect(live).not.toContain("ml-auto");
  });
  test("P2 the AI button is smaller and tucked in on phones", () => {
    const w = src("AiWidget.tsx");
    expect(w).toContain("w-12 h-12 sm:w-14 sm:h-14");
    expect(w).toContain("window.innerWidth < 640 ? 12 : 20");
  });
  test("M6 no floating Arc Studio overlay: the footer carries the attribution", () => {
    expect(src("main.tsx")).not.toContain("StudioWatermark");
    expect(src("App.tsx")).toContain("Built with Arc Studio");
    expect(src("passport/PassportPage.tsx")).toContain("Built with Arc Studio");
  });
  test("M6 the main pages keep bottom padding above the phone tab bar and the floating button", () => {
    expect(src("App.tsx")).toContain("pb-28 sm:pb-5");
    expect(src("passport/PassportPage.tsx")).toContain("pb-20");
  });
  test("M2 the home page has the V2 / V3 switcher and the passport list links to passports", () => {
    const app = src("App.tsx");
    expect(app).toContain("V3 Passports");
    expect(app).toContain("<LeaderboardHome setTab={setTab} />");
    expect(src("passport/PassportsList.tsx")).toContain("passportPath(r.chainId, r.agentId)");
  });
});
