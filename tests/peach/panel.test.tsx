import { beforeEach, describe, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Window } from "happy-dom";

// The panel talks to wagmi and react-query; both are replaced so it can be rendered on its own.
import { installWagmiMock, wagmiState } from "../helpers/wagmi-mock";
installWagmiMock();
mock.module("@tanstack/react-query", () => ({ useQueryClient: () => ({ invalidateQueries: () => undefined }) }));
let account: typeof wagmiState.account = { isConnected: false };
let balance: bigint | undefined = 25_000_000n;
const sync = () => { wagmiState.account = account; wagmiState.balance = balance; };

const { PeachSwapPanel } = await import("../../src/peach/PeachSwapPanel");
const html = () => { sync(); return renderToStaticMarkup(<PeachSwapPanel />); };

beforeEach(() => { account = { isConnected: false }; balance = 25_000_000n; sync(); });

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
