import { describe, expect, test } from "bun:test";
import { PNG_SCALE, downloadBlob, renderPng, shareSlip, slipFileName, type DownloadEnv, type ShareNav } from "../../src/passport/exportSlip";

const png = () => new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" });

describe("rendering the slip as a picture", () => {
  test("renders at 2x on white, so a phone gallery shows it sharp", async () => {
    let seen: { pixelRatio: number; backgroundColor: string } | null = null;
    const blob = await renderPng({} as HTMLElement, async (_n, o) => { seen = o; return png(); });
    expect(PNG_SCALE).toBe(2);
    expect(seen).toEqual({ pixelRatio: 2, backgroundColor: "#ffffff" });
    expect(blob.size).toBeGreaterThan(0);
  });
  test("an empty or failed render is an error, never an empty file", async () => {
    await expect(renderPng({} as HTMLElement, async () => null)).rejects.toThrow("could not be created");
    await expect(renderPng({} as HTMLElement, async () => new Blob([]))).rejects.toThrow("could not be created");
  });
});

describe("file names", () => {
  test("only safe characters", () => {
    expect(slipFileName("stream", "84532-2-7")).toBe("pulserank-stream-receipt-84532-2-7.png");
    expect(slipFileName("swap", "0xabc", "pdf")).toBe("pulserank-swap-receipt-0xabc.pdf");
    expect(slipFileName("swap", "../../etc/passwd")).toBe("pulserank-swap-receipt-etc-passwd.png");
    expect(slipFileName("stream", "///")).toBe("pulserank-stream-receipt-receipt.png");
    expect(slipFileName("stream", "x".repeat(200)).length).toBeLessThan(100);
  });
});

describe("downloading", () => {
  test("creates a link, clicks it and frees the object url", async () => {
    const log: string[] = [];
    const a = { href: "", download: "", click: () => log.push("click"), remove: () => log.push("remove") };
    const env: DownloadEnv = {
      createObjectURL: () => { log.push("create"); return "blob:x"; }, revokeObjectURL: () => log.push("revoke"),
      createAnchor: () => a, append: () => log.push("append"),
    };
    downloadBlob(png(), "r.png", env);
    expect(a.href).toBe("blob:x");
    expect(a.download).toBe("r.png");
    expect(log.slice(0, 4)).toEqual(["create", "append", "click", "remove"]);
    await new Promise((r) => setTimeout(r, 1100));
    expect(log).toContain("revoke");
  });
});

describe("sharing", () => {
  const base = { blob: png(), filename: "r.png", title: "Receipt", text: "PulseRank receipt", url: "https://explorer.example/tx/0x1" };
  test("shares the PNG as a file when the browser can (WhatsApp, Telegram, X open directly)", async () => {
    let got: ShareData | null = null;
    const nav: ShareNav = { canShare: (d) => Array.isArray(d.files) && d.files.length === 1, share: async (d) => { got = d; } };
    const out = await shareSlip({ ...base, nav, download: () => { throw new Error("must not download"); } });
    expect(out).toEqual({ result: "shared", copiedLink: false, downloaded: false });
    const file = (got as unknown as ShareData).files![0];
    expect(file.name).toBe("r.png");
    expect(file.type).toBe("image/png");
    expect((got as unknown as ShareData).text).toContain(base.url);
  });
  test("closing the share sheet is not an error and triggers no fallback", async () => {
    const nav: ShareNav = { canShare: () => true, share: async () => { throw new DOMException("closed", "AbortError"); } };
    let downloaded = false;
    const out = await shareSlip({ ...base, nav, download: () => { downloaded = true; } });
    expect(out.result).toBe("cancelled");
    expect(downloaded).toBe(false);
  });
  test("a browser that cannot share files copies the link and downloads the PNG", async () => {
    let copied = ""; let saved = "";
    const nav: ShareNav = { canShare: () => false, share: async () => { throw new Error("no"); }, clipboard: { writeText: async (t) => { copied = t; } } };
    const out = await shareSlip({ ...base, nav, download: (_b, f) => { saved = f; } });
    expect(out).toEqual({ result: "fallback", copiedLink: true, downloaded: true });
    expect(copied).toBe(base.url);
    expect(saved).toBe("r.png");
  });
  test("a desktop with no share at all still ends with both fallbacks", async () => {
    let copied = ""; let saved = false;
    const out = await shareSlip({ ...base, nav: { clipboard: { writeText: async (t) => { copied = t; } } }, download: () => { saved = true; } });
    expect(out.result).toBe("fallback");
    expect(copied).toBe(base.url);
    expect(saved).toBe(true);
  });
  test("a share that fails for another reason falls back instead of leaving nothing", async () => {
    const nav: ShareNav = { canShare: () => true, share: async () => { throw new Error("NotAllowedError: no gesture"); }, clipboard: { writeText: async () => {} } };
    const out = await shareSlip({ ...base, nav, download: () => {} });
    expect(out.result).toBe("fallback");
    expect(out.downloaded).toBe(true);
  });
  test("copy and download failures are reported honestly", async () => {
    const nav: ShareNav = { clipboard: { writeText: async () => { throw new Error("denied"); } } };
    const out = await shareSlip({ ...base, nav, download: () => { throw new Error("blocked"); } });
    expect(out).toEqual({ result: "fallback", copiedLink: false, downloaded: false });
  });
});
