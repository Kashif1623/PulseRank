/**
 * QR decoding for the Agent Card scanner.
 *
 * Two sources, one result: the text inside the QR code, or null when none was found.
 *  - decodeQrFromFile: a photo or screenshot picked from the gallery or files.
 *  - decodeQrFromCanvas: one camera frame (used when the browser has no BarcodeDetector, e.g. iOS Safari).
 *
 * The browser's built-in BarcodeDetector is tried first because it is fast and handles skewed photos well.
 * jsQR is the fallback and is loaded only when needed, so it never weighs down the first page load.
 * Whatever text comes out is untrusted: the caller must still verify the card signature (decodeCard + verify).
 */

type NativeDetector = { detect: (src: ImageBitmapSource) => Promise<{ rawValue: string }[]> };

function nativeDetector(): NativeDetector | null {
  if (typeof window === "undefined" || !("BarcodeDetector" in window)) return null;
  try {
    const Ctor = (window as unknown as { BarcodeDetector: new (o: { formats: string[] }) => NativeDetector }).BarcodeDetector;
    return new Ctor({ formats: ["qr_code"] });
  } catch { return null; }
}

async function jsqrDecode(data: Uint8ClampedArray, width: number, height: number): Promise<string | null> {
  const { default: jsQR } = await import("jsqr");
  const hit = jsQR(data, width, height, { inversionAttempts: "attemptBoth" });
  return hit?.data ?? null;
}

/** Decode a QR from raw canvas pixels, retrying at smaller sizes (large photos often hide a small code). */
export async function decodeQrFromCanvas(canvas: HTMLCanvasElement): Promise<string | null> {
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx || canvas.width === 0 || canvas.height === 0) return null;
  const first = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const direct = await jsqrDecode(first.data, first.width, first.height);
  if (direct) return direct;
  // jsQR is sensitive to how many pixels one QR module covers. A photo may hide a small code (shrink), a small
  // screenshot of a dense code needs bigger modules (enlarge), and odd ratios alias, so try a ladder of sizes.
  const longSide = Math.max(canvas.width, canvas.height);
  const ratios = longSide < 900 ? [1.5, 1.25, 2, 1.75, 2.5, 3, 0.75] : [0.8, 0.6, 0.45, 0.33, 0.25, 1.25];
  for (const ratio of ratios) {
    const scale = ratio;
    if (longSide * scale > 3200 || longSide * scale < 160) continue;
    const w = Math.max(1, Math.round(canvas.width * scale));
    const h = Math.max(1, Math.round(canvas.height * scale));
    const small = document.createElement("canvas");
    small.width = w; small.height = h;
    const sctx = small.getContext("2d", { willReadFrequently: true });
    if (!sctx) continue;
    sctx.imageSmoothingEnabled = scale < 1; // enlarge with hard edges so module borders stay sharp
    sctx.drawImage(canvas, 0, 0, w, h);
    const img = sctx.getImageData(0, 0, w, h);
    const hit = await jsqrDecode(img.data, w, h);
    if (hit) return hit;
  }
  return null;
}

/** Decode a QR code from an image file picked by the user. Returns null when no code is found. */
export async function decodeQrFromFile(file: File): Promise<string | null> {
  if (!file.type.startsWith("image/")) throw new Error("Please choose an image file (PNG, JPG, WEBP, screenshot).");
  if (file.size > 25 * 1024 * 1024) throw new Error("That image is too large (25 MB max).");
  const bitmap = await createImageBitmap(file);
  try {
    const native = nativeDetector();
    if (native) {
      try {
        const found = await native.detect(bitmap);
        if (found[0]?.rawValue) return found[0].rawValue;
      } catch { /* fall through to jsQR */ }
    }
    // Cap the working size so a 12 MP photo does not freeze a phone; keep enough detail for dense codes.
    const maxSide = 2000;
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.fillStyle = "#ffffff"; // transparent PNGs: draw on white so the code has contrast
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return await decodeQrFromCanvas(canvas);
  } finally {
    bitmap.close();
  }
}

/** True when this browser can read a live camera feed (native detector or the jsQR fallback). */
export function canScanWithCamera(): boolean {
  return typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia;
}

export { nativeDetector };
