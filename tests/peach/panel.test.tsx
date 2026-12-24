import { beforeEach, describe, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Window } from "happy-dom";

// The panel talks to wagmi and react-query; both are replaced so it can be rendered on its own.
import { installWagmiMock, wagmiState } from "../helpers/wagmi-mock";
installWagmiMock();
mock.module("@tanstack/react-query", () => ({ useQueryClient: () => ({ invalidateQueries: () => undefined }) }));
let account: typeof wagmiState.account = { isConnected: false };
let balance: bigint | undefined = 25_000_000n;
let usdcBalance: bigint | undefined;          // when set, the USDC balance differs from `balance` (which is used for EURC)
const sync = () => {
  wagmiState.account = account; wagmiState.balance = balance;
  wagmiState.balances = usdcBalance === undefined ? {} : { "0x3600000000000000000000000000000000000000": usdcBalance };
};

const { PeachSwapPanel } = await import("../../src/peach/PeachSwapPanel");
const html = () => { sync(); return renderToStaticMarkup(<PeachSwapPanel />); };

beforeEach(() => { account = { isConnected: false }; balance = 25_000_000n; usdcBalance = undefined; sync(); });

describe("Swap EURC to USDC via Peach", () => {
  test("shows nothing when no wallet is connected", () => {
    expect(html()).toBe("");
  });

  test("on a test network it says plainly that Peach is Arc Mainnet only", () => {
    account = { isConnected: true, address: "0x7BfEAfC7857C3b678F0beC15f9D25c26D4c08BA5", chainId: 5042002 };
    const out = html();
    expect(out).toContain("Swap EURC to USDC");
    expect(out).toContain("via Peach");
    expect(out).toContain("Arc Mainnet (chain 5042) only");
    expect(out).toContain("Test networks have no Peach liquidity");
  });

  test("on Arc Mainnet the panel is offered without the testnet warning", () => {
    account = { isConnected: true, address: "0x7BfEAfC7857C3b678F0beC15f9D25c26D4c08BA5", chainId: 5042 };
    const out = html();
    expect(out).toContain("Swap EURC to USDC");
    expect(out).toContain("via Peach");
    expect(out).not.toContain("Test networks have no Peach liquidity");
  });

  test("nothing in the panel talks about unlimited approvals", () => {
    account = { isConnected: true, address: "0x7BfEAfC7857C3b678F0beC15f9D25c26D4c08BA5", chainId: 5042 };
    expect(html().toLowerCase()).not.toContain("unlimited approval");
  });
});

describe("the card in a real DOM (Get quote is muted when there is nothing to swap)", () => {
  const MAIN = "0x7BfEAfC7857C3b678F0beC15f9D25c26D4c08BA5";
  async function mount() {
    const win = new Window({ url: "https://www.pulserank.tech/" });
    sync();
    Object.assign(globalThis, { window: win, document: win.document, HTMLElement: win.HTMLElement, Node: win.Node, IS_REACT_ACT_ENVIRONMENT: true });
    const { createRoot } = await import("react-dom/client");
    const { act, createElement } = await import("react");
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => { root.render(createElement(PeachSwapPanel)); });
    const header = host.querySelector("button")!;
    await act(async () => { header.dispatchEvent(new win.MouseEvent("click", { bubbles: true })); });
    const quote = () => [...host.querySelectorAll("button")].find((b) => /quote/i.test(b.textContent ?? "")) as HTMLButtonElement;
    return { host, root, act, quote };
  }

  test("with no EURC the button is disabled and says why", async () => {
    account = { isConnected: true, address: MAIN, chainId: 5042 };
    balance = 0n;
    const { host, root, act, quote } = await mount();
    expect(quote().disabled).toBe(true);
    expect(host.textContent).toContain("no EURC to swap");
    act(() => root.unmount());
  });

  test("with a balance: nothing typed is muted; Max fills the amount and enables the button", async () => {
    account = { isConnected: true, address: MAIN, chainId: 5042 };
    balance = 25_000_000n;
    const { host, root, act, quote } = await mount();
    expect(quote().disabled).toBe(true);
    expect(host.textContent).toContain("Enter an amount.");
    const max = [...host.querySelectorAll("button")].find((b) => b.textContent === "Max") as HTMLButtonElement;
    await act(async () => { max.dispatchEvent(new (globalThis.window as unknown as { MouseEvent: typeof MouseEvent }).MouseEvent("click", { bubbles: true })); });
    expect(quote().disabled).toBe(false);
    expect(host.textContent).not.toContain("Enter an amount.");
    act(() => root.unmount());
    // (Typing zero, text, or more than the balance is covered by the quoteInputState tests in quote-input.test.ts.)
  });

  test("the heading keeps 'Peach' with its line: two short lines, no orphan word", async () => {
    account = { isConnected: true, address: MAIN, chainId: 5042 };
    balance = 25_000_000n;
    const { host, root, act } = await mount();
    const lines = [...host.querySelectorAll("button")[0].querySelectorAll("span.block")].map((e) => e.textContent);
    expect(lines).toEqual(["Need USDC? Swap EURC to USDC", "via Peach · Arc Mainnet"]);
    act(() => root.unmount());
  });
});

