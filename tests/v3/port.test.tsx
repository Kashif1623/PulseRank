// "Stream again" and "Stream to this agent" for V3: values handed to the V3 Funder form once, never sent anywhere.
import { beforeEach, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { Window } from "happy-dom";
import { installWagmiMock, wagmiState } from "../helpers/wagmi-mock";
import { V3_WRITE_CHAINS } from "../../src/v3/deployments";
import { clearV3Prefill, durationFields, getV3Prefill, sanitizePrefill, setV3Prefill } from "../../src/v3/prefill";
import { resetSelection, setSelection } from "../../src/v3/selection";

installWagmiMock();
mock.module("connectkit", () => ({ ConnectKitButton: () => <button>Connect wallet</button> }));
const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { V3FunderPanel } = await import("../../src/v3/V3FunderPanel");
const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
const BASE = 84532, ARC = 5042002;
beforeEach(() => { resetSelection(); clearV3Prefill(); wagmiState.account = { isConnected: false }; wagmiState.read = undefined; });

describe("the hand-over itself", () => {
  test("durations are shown in the largest unit that divides evenly", () => {
    expect([60, 300, 3600, 7200, 86400, 172800, 90, 100].map((s) => durationFields(s))).toEqual([
      { value: "1", unit: "minutes" }, { value: "5", unit: "minutes" }, { value: "1", unit: "hours" }, { value: "2", unit: "hours" },
      { value: "1", unit: "days" }, { value: "2", unit: "days" }, { value: "1.5", unit: "minutes" }, { value: "1.667", unit: "minutes" },
    ]);
  });
  test("only well-formed values get through", () => {
    expect(sanitizePrefill({ chainId: BASE, agentId: "4", amount: "1.5", durationSecs: 720, mode: 1 })).toEqual({ chainId: BASE, agentId: "4", amount: "1.5", durationSecs: 720, mode: 1 });
    expect(sanitizePrefill({ chainId: 1, agentId: "4" })).toBeNull();                                  // not a V3 test network
    expect(sanitizePrefill({ chainId: 5042, agentId: "4" })).toBeNull();                               // V2.3 Arc Mainnet is never a target
    expect(sanitizePrefill({ chainId: BASE, agentId: "4; drop" })).toBeNull();
    expect(sanitizePrefill({ chainId: BASE, agentId: "" })).toBeNull();
    expect(sanitizePrefill({ chainId: BASE, agentId: "4", amount: "1e9", durationSecs: -5, mode: 9 })).toEqual({ chainId: BASE, agentId: "4" });
    expect(sanitizePrefill({ chainId: BASE, agentId: "4", amount: "0.1234567" })).toEqual({ chainId: BASE, agentId: "4" });
    expect(sanitizePrefill({ chainId: BASE, agentId: "4", durationSecs: 400 * 86400 })).toEqual({ chainId: BASE, agentId: "4" });
  });
  test("set, read and clear; a bad value changes nothing", () => {
    expect(setV3Prefill({ chainId: 1, agentId: "4" })).toBe(false);
    expect(getV3Prefill()).toBeNull();
    expect(setV3Prefill({ chainId: ARC, agentId: "2" })).toBe(true);
    expect(getV3Prefill()).toEqual({ chainId: ARC, agentId: "2" });
    clearV3Prefill();
    expect(getV3Prefill()).toBeNull();
    expect(V3_WRITE_CHAINS.map((c) => c.chainId)).toContain(ARC);
  });
});

describe("the V3 Funder form takes the values (real DOM)", () => {
  const win = new Window({ url: "https://www.pulserank.tech/" });
  Object.assign(globalThis, { window: win, document: win.document, navigator: win.navigator, HTMLElement: win.HTMLElement, Node: win.Node, IS_REACT_ACT_ENVIRONMENT: true });
  type Root = ReturnType<typeof createRoot>;
  let host: HTMLElement, root: Root;
  async function mount() {
    host = win.document.createElement("div") as unknown as HTMLElement; win.document.body.appendChild(host as never);
    root = createRoot(host);
    await act(async () => { root.render(createElement(V3FunderPanel)); });
  }
  const unmount = async () => { await act(async () => { root.unmount(); }); host.remove(); };

  test("Stream again fills agent, amount, duration and mode, then the hand-over is used up", async () => {
    setSelection({ version: "v3", chainId: BASE });
    wagmiState.account = { isConnected: true, address: "0x1111111111111111111111111111111111111111", chainId: BASE };
    wagmiState.read = (a) => (a.functionName === "getAgentsByOwner" ? [] : undefined);
    await mount();
    await act(async () => { setV3Prefill({ chainId: BASE, agentId: "4", amount: "1", durationSecs: 720, mode: 1 }); });
    const inputs = [...host.querySelectorAll("input")].map((i) => (i as HTMLInputElement).value);
    expect(inputs).toContain("4");            // the agent
    expect(inputs).toContain("1");            // the amount (and 12 minutes below)
    expect(inputs).toContain("12");
    expect(getV3Prefill()).toBeNull();
    expect(host.querySelector("#v3-propose")).not.toBeNull();
    await unmount();
  });
  test("a hand-over made before the form exists (from a scanned card) is applied when the Funder tab opens", async () => {
    setSelection({ version: "v3", chainId: ARC });
    expect(setV3Prefill({ chainId: ARC, agentId: "7" })).toBe(true);
    wagmiState.account = { isConnected: true, address: "0x1111111111111111111111111111111111111111", chainId: ARC };
    wagmiState.read = (a) => (a.functionName === "getAgentsByOwner" ? [] : undefined);
    await mount();
    expect([...host.querySelectorAll("input")].map((i) => (i as HTMLInputElement).value)).toContain("7");
    expect(getV3Prefill()).toBeNull();
    await unmount();
  });
  test("a hand-over for another network waits and is not applied to this form", async () => {
    setSelection({ version: "v3", chainId: BASE });
    expect(setV3Prefill({ chainId: ARC, agentId: "9" })).toBe(true);
    wagmiState.account = { isConnected: true, address: "0x1111111111111111111111111111111111111111", chainId: BASE };
    wagmiState.read = (a) => (a.functionName === "getAgentsByOwner" ? [] : undefined);
    await mount();
    expect([...host.querySelectorAll("input")].map((i) => (i as HTMLInputElement).value)).not.toContain("9");
    await unmount();
  });
});

describe("where the buttons are", () => {
  test("a finished V3 stream offers Stream again, and a scanned V3 card for a registered agent offers Stream to this agent", () => {
    const list = read("src/v3/V3StreamList.tsx");
    expect(list).toMatch(/V3_STATUS\.Completed && \([\s\S]*data-stream-again[\s\S]*Stream again/);
    const card = read("src/v3/ScannedCardV3.tsx");
    expect(card).toContain("data-stream-to-agent");
    expect(card).toContain('detail: "funder"');
    expect(card).toContain('setSelection({ version: "v3"');
  });
  test("neither touches V2.3 or sends a transaction", () => {
    for (const f of ["src/v3/prefill.ts", "src/v3/V3StreamList.tsx"]) expect(read(f)).not.toMatch(/contracts\.json|useFundStream|CONTRACTS\./);
    expect(read("src/v3/prefill.ts")).not.toMatch(/writeContract|sendTransaction/);
  });
});
