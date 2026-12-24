// Swap Receipt Slip tests. EVERYTHING here is a clearly labelled MOCK fixture: no swap was made, no transaction exists,
// and nothing is sent to any chain. The tests prove what the slip says and does for a swap that WOULD have confirmed.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import QRCode from "qrcode";

import { installHtmlToImageMock, pngCalls } from "../helpers/html-to-image-mock";
installHtmlToImageMock();

const win = new Window({ url: "https://www.pulserank.tech/" });
Object.assign(globalThis, { window: win, document: win.document, HTMLElement: win.HTMLElement, Node: win.Node, IS_REACT_ACT_ENVIRONMENT: true });

const { createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { act } = await import("react");
const { SwapReceiptSlip } = await import("../../src/peach/SwapReceiptSlip");
const { SWAP_RECEIPT_NOTE, SWAP_RECEIPT_TITLE, buildSwapReceipt, effectiveRate, swapTxUrl } = await import("../../src/peach/swapReceipt");
const { PEACH_V2_ROUTER } = await import("../../src/peach/constants");
const { utc } = await import("../../src/passport/receipts");
const { buildTxExplorerUrl, buildAddressExplorerUrl } = await import("../../src/onchain-facts");
type Data = import("../../src/peach/swapReceipt").SwapReceiptData;

const HASH = ("0x" + "ab".repeat(32)) as `0x${string}`;
const OWNER = "0x7BfEAfC7857C3b678F0beC15f9D25c26D4c08BA5" as const;
/** MOCK: a swap EURC -> USDC that would have confirmed at block 12,345,678 at 2026-12-24 10:00:00 UTC. */
const MOCK_FORWARD: Data = { txHash: HASH, blockNumber: 12_345_678n, timestamp: 1_798_106_400, direction: "EURC_TO_USDC", owner: OWNER, amountIn: 25_000_000n, received: 26_784_675n, minReceived: 26_650_000n };
/** MOCK: a swap USDC -> EURC that would have confirmed at block 12,345,700. */
const MOCK_REVERSE: Data = { txHash: ("0x" + "cd".repeat(32)) as `0x${string}`, blockNumber: 12_345_700n, timestamp: 1_798_106_460, direction: "USDC_TO_EURC", owner: OWNER, amountIn: 1_000_000n, received: 935_236n, minReceived: 930_559n };

describe("the receipt's content (pure)", () => {
  test("EURC -> USDC: every field the slip must carry", () => {
    const slip = buildSwapReceipt(MOCK_FORWARD);
    const by = Object.fromEntries(slip.lines.map((l) => [l.label, l]));
    expect(slip.title).toBe("PulseRank x Peach Swap Receipt");
    expect(SWAP_RECEIPT_TITLE).toBe(slip.title);
    expect(by["Network"].value).toBe("Arc Mainnet (chain 5042)");
    expect(by["Status"].value).toBe("Confirmed in block 12345678");
    expect(by["Time (UTC)"].value).toBe(utc(1_798_106_400));
    expect(by["Direction"].value).toBe("EURC → USDC");
    expect(by["You paid"].value).toBe("25.000000 EURC");
    expect(by["You received"].value).toBe("26.784675 USDC");
    expect(by["Effective rate"].value).toBe("1 EURC = 1.071387 USDC");
    expect(by["Minimum guaranteed"].value).toBe("26.650000 USDC");
    expect(by["Router (Peach V2)"].value).toBe(PEACH_V2_ROUTER);
    expect(by["Router (Peach V2)"].href).toBe(buildAddressExplorerUrl(5042, PEACH_V2_ROUTER));
    expect(by["Transaction"].value).toBe(HASH);
    expect(by["Transaction"].href).toBe(buildTxExplorerUrl(5042, HASH));
    expect(slip.txUrl).toBe(swapTxUrl(HASH));
    expect(slip.notes[0]).toBe("Onchain swap receipt — not a tax invoice; verify directly on explorer.");
    expect(SWAP_RECEIPT_NOTE).toBe(slip.notes[0]);
  });
  test("USDC -> EURC: the same fields, with the tokens the other way round", () => {
    const by = Object.fromEntries(buildSwapReceipt(MOCK_REVERSE).lines.map((l) => [l.label, l.value]));
    expect(by["Direction"]).toBe("USDC → EURC");
    expect(by["You paid"]).toBe("1.000000 USDC");
    expect(by["You received"]).toBe("0.935236 EURC");
    expect(by["Effective rate"]).toBe("1 USDC = 0.935236 EURC");
    expect(by["Minimum guaranteed"]).toBe("0.930559 EURC");
  });
  test("the amounts are exact base units, never floats, and the rate rounds down at 6 decimals", () => {
    expect(effectiveRate(1_000_000n, 935_236n)).toBe("0.935236");
    expect(effectiveRate(3_000_000n, 1_000_000n)).toBe("0.333333");
    expect(effectiveRate(7n, 5n)).toBe("0.714285");
    expect(effectiveRate(0n, 5n)).toBeNull();
    const big = buildSwapReceipt({ ...MOCK_FORWARD, amountIn: 123_456_789_123_456n, received: 1n });
    expect(big.lines.find((l) => l.label === "You paid")?.value).toBe("123456789.123456 EURC");
  });
  test("an unreadable block time is said, never invented; the minimum line is omitted when unknown", () => {
    const slip = buildSwapReceipt({ ...MOCK_FORWARD, timestamp: undefined, minReceived: undefined });
    expect(slip.lines.find((l) => l.label === "Time (UTC)")?.value).toContain("Unavailable");
    expect(slip.lines.some((l) => l.label === "Minimum guaranteed")).toBe(false);
  });
  test("the explorer link goes to this exact transaction on chain 5042", () => {
    expect(swapTxUrl(HASH)).toContain(HASH);
    expect(swapTxUrl(HASH)).toBe(buildTxExplorerUrl(5042, HASH));
  });
});

// ---- the slip in a real DOM ----------------------------------------------------------------------------------
let closed = 0, printed = 0;
const downloads: string[] = [];
const shared: ShareData[] = [];
const qrTexts: string[] = [];
const origCreate = win.document.createElement.bind(win.document);
const origToDataURL = QRCode.toDataURL;
beforeAll(() => {
  (win as unknown as { print: () => void }).print = () => { printed++; };
  win.document.createElement = ((tag: string) => {
    const el = origCreate(tag) as unknown as HTMLAnchorElement;
    if (tag === "a") (el as unknown as { click: () => void }).click = () => { downloads.push(el.download); };
    return el;
  }) as typeof win.document.createElement;
  Object.defineProperty(win.navigator, "canShare", { value: (d: ShareData) => Array.isArray(d.files) && d.files.length > 0, configurable: true });
  Object.defineProperty(win.navigator, "share", { value: async (d: ShareData) => { shared.push(d); }, configurable: true });
  Object.defineProperty(globalThis, "navigator", { value: win.navigator, configurable: true });
  (QRCode as unknown as { toDataURL: (...a: unknown[]) => unknown }).toDataURL = (text: string, ...rest: unknown[]) => { qrTexts.push(text); return (origToDataURL as unknown as (...a: unknown[]) => unknown)(text, ...rest); };
});
afterAll(() => {
  win.document.createElement = origCreate as typeof win.document.createElement;
  (QRCode as unknown as { toDataURL: unknown }).toDataURL = origToDataURL;
});

async function open(data: Data) {
  closed = 0;
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(createElement(SwapReceiptSlip, { data, onClose: () => { closed++; } })); });
  await act(async () => { await new Promise((r) => setTimeout(r, 80)); });
  return { host, root };
}
const portal = () => document.body.querySelector(".receipt-portal") as HTMLElement | null;
const button = (label: string) => [...document.body.querySelectorAll("button")].find((b) => (b.textContent ?? "").includes(label)) as HTMLElement;
const click = async (el: Element) => { await act(async () => { el.dispatchEvent(new win.MouseEvent("click", { bubbles: true })); await new Promise((r) => setTimeout(r, 80)); }); };

