import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { Window } from "happy-dom";

// A small real DOM: the slip is drawn on document.body through a portal, so only a real DOM can show it works.
const win = new Window({ url: "https://www.pulserank.tech/" });
Object.assign(globalThis, { window: win, document: win.document, navigator: win.navigator, HTMLElement: win.HTMLElement, Node: win.Node, IS_REACT_ACT_ENVIRONMENT: true });

const HASH_A = "0x" + "a".repeat(64);
const HASH_B = "0x" + "b".repeat(64);
const HASH_C = "0x" + "c".repeat(64);
import { installHtmlToImageMock, pngCalls } from "../helpers/html-to-image-mock";
installHtmlToImageMock();
mock.module("../../src/passport/useReceiptData", () => ({
  useRowProof: () => ({ isLoading: false, data: { proposedTx: HASH_A, settledTx: HASH_B, settledEvent: "StreamCompleted", taggedTx: HASH_C } }),
  useBlockTimes: () => ({ isLoading: false, data: { "100": 1_799_999_990, "120": 1_800_000_061 } }),
}));
const { createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { act } = await import("react");
const { ReceiptSlip } = await import("../../src/passport/ReceiptSlip");

const FUNDER = "0x00000000000000000000000000000000000000f1";
const chain = { chainId: 84532, name: "Base Sepolia", isTestnet: true, core: "0x00000000000000000000000000000000000000c0", registry: "0x00000000000000000000000000000000000000c1", passportViews: "0x00000000000000000000000000000000000000c2", workTags: "0x00000000000000000000000000000000000000c3" };
const ctx = { chainId: 84532, chainName: "Base Sepolia", isTestnet: true, agentId: 2n, agentName: "Sentinel", owner: "0x00000000000000000000000000000000000000a1", core: chain.core, passportUrl: "https://www.pulserank.tech/agent/84532/2" };
const c = { bucket: "verified", milestonesOpen: false, row: {
  streamId: 7n, funder: FUNDER, status: 3, selfFunded: false, totalAmount: 1_000_000n, livenessEarned: 999_999n, livenessRefund: 1n, trancheEarnedNow: 0n, trancheRefundedNow: 0n,
  unresolvedNow: 0n, agentEarnedNow: 999_999n, durationSecs: 60n, startTime: 1_800_000_000n, settledAt: 1_800_000_060n, outcome: 0, activeElapsedAtSettle: 60n, fullDuration: true,
  taskId: 0n, tagged: true, category: 2, proposedBlock: 100n, settledBlock: 120n, taggedBlock: 130n } } as never;

let closed = 0;
let printed = 0;
const clickedDownloads: string[] = [];
const shared: ShareData[] = [];
const origCreate = win.document.createElement.bind(win.document);
beforeAll(() => {
  (win as unknown as { print: () => void }).print = () => { printed++; };
  win.document.createElement = ((tag: string) => {
    const el = origCreate(tag) as unknown as HTMLAnchorElement;
    if (tag === "a") (el as unknown as { click: () => void }).click = () => { clickedDownloads.push(el.download); };
    return el;
  }) as typeof win.document.createElement;
  Object.defineProperty(win.navigator, "canShare", { value: (d: ShareData) => Array.isArray(d.files) && d.files.length > 0, configurable: true });
  Object.defineProperty(win.navigator, "share", { value: async (d: ShareData) => { shared.push(d); }, configurable: true });
});
afterAll(() => { win.document.createElement = origCreate as typeof win.document.createElement; });

async function open() {
  closed = 0;
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(createElement(ReceiptSlip, { chain, ctx, c, readAtBlock: 321n, onClose: () => { closed++; } } as never)); });
  await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
  return { host, root };
}
const portal = () => document.body.querySelector(".receipt-portal") as HTMLElement | null;
const button = (label: string) => [...document.body.querySelectorAll("button")].find((b) => (b.textContent ?? "").includes(label)) as HTMLElement;
const click = async (el: Element) => { await act(async () => { el.dispatchEvent(new win.MouseEvent("click", { bubbles: true })); await new Promise((r) => setTimeout(r, 80)); }); };

