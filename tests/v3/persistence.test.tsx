// The version (V2.3 or V3) and the V3 test network are one shared choice across tabs, kept for the session; the footer and the
// register screen follow it; the faucet link sits in the V3 cards.
import { beforeEach, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { Window } from "happy-dom";
import { renderToStaticMarkup } from "react-dom/server";
import { installWagmiMock, wagmiState } from "../helpers/wagmi-mock";
import { footerContracts } from "../../src/v3/footer";
import { DEFAULT_SELECTION, SELECTION_KEY, getSelection, loadSelection, resetSelection, sanitizeSelection, selectedDeployment, setSelection } from "../../src/v3/selection";
import { V3_WRITE_CHAINS } from "../../src/v3/deployments";
import contractsJson from "../../src/contracts.json";
import baseSepolia from "../../contracts/deployments/v3-base-sepolia.json";
import arcTestnet from "../../contracts/deployments/v3-arc-testnet.json";

installWagmiMock();
mock.module("connectkit", () => ({ ConnectKitButton: () => <button>Connect wallet</button> }));
const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { FunderVersionSwitch } = await import("../../src/FunderVersionSwitch");
const { AgentVersionSwitch } = await import("../../src/AgentVersionSwitch");
const { V3FunderPanel } = await import("../../src/v3/V3FunderPanel");
const { V3AgentPanel } = await import("../../src/v3/V3AgentPanel");
const { V3RegisterCard } = await import("../../src/v3/V3RegisterCard");
const { FAUCET_TEXT, FAUCET_URL } = await import("../../src/v3/FaucetLink");

const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
const BASE = 84532, ARC = 5042002;
const WALLET = "0x1111111111111111111111111111111111111111";

class FakeStorage {
  data = new Map<string, string>();
  getItem(k: string) { return this.data.get(k) ?? null; }
  setItem(k: string, v: string) { this.data.set(k, v); }
  removeItem(k: string) { this.data.delete(k); }
}
const setStorage = (s: unknown) => Object.defineProperty(globalThis, "sessionStorage", { value: s, configurable: true, writable: true });

beforeEach(() => { setStorage(undefined); resetSelection(); wagmiState.account = { isConnected: false }; wagmiState.read = undefined; });

describe("the shared choice", () => {
  test("before the visitor chooses anything it is V2.3 and the first test network", () => {
    expect(getSelection()).toEqual({ version: "v2", chainId: BASE });
    expect(DEFAULT_SELECTION).toEqual({ version: "v2", chainId: BASE });
  });
  test("choosing V3 and a network sticks until the visitor changes it", () => {
    setSelection({ version: "v3" });
    setSelection({ chainId: ARC });
    expect(getSelection()).toEqual({ version: "v3", chainId: ARC });
    setSelection({ version: "v2" });                                 // only an explicit choice goes back to V2.3
    expect(getSelection()).toEqual({ version: "v2", chainId: ARC });
  });
  test("an unknown version or network is ignored, never stored", () => {
    setSelection({ version: "v3", chainId: ARC });
    setSelection({ version: "v9" as never, chainId: 1 });
    expect(getSelection().chainId).toBe(BASE);                       // an unknown chain falls back to the default network, not to mainnet
    expect(getSelection().version).toBe("v2");
    expect(sanitizeSelection({ version: "v3", chainId: 1 })).toEqual({ version: "v3", chainId: BASE });
    expect(sanitizeSelection(null)).toEqual(DEFAULT_SELECTION);
    expect(sanitizeSelection("v3")).toEqual(DEFAULT_SELECTION);
  });
  test("it is remembered for the session: written to session storage and read back", () => {
    const fake = new FakeStorage();
    setStorage(fake);
    setSelection({ version: "v3", chainId: ARC });
    expect(JSON.parse(fake.getItem(SELECTION_KEY)!)).toEqual({ version: "v3", chainId: ARC });
    expect(loadSelection()).toEqual({ version: "v3", chainId: ARC });          // what a reload of the page would read
  });
  test("damaged or foreign stored values fall back safely", () => {
    const fake = new FakeStorage();
    setStorage(fake);
    fake.setItem(SELECTION_KEY, "{not json");
    expect(loadSelection()).toEqual(DEFAULT_SELECTION);
    fake.setItem(SELECTION_KEY, JSON.stringify({ version: "mainnet", chainId: 1 }));
    expect(loadSelection()).toEqual(DEFAULT_SELECTION);
  });
  test("blocked storage (some wallet browsers) never throws, and the choice still holds in memory", () => {
    setStorage({ getItem() { throw new Error("SecurityError"); }, setItem() { throw new Error("SecurityError"); }, removeItem() { throw new Error("SecurityError"); } });
    expect(() => loadSelection()).not.toThrow();
    expect(() => setSelection({ version: "v3", chainId: ARC })).not.toThrow();
    expect(getSelection()).toEqual({ version: "v3", chainId: ARC });
  });
  test("selectedDeployment follows the chain, and V3_WRITE_CHAINS stays test networks only", () => {
    setSelection({ chainId: ARC });
    expect(selectedDeployment()?.name).toBe("Arc Testnet");
    expect(V3_WRITE_CHAINS.map((c) => c.chainId)).toEqual([BASE, ARC]);
  });
});

describe("moving between tabs keeps the choice (real DOM, the way the app mounts and unmounts tabs)", () => {
  const win = new Window({ url: "https://www.pulserank.tech/" });
  Object.assign(globalThis, { window: win, document: win.document, navigator: win.navigator, HTMLElement: win.HTMLElement, Node: win.Node, IS_REACT_ACT_ENVIRONMENT: true });
  type Root = ReturnType<typeof createRoot>;
  let host: HTMLElement, root: Root;
  const text = () => host.textContent ?? "";
  const tab = (label: string) => [...host.querySelectorAll('[role="tab"]')].find((b) => (b.textContent ?? "").trim() === label) as HTMLElement | undefined;
  const selected = (label: string) => tab(label)?.getAttribute("aria-selected") === "true";
  const click = async (el: Element | undefined) => { if (!el) throw new Error("tab not found"); await act(async () => { el.dispatchEvent(new win.MouseEvent("click", { bubbles: true })); }); };
  async function mount(node: ReturnType<typeof createElement>) {
    host = win.document.createElement("div") as unknown as HTMLElement; win.document.body.appendChild(host as never);
    root = createRoot(host);
    await act(async () => { root.render(node); });
  }
  async function unmount() { await act(async () => { root.unmount(); }); host.remove(); }
  const funder = () => createElement(FunderVersionSwitch, { v2: createElement("div", { id: "v2-funder" }, "V2 funder panel") });
  const agent = () => createElement(AgentVersionSwitch, { v2: createElement("div", { id: "v2-agent" }, "V2 agent panel") });

  test("Agent: pick V3 and Arc Testnet; Funder then opens on V3 and Arc Testnet, not V2.3 Mainnet or Base Sepolia", async () => {
    await mount(agent());
    expect(text()).toContain("V2 agent panel");                       // first visit: the default
    await click(tab("V3 · Test networks"));
    await click(tab("Arc Testnet"));
    expect(text()).toContain("You are on V3");
    await unmount();

    await mount(funder());                                             // switching tab = a new mount
    expect(text()).toContain("You are on V3");
    expect(text()).toContain("Test networks only. Test USDC, no real money.");
    expect(text()).not.toContain("V2 funder panel");
    expect(text()).not.toContain("Real USDC");
    expect(selected("V3 · Test networks")).toBe(true);
    expect(selected("Arc Testnet")).toBe(true);
    expect(selected("Base Sepolia")).toBe(false);
    expect(text()).toContain("on Arc Testnet");
    await unmount();
  });

  test("and back again: Agent still V3 on the network chosen in Funder", async () => {
    setSelection({ version: "v3", chainId: ARC });
    await mount(funder());
    await click(tab("Base Sepolia"));
    await unmount();
    await mount(agent());
    expect(text()).not.toContain("V2 agent panel");
    expect(selected("V3 · Test networks")).toBe(true);
    expect(selected("Base Sepolia")).toBe(true);
    await unmount();
  });

  test("only a click on V2.3 returns to V2.3, and that choice is kept too", async () => {
    setSelection({ version: "v3", chainId: ARC });
    await mount(funder());
    await click(tab("V2.3 · Arc Mainnet"));
    expect(text()).toContain("V2 funder panel");
    expect(text()).toContain("Live on Arc Mainnet. Real USDC.");
    await unmount();
    await mount(agent());
    expect(text()).toContain("V2 agent panel");
    await unmount();
  });

  test("Register card scroll: no wallet scrolls to the Connect Wallet card, not the register form; connecting then brings the form into view", async () => {
    const scrolled: string[] = [];
    Object.defineProperty(win.HTMLElement.prototype, "scrollIntoView", { value(this: { id: string }) { scrolled.push(this.id); }, configurable: true });
    setSelection({ version: "v3", chainId: ARC });
    wagmiState.account = { isConnected: false };
    await mount(createElement(V3AgentPanel, { entry: { chainId: ARC, openRegister: true } }));
    expect(scrolled).toEqual(["v3-connect-card"]);
    expect(text()).toContain("Connect your wallet to manage a V3 agent.");
    expect(text()).toContain("Connect your wallet to register");
    // The wallet connects: the screen swaps to the agent view, and the register form is the thing brought into view.
    wagmiState.account = { isConnected: true, address: WALLET, chainId: ARC };
    const ZERO = "0x0000000000000000000000000000000000000000";
    wagmiState.read = (a) => (a.functionName === "getAgentsByOwner" ? [] : a.functionName === "pendingPayouts" || a.functionName === "agentIdByName" ? 0n
      : a.functionName === "getAgent" ? { owner: ZERO, payout: ZERO, name: "0x", active: false } : a.functionName === "isAuthorizedFor" ? false : a.functionName === "payoutOf" ? ZERO : undefined);
    await act(async () => { root.render(createElement(V3AgentPanel, { entry: { chainId: ARC, openRegister: true } })); });
    expect(scrolled).toEqual(["v3-connect-card", "v3-register"]);
    expect(text()).not.toContain("Connect your wallet to register");
    await unmount();
  });
});

describe("footer contracts follow the version", () => {
  const v2 = contractsJson.contracts;
  const V2 = { registry: v2.PulseRegistryV2.address, score: v2.PulseScoreV2.address, task: v2.PulseTaskV2.address, stream: v2.PulseStreamV2.address };
  const base = "https://explorer.arc.io/address/";

  test("V2.3: labelled, and the Arc Mainnet addresses", () => {
    const f = footerContracts({ version: "v2", chainId: BASE }, V2, base);
    expect(f.label).toBe("V2.3 · Arc Mainnet contracts");
    expect(f.entries.map((e) => [e.label, e.addr])).toEqual([["Registry", V2.registry], ["Score", V2.score], ["Task", V2.task], ["Stream", V2.stream]]);
    expect(f.entries.every((e) => e.href.startsWith(base))).toBe(true);
  });
  test("V3 on Base Sepolia: labelled, and that network's V3 contracts", () => {
    const f = footerContracts({ version: "v3", chainId: BASE }, V2, base);
    expect(f.version).toBe("v3");
    expect(f.label).toBe("V3 · Base Sepolia (test network) contracts");
    const c = baseSepolia.contracts;
    expect(f.entries.map((e) => [e.label, e.addr.toLowerCase()])).toEqual([["Registry", c.PulseRegistryV3], ["Score", c.PulseScoreV3], ["Task", c.PulseTaskV3], ["Stream", c.PulseStreamV3]].map(([l, a]) => [l, a.toLowerCase()]));
    expect(f.entries.every((e) => !e.href.startsWith(base))).toBe(true);
  });
  test("V3 on Arc Testnet: its own contracts, not Base Sepolia's and not mainnet's", () => {
    const f = footerContracts({ version: "v3", chainId: ARC }, V2, base);
    expect(f.label).toBe("V3 · Arc Testnet (test network) contracts");
    const c = arcTestnet.contracts;
    expect(f.entries.map((e) => e.addr.toLowerCase())).toEqual([c.PulseRegistryV3, c.PulseScoreV3, c.PulseTaskV3, c.PulseStreamV3].map((a) => a.toLowerCase()));
    const v2all = Object.values(V2).map((a) => a.toLowerCase());
    expect(f.entries.some((e) => v2all.includes(e.addr.toLowerCase()))).toBe(false);
    expect(f.label).not.toMatch(/mainnet/i);
  });
  test("the footer in the app reads the shared choice and shows the label", () => {
    const app = read("src/App.tsx");
    const bar = app.slice(app.indexOf("function ContractBar"), app.indexOf("// ── Root App"));
    expect(bar).toContain("useSelection()");
    expect(bar).toContain("footerContracts(sel, CONTRACTS");
    expect(bar).toContain("{f.label}");
    expect(bar).not.toContain("CONTRACTS.registry");
  });
});

describe("the app keeps one choice", () => {
  const app = read("src/App.tsx");
  test("the home list uses the shared version instead of its own state", () => {
    const home = app.slice(app.indexOf("function LeaderboardHome"), app.indexOf("const DURATION_SHORTCUTS"));
    expect(home).toContain("useSelection()");
    expect(home).not.toMatch(/useState<"v2" \| "v3">/);
  });
  test("Try V3 (button and #/v3/register link) stores V3 on Arc Testnet before the tab opens", () => {
    expect(app).toMatch(/const open = \(\) => \{ setSelection\(\{ version: "v3", chainId: V3_ENTRY\.chainId \}\)/);
    expect(app).toMatch(/isV3EntryHash\(window\.location\.hash\)\) setSelection\(\{ version: "v3", chainId: V3_ENTRY\.chainId \}\)/);
  });
  test("no tab keeps its own version or network state any more", () => {
    for (const f of ["src/VersionSwitch.tsx", "src/v3/V3FunderPanel.tsx", "src/v3/V3AgentPanel.tsx", "src/v3/CreateCardV3.tsx"]) {
      const s = read(f);
      expect(s).not.toMatch(/useState<FunderVersion>|useState\(V3_WRITE_CHAINS\[0\]|useState\(\(\) => \(entry/);
      expect(s).toContain("useSelection");
    }
  });
});

describe("register button: connect hint", () => {
  const d = V3_WRITE_CHAINS.find((c) => c.chainId === ARC)!;
  test("no wallet: the button is disabled and 'Connect your wallet to register' sits right under it", () => {
    wagmiState.account = { isConnected: false };
    const out = renderToStaticMarkup(<V3RegisterCard d={d} defaultOpen />);
    expect(out).toMatch(/<button type="submit" disabled=""/);
    expect(out).toContain("Connect your wallet to register");
    expect(out.indexOf("Connect your wallet to register")).toBeGreaterThan(out.indexOf('type="submit"'));
  });
  test("with a wallet there is no hint", () => {
    wagmiState.account = { isConnected: true, address: WALLET };
    expect(renderToStaticMarkup(<V3RegisterCard d={d} defaultOpen />)).not.toContain("Connect your wallet to register");
  });
  test("the panel's Connect Wallet card has an anchor id and the register form no longer asks to be scrolled to before a wallet is connected", () => {
    const panel = read("src/v3/V3AgentPanel.tsx");
    expect(panel).toContain('id="v3-connect-card"');
    expect(panel).toContain("<V3RegisterCard key={d.chainId} d={d} defaultOpen />");
    expect(panel).toContain("<AgentSide key={d.chainId} d={d} openRegister={asked?.openRegister} />");
  });
});

describe("faucet link in the V3 cards", () => {
  const link = (html: string) => html.match(/<a [^>]*data-faucet-link[^>]*>/g) ?? [];
  test("Funder V3 card", () => {
    const out = renderToStaticMarkup(<V3FunderPanel />);
    expect(link(out)).toHaveLength(1);
    expect(out).toContain(`href="${FAUCET_URL}"`);
    expect(out).toContain(FAUCET_TEXT);
    expect(FAUCET_URL).toBe("https://faucet.circle.com");
    expect(link(out)[0]).toContain('rel="noopener noreferrer"');
  });
  test("Agent V3 card: on the connect card and in the register card", () => {
    const out = renderToStaticMarkup(<V3AgentPanel />);
    expect(link(out).length).toBe(2);
    expect(out).toContain("Get test USDC");
  });
  test("V2.3 screens do not get it", () => {
    expect(link(renderToStaticMarkup(<FunderVersionSwitch v2={<div>V2 funder panel</div>} />))).toHaveLength(0);
    expect(link(renderToStaticMarkup(<AgentVersionSwitch v2={<div>V2 agent panel</div>} />))).toHaveLength(0);
  });
});