for (const [name, data, paid, got] of [["EURC -> USDC", MOCK_FORWARD, "25.000000 EURC", "26.784675 USDC"], ["USDC -> EURC", MOCK_REVERSE, "1.000000 USDC", "0.935236 EURC"]] as const) {
  describe(`the Swap Receipt Slip window, ${name} (mock fixture)`, () => {
    test("is a full-screen layer on document.body showing the header, network, block, time, amounts, rate, hash and router", async () => {
      const { host, root } = await open(data);
      const p = portal()!;
      expect(p.parentElement).toBe(document.body);
      expect(host.contains(p)).toBe(false);
      expect(p.className).toContain("fixed");
      expect(p.className).toContain("inset-0");
      const text = p.textContent ?? "";
      expect(text).toContain("PulseRank x Peach Swap Receipt");
      expect(text).toContain("Arc Mainnet (chain 5042)");
      expect(text).toContain(`Confirmed in block ${data.blockNumber.toString()}`);
      expect(text).toContain(utc(data.timestamp!));
      expect(text).toContain(paid);
      expect(text).toContain(got);
      expect(text).toContain("Effective rate");
      expect(text).toContain(data.txHash);
      expect(text).toContain(PEACH_V2_ROUTER);
      expect(text).toContain("Onchain swap receipt — not a tax invoice; verify directly on explorer.");
      const hrefs = [...p.querySelectorAll("a")].map((a) => a.getAttribute("href"));
      expect(hrefs).toContain(buildTxExplorerUrl(5042, data.txHash));              // clickable explorer link to the exact transaction
      expect(hrefs).toContain(buildAddressExplorerUrl(5042, PEACH_V2_ROUTER));
      act(() => root.unmount());
      expect(portal()).toBeNull();
    });

    test("the QR encodes the exact transaction URL on the explorer", async () => {
      qrTexts.length = 0;
      const { root } = await open(data);
      expect(qrTexts).toEqual([buildTxExplorerUrl(5042, data.txHash)]);
      expect(portal()!.querySelector("img[alt='QR code to this transaction on the explorer']")).not.toBeNull();
      act(() => root.unmount());
    });

    test("Save PNG renders 2x on white and downloads a swap-named file; Save PDF prints; Escape closes", async () => {
      pngCalls.length = 0; downloads.length = 0; printed = 0;
      const { root } = await open(data);
      await click(button("Save PNG"));
      expect(pngCalls).toHaveLength(1);
      expect(pngCalls[0]).toMatchObject({ pixelRatio: 2, backgroundColor: "#ffffff" });
      expect(downloads).toEqual([`pulserank-swap-receipt-${data.txHash.slice(0, 18)}.png`]);
      await click(button("Save PDF"));
      expect(printed).toBe(1);
      await act(async () => { window.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape" })); });
      expect(closed).toBe(1);
      act(() => root.unmount());
    });

    test("Share sends the PNG file with the explorer link; without file sharing it copies the link and saves the PNG", async () => {
      shared.length = 0; downloads.length = 0;
      const { root } = await open(data);
      await click(button("Share"));
      expect(shared).toHaveLength(1);
      expect(shared[0].files![0].type).toBe("image/png");
      expect(shared[0].files![0].name).toBe(`pulserank-swap-receipt-${data.txHash.slice(0, 18)}.png`);
      expect(shared[0].text).toContain(buildTxExplorerUrl(5042, data.txHash));
      act(() => root.unmount());

      // A browser that cannot share files: the fallback copies the link and downloads the picture.
      let copied = "";
      Object.defineProperty(win.navigator, "canShare", { value: () => false, configurable: true });
      Object.defineProperty(win.navigator, "clipboard", { value: { writeText: async (t: string) => { copied = t; } }, configurable: true });
      const again = await open(data);
      await click(button("Share"));
      expect(shared).toHaveLength(1);                                                // nothing more went to the share sheet
      expect(copied).toBe(buildTxExplorerUrl(5042, data.txHash));
      expect(downloads).toEqual([`pulserank-swap-receipt-${data.txHash.slice(0, 18)}.png`]);
      Object.defineProperty(win.navigator, "canShare", { value: (d: ShareData) => Array.isArray(d.files) && d.files.length > 0, configurable: true });
      act(() => again.root.unmount());
    });
  });
}

describe("the panel hands the receipt to the slip", () => {
  test("a confirmed swap's receipt data opens SwapReceiptSlip from a 'Receipt' button", async () => {
    const panel = await Bun.file("src/peach/PeachSwapPanel.tsx").text();
    expect(panel).toContain("SwapReceiptSlip");
    expect(panel).toContain("state.receipt");
    expect(panel).toContain(">Receipt</button>");
    const hook = await Bun.file("src/peach/usePeachSwap.ts").text();
    expect(hook).toContain("receipt: slip");                                         // built from the confirmed receipt, not the quote
    expect(hook).toContain("getBlock({ blockNumber: receipt.blockNumber })");
  });
});
