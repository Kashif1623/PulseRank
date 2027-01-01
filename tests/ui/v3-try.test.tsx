import { beforeEach, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";

import { installWagmiMock, wagmiState } from "../helpers/wagmi-mock";
import { resetSelection, setSelection } from "../../src/v3/selection";
installWagmiMock();
mock.module("connectkit", () => ({ ConnectKitButton: () => <button>Connect wallet</button> }));

const { V3TryBanner, V3_TRY_LINE, V3_TRY_TITLE, V3_TRY_BUTTON, V3_TRY_EXAMPLE, EXAMPLE_PASSPORT_PATH, V3_ENTRY, V3_ENTRY_EVENT, isV3EntryHash, openV3Register } = await import("../../src/V3TryBanner");
const { AgentVersionSwitch } = await import("../../src/AgentVersionSwitch");
const { V3_WRITE_CHAINS } = await import("../../src/v3/deployments");
const { STEPS } = await import("../../src/OnboardingTour");

const app = readFileSync("src/App.tsx", "utf8");
beforeEach(() => { resetSelection(); wagmiState.account = { isConnected: false }; wagmiState.read = undefined; });

describe("the 'Try V3 on testnet' section", () => {
  const out = renderToStaticMarkup(<V3TryBanner />);
  test("says what is live where, in the agreed words", () => {
    expect(V3_TRY_TITLE).toBe("Try V3 on testnet");
    expect(V3_TRY_LINE).toBe("V3 Agent Passports are live on Arc Testnet and Base Sepolia with test USDC. V2.3 stays live on Arc Mainnet.");
    expect(out).toContain(V3_TRY_TITLE);
    expect(out).toContain(V3_TRY_LINE);
  });
  test("never says V3 is on mainnet: the only mention of Mainnet is that V2.3 stays live there", () => {
    const text = out.replace(/<[^>]+>/g, " ");
    expect(text.replace(V3_TRY_LINE, "")).not.toMatch(/mainnet/i);
    expect(V3_TRY_LINE.match(/mainnet/gi)).toHaveLength(1);
    expect(V3_TRY_LINE.indexOf("V2.3 stays live on Arc Mainnet")).toBeGreaterThan(V3_TRY_LINE.indexOf("test USDC"));
    expect(text).toContain("Test USDC");
  });
  test("a big main button and a smaller example link", () => {
    expect(out).toContain(V3_TRY_BUTTON);
    expect(V3_TRY_BUTTON).toBe("Register a V3 agent on Arc Testnet");
    expect(out).toMatch(/<button type="button"[^>]*min-h-\[48px\]/);
    expect(out).toContain(`href="${EXAMPLE_PASSPORT_PATH}"`);
    expect(out).toContain(V3_TRY_EXAMPLE);
    expect(out).toMatch(/<a [^>]*text-xs/);
  });
  test("the example passport is a real V3 test-network agent path", () => {
    expect(EXAMPLE_PASSPORT_PATH).toBe("/agent/5042002/2");
    expect(V3_WRITE_CHAINS.map((c) => c.chainId)).toContain(Number(EXAMPLE_PASSPORT_PATH.split("/")[2]));
  });
  test("the button opens Arc Testnet with the register form, which exists in the V3 deployments", () => {
    expect(V3_ENTRY).toEqual({ chainId: 5042002, openRegister: true });
    expect(V3_WRITE_CHAINS.find((c) => c.chainId === V3_ENTRY.chainId)?.name).toBe("Arc Testnet");
  });
});

describe("opening the V3 register screen", () => {
  test("the button asks the app through one event", () => {
    const seen: Event[] = [];
    openV3Register({ dispatchEvent: (e) => { seen.push(e); return true; } });
    expect(seen).toHaveLength(1);
    expect(seen[0].type).toBe(V3_ENTRY_EVENT);
  });
  test("a #/v3/register link does the same", () => {
    for (const ok of ["#/v3/register", "#/v3/register/"]) expect(isV3EntryHash(ok)).toBe(true);
    for (const no of ["", "#/a/abc", "#/v3", "#/v3/registerx", "#/agent/7", "/v3/register"]) expect(isV3EntryHash(no)).toBe(false);
  });
  test("coming from the landing page, the Agent tab opens on V3 with Arc Testnet selected and the register form open, even before a wallet is connected", () => {
    setSelection({ version: "v3", chainId: 5042002 });   // what the app stores when the button is pressed
    const out = renderToStaticMarkup(<AgentVersionSwitch v2={<div id="v2">V2 agent</div>} startOnV3 />);
    expect(out).toContain("You are on V3");
    expect(out).not.toContain('id="v2"');
    expect(out).toMatch(/aria-selected="true"[^>]*>Arc Testnet</);
    expect(out).toContain("Register a new V3 agent on Arc Testnet");
    expect(out).toMatch(/<details[^>]*id="v3-register"[^>]*open=""/);
    expect(out).toContain("Your wallet will be asked to switch to Arc Testnet when you register. Test USDC only.");
    expect(out).toContain("Connect your wallet to manage a V3 agent.");
  });
  test("a normal visit to the Agent tab is still V2.3", () => {
    const out = renderToStaticMarkup(<AgentVersionSwitch v2={<div id="v2">V2 agent</div>} />);
    expect(out).toContain('id="v2"');
    expect(out).toContain("You are on V2.3");
    expect(out).not.toContain("Register a new V3 agent");
  });
});

describe("the landing page (App.tsx)", () => {
  const home = app.slice(app.indexOf("function LeaderboardHome"), app.indexOf("const DURATION_SHORTCUTS"));
  test("the V3 section is the first thing on the home page, above the V2.3 / V3 switcher", () => {
    expect(home.indexOf("<V3TryBanner />")).toBeGreaterThan(-1);
    expect(home.indexOf("<V3TryBanner />")).toBeLessThan(home.indexOf('aria-label="Network"'));
  });
  test("the mainnet tab and stats are labelled V2.3 on Arc Mainnet", () => {
    expect(home).toContain('"V2.3 · Arc Mainnet"');
    expect(app).toContain('data-testid="v2-label"');
    expect(app).toContain("V2.3 on Arc Mainnet</span>");
    expect(app.match(/· V2\.3 on Arc Mainnet/g)?.length).toBeGreaterThanOrEqual(2);   // chart and "Your Streams"; the feed tags every row instead
  });
  test("V3 is never described as being on mainnet anywhere in the landing code", () => {
    const banner = readFileSync("src/V3TryBanner.tsx", "utf8");
    expect(banner).not.toMatch(/V3[^.\n]{0,60}mainnet/i);
    expect(home).not.toMatch(/V3[^.\n]{0,40}Arc Mainnet/);
  });
  test("the app wires the button, the hash link and the one-time start", () => {
    expect(app).toContain("V3_ENTRY_EVENT");
    expect(app).toContain("isV3EntryHash(window.location.hash)");
    expect(app).toContain("startOnV3={v3Start} onStarted={clearV3Start}");
    expect(app).toContain("<LeaderboardHome setTab={setTab} />");   // unchanged for the existing tests
  });
});

describe("the welcome tour mentions V3 accurately", () => {
  const welcome = STEPS.find((s) => /Welcome/i.test(s.title))!.body;
  test("the first step says V3 is live on the test networks with test USDC and points to the card at the top", () => {
    expect(STEPS[0].title).toBe("Welcome to PulseRank");
    expect(welcome).toContain("New: V3 Agent Passports are live on Arc Testnet and Base Sepolia with test USDC");
    expect(welcome).toContain("Try them from the card at the top of the page.");
    expect(welcome).toContain("testnet only, no real money");
  });
  test("it still says the live protocol is V2.3 on Arc Mainnet, and never puts V3 on mainnet", () => {
    expect(welcome).toContain("V2.3 on Arc Mainnet");
    const v3Part = welcome.slice(welcome.indexOf("New: V3"));
    expect(v3Part).not.toMatch(/mainnet/i);
  });
  test("no other tour step claims V3 is on mainnet", () => {
    for (const s of STEPS) expect(s.body).not.toMatch(/V3[^.]{0,80}Arc Mainnet/);
  });
});
