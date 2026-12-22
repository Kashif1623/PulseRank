import { describe, expect, test } from "bun:test";
import QRCode from "qrcode";
import jsQR from "jsqr";
import { parsePassportPath, passportUrl } from "../../src/passport/proofLinks";

/** Draw the QR matrix into RGBA pixels (dark on white, 4-module quiet zone) exactly like a screen or a print would. */
function render(url: string, scale: number) {
  const qr = QRCode.create(url, { errorCorrectionLevel: "M" });
  const n = qr.modules.size;
  const quiet = 4;
  const size = (n + quiet * 2) * scale;
  const px = new Uint8ClampedArray(size * size * 4).fill(255);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    if (!qr.modules.get(x, y)) continue;
    for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) {
      const i = (((y + quiet) * scale + dy) * size + (x + quiet) * scale + dx) * 4;
      px[i] = 15; px[i + 1] = 23; px[i + 2] = 42; px[i + 3] = 255;
    }
  }
  return { px, size, modules: n };
}

describe("passport QR code", () => {
  const cases: [number, bigint][] = [[84532, 1n], [5042002, 12n], [84532, 98765n]];
  for (const [chainId, agentId] of cases) {
    test(`scans back to the exact passport link (chain ${chainId}, agent ${agentId})`, () => {
      const url = passportUrl(chainId, agentId);
      const { px, size } = render(url, 6);
      const got = jsQR(px, size, size);
      expect(got?.data).toBe(url);
      // and the scanned link opens the right passport
      expect(parsePassportPath(new URL(got!.data).pathname)).toEqual({ chainId, agentId });
    });
  }

  test("it is small and robust: a short link keeps the code simple, and it still scans at a small print size", () => {
    const url = passportUrl(84532, 7n);
    const { px, size, modules } = render(url, 3);
    expect(modules).toBeLessThanOrEqual(41); // version 6 or smaller: easy for any phone camera
    expect(jsQR(px, size, size)?.data).toBe(url);
  });

  test("the code holds only the link, never a stat", () => {
    const url = passportUrl(84532, 7n);
    expect(url).toBe("https://www.pulserank.tech/agent/84532/7");
    expect(url.length).toBeLessThan(60);
  });
});
