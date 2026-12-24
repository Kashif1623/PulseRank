// Saving and sharing a receipt slip: a crisp PNG (2x), the browser's print dialog for PDF, and the system share sheet.
// Every browser feature is passed in, so the behaviour (including the fallbacks) is tested without a browser.

export const PNG_SCALE = 2;

export type RenderFn = (node: HTMLElement, opts: { pixelRatio: number; backgroundColor: string }) => Promise<Blob | null>;

/** Renders the slip to a PNG at 2x, so a phone gallery shows it sharp. html-to-image is loaded only when needed. */
export async function renderPng(node: HTMLElement, render?: RenderFn): Promise<Blob> {
  const fn: RenderFn = render ?? (async (n, o) => (await import("html-to-image")).toBlob(n, { ...o, cacheBust: true }));
  const blob = await fn(node, { pixelRatio: PNG_SCALE, backgroundColor: "#ffffff" });
  if (!blob || blob.size === 0) throw new Error("The picture could not be created.");
  return blob;
}

/** A safe file name: letters, digits, dash and underscore only. */
export function slipFileName(kind: "stream" | "swap", id: string, ext: "png" | "pdf" = "png"): string {
  const clean = id.replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "receipt";
  return `pulserank-${kind}-receipt-${clean}.${ext}`;
}

export interface DownloadEnv {
  createObjectURL(b: Blob): string;
  revokeObjectURL(u: string): void;
  createAnchor(): { href: string; download: string; click(): void; remove(): void };
  append(a: unknown): void;
}
const browserEnv = (): DownloadEnv => ({
  createObjectURL: (b) => URL.createObjectURL(b),
  revokeObjectURL: (u) => URL.revokeObjectURL(u),
  createAnchor: () => document.createElement("a"),
  append: (a) => document.body.appendChild(a as Node),
});

export function downloadBlob(blob: Blob, filename: string, env: DownloadEnv = browserEnv()): void {
  const url = env.createObjectURL(blob);
  const a = env.createAnchor();
  a.href = url; a.download = filename;
  env.append(a); a.click(); a.remove();
  setTimeout(() => env.revokeObjectURL(url), 1000);
}

export interface ShareNav {
  share?: (data: ShareData) => Promise<void>;
  canShare?: (data: ShareData) => boolean;
  clipboard?: { writeText(text: string): Promise<void> };
}
export interface ShareOutcome {
  /** "shared": the share sheet took it. "cancelled": the person closed the sheet. "fallback": copy and download were used. */
  result: "shared" | "cancelled" | "fallback";
  copiedLink: boolean;
  downloaded: boolean;
}

/**
 * Shares the PNG as a file when the browser can (WhatsApp, Telegram, X and others then open directly). Otherwise it
 * copies the link and downloads the PNG, so desktop and older browsers still end with something usable.
 */
export async function shareSlip(opts: {
  blob: Blob; filename: string; title: string; text: string; url: string; nav?: ShareNav; download?: (b: Blob, f: string) => void;
}): Promise<ShareOutcome> {
  const nav: ShareNav = opts.nav ?? (typeof navigator !== "undefined" ? (navigator) : {});
  const download = opts.download ?? ((b, f) => downloadBlob(b, f));
  const file = new File([opts.blob], opts.filename, { type: "image/png" });
  const data: ShareData = { files: [file], title: opts.title, text: `${opts.text}\n${opts.url}` };
  if (typeof nav.share === "function" && typeof nav.canShare === "function" && nav.canShare({ files: [file] })) {
    try {
      await nav.share(data);
      return { result: "shared", copiedLink: false, downloaded: false };
    } catch (e) {
      if (e instanceof Error && e.name === "AbortError") return { result: "cancelled", copiedLink: false, downloaded: false };
      // Any other failure: fall through to the fallback so the person is never left with nothing.
    }
  }
  let copiedLink = false;
  try { await nav.clipboard?.writeText(opts.url); copiedLink = nav.clipboard !== undefined; } catch { copiedLink = false; }
  let downloaded = false;
  try { download(opts.blob, opts.filename); downloaded = true; } catch { downloaded = false; }
  return { result: "fallback", copiedLink, downloaded };
}