describe("receipt slip window", () => {
  test("it is a full-screen layer on document.body, not a box trapped inside the page card", async () => {
    const { host, root } = await open();
    const p = portal()!;
    expect(p).not.toBeNull();
    expect(p.parentElement).toBe(document.body);                 // outside the card: a blur effect on a parent would shrink "fixed"
    expect(host.contains(p)).toBe(false);
    expect(p.className).toContain("fixed");
    expect(p.className).toContain("inset-0");
    expect(p.className).toContain("overflow-y-auto");            // long slips scroll
    expect(p.getAttribute("role")).toBe("dialog");
    expect(document.body.style.overflow).toBe("hidden");         // the page behind does not scroll
    expect(document.body.classList.contains("slip-open")).toBe(true);   // print rules hide the page only while a slip is open
    act(() => root.unmount());
    expect(portal()).toBeNull();
    expect(document.body.style.overflow).toBe("");               // and is released again
    expect(document.body.classList.contains("slip-open")).toBe(false);  // and the page prints normally again
  });

  test("it shows the readable label, rounding dust, both transactions with blocks, and the three actions", async () => {
    const { root } = await open();
    const text = portal()!.textContent ?? "";
    expect(text).toContain("Research");
    expect(text).not.toContain("category 2");
    expect(text).toContain("Rounding dust returned to funder");
    expect(text).toContain("0.000001 USDC");
    expect(text).toContain(HASH_A);
    expect(text).toContain(HASH_B);
    expect(text).toContain("block 100");
    expect(text).toContain("block 120");
    expect(text).toContain("Read at block 321");
    expect(portal()!.querySelector("img[alt='QR code to the live passport']")).not.toBeNull();
    for (const label of ["Save PNG", "Save PDF", "Share", "Close"]) expect(button(label)).toBeTruthy();
    act(() => root.unmount());
  });

  test("Escape and the backdrop close it; a click inside the slip does not", async () => {
    const { root } = await open();
    await click(portal()!.querySelector(".receipt-print")!);
    expect(closed).toBe(0);
    await click(portal()!);
    expect(closed).toBe(1);
    await act(async () => { window.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape" })); });
    expect(closed).toBe(2);
    await click(button("Close"));
    expect(closed).toBe(3);
    act(() => root.unmount());
  });

  test("Save PDF opens the print dialog; the print styles show only the slip", async () => {
    const { root } = await open();
    await click(button("Save PDF"));
    expect(printed).toBe(1);
    const css = await Bun.file("src/index.css").text();
    const print = css.slice(css.indexOf("@media print"));
    expect(print).toContain("body.slip-open > *:not(.receipt-portal) { display: none !important; }");
    expect(print).toContain(".no-print { display: none !important; }");
    expect(portal()!.querySelector(".no-print")).not.toBeNull();     // the buttons are hidden when printing
    act(() => root.unmount());
  });

  test("Save PNG renders at 2x on white and downloads a safely named file", async () => {
    pngCalls.length = 0; clickedDownloads.length = 0;
    const { root } = await open();
    await click(button("Save PNG"));
    expect(pngCalls).toHaveLength(1);
    expect(pngCalls[0]).toMatchObject({ pixelRatio: 2, backgroundColor: "#ffffff" });
    expect(clickedDownloads).toEqual(["pulserank-stream-receipt-84532-2-7.png"]);
    act(() => root.unmount());
  });

  test("Share sends the PNG as a file to the system share sheet, with the settle transaction link", async () => {
    shared.length = 0;
    const { root } = await open();
    await click(button("Share"));
    expect(shared).toHaveLength(1);
    expect(shared[0].files![0].name).toBe("pulserank-stream-receipt-84532-2-7.png");
    expect(shared[0].files![0].type).toBe("image/png");
    expect(shared[0].text).toContain(HASH_B);                        // the explorer link of the settlement transaction
    act(() => root.unmount());
  });
});