describe("the direction toggle (mock wallet and balances, no transaction)", () => {
  const MAIN = "0x7BfEAfC7857C3b678F0beC15f9D25c26D4c08BA5";
  async function mount() {
    const win = new Window({ url: "https://www.pulserank.tech/" });
    sync();
    Object.assign(globalThis, { window: win, document: win.document, HTMLElement: win.HTMLElement, Node: win.Node, IS_REACT_ACT_ENVIRONMENT: true });
    const { createRoot } = await import("react-dom/client");
    const { act, createElement } = await import("react");
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => { root.render(createElement(PeachSwapPanel)); });
    const click = async (el: Element) => { await act(async () => { el.dispatchEvent(new win.MouseEvent("click", { bubbles: true })); }); };
    await click(host.querySelector("button")!);                                    // open the card
    const dir = (label: string) => [...host.querySelectorAll("[aria-label='Swap direction'] button")].find((b) => b.textContent === label) as HTMLButtonElement;
    const byText = (t: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === t) as HTMLButtonElement;
    const quote = () => [...host.querySelectorAll("button")].find((b) => /quote/i.test(b.textContent ?? "")) as HTMLButtonElement;
    const amount = () => (host.querySelector("input[inputmode='decimal']") as HTMLInputElement).value;
    return { host, root, act, click, dir, byText, quote, amount };
  }

  test("two buttons, EURC -> USDC selected first, and nothing else is offered", async () => {
    account = { isConnected: true, address: MAIN, chainId: 5042 };
    const { host, root, act, dir } = await mount();
    const buttons = [...host.querySelectorAll("[aria-label='Swap direction'] button")];
    expect(buttons.map((b) => b.textContent)).toEqual(["EURC → USDC", "USDC → EURC"]);
    expect(dir("EURC → USDC").getAttribute("aria-pressed")).toBe("true");
    expect(dir("USDC → EURC").getAttribute("aria-pressed")).toBe("false");
    act(() => root.unmount());
  });

  test("USDC -> EURC reads the USDC balance, relabels everything, and clears the amount", async () => {
    account = { isConnected: true, address: MAIN, chainId: 5042 };
    balance = 25_000_000n;           // EURC
    usdcBalance = 10_000_000n;       // USDC
    const { host, root, act, click, dir, byText } = await mount();
    expect(host.textContent).toContain("Need USDC? Swap EURC to USDC");
    expect(host.textContent).toContain("EURC to swap");
    expect(host.textContent).toContain("Balance: 25.000000 EURC");
    await click(byText("Max"));
    expect((host.querySelector("input[inputmode='decimal']") as HTMLInputElement).value).toBe("25.000000");
    await click(dir("USDC → EURC"));
    expect(host.textContent).toContain("Swap USDC to EURC");
    expect(host.textContent).toContain("USDC to swap");
    expect(host.textContent).toContain("Balance: 10.000000 USDC");
    expect(host.textContent).not.toContain("Balance: 25.000000");
    expect((host.querySelector("input[inputmode='decimal']") as HTMLInputElement).value).toBe("");     // the old EURC amount is gone
    expect(dir("USDC → EURC").getAttribute("aria-pressed")).toBe("true");
    act(() => root.unmount());
  });

  test("USDC pays the network fee on Arc, so Max keeps 0.05 USDC and says so", async () => {
    account = { isConnected: true, address: MAIN, chainId: 5042 };
    usdcBalance = 10_000_000n;
    const { host, root, act, click, dir, byText, amount } = await mount();
    await click(dir("USDC → EURC"));
    expect(host.textContent).toContain("Max keeps 0.050000 USDC");
    await click(byText("Max"));
    expect(amount()).toBe("9.950000");
    act(() => root.unmount());
  });

  test("with no USDC the USDC -> EURC quote button is muted and says why; EURC -> USDC is unaffected", async () => {
    account = { isConnected: true, address: MAIN, chainId: 5042 };
    balance = 25_000_000n;
    usdcBalance = 0n;
    const { host, root, act, click, dir, quote } = await mount();
    expect(quote().disabled).toBe(true);                                             // EURC side: nothing typed yet
    expect(host.textContent).toContain("Enter an amount.");
    await click(dir("USDC → EURC"));
    expect(quote().disabled).toBe(true);
    expect(host.textContent).toContain("This wallet has no USDC to swap.");
    await click(dir("EURC → USDC"));
    expect(host.textContent).not.toContain("no USDC");
    expect(host.textContent).toContain("Balance: 25.000000 EURC");
    act(() => root.unmount());
  });

  test("a USDC balance that is only the fee reserve gives Max = 0, so the quote stays muted", async () => {
    account = { isConnected: true, address: MAIN, chainId: 5042 };
    usdcBalance = 40_000n;               // 0.04 USDC: less than the reserve
    const { host, root, act, click, dir, byText, quote, amount } = await mount();
    await click(dir("USDC → EURC"));
    await click(byText("Max"));
    expect(amount()).toBe("0.000000");
    expect(quote().disabled).toBe(true);
    expect(host.textContent).toContain("Amount must be more than 0.");
    act(() => root.unmount());
  });
});
