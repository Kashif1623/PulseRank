import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Download, FileText, Loader2, Share2, X } from "lucide-react";
import { toast } from "sonner";
import { T } from "./style";
import { downloadBlob, renderPng, shareSlip, slipFileName } from "./exportSlip";

/**
 * Full-screen receipt window used by the stream receipt and the swap receipt. It is drawn on document.body: a
 * position:fixed box inside a card with a blur effect is sized to that card instead of the screen, which is what
 * made the first receipt look like a small clipped box. Save PNG, Save PDF and Share live here once.
 */
export function SlipModal({ title, fileKind, fileId, shareText, shareUrl, onClose, children }: {
  title: string; fileKind: "stream" | "swap"; fileId: string; shareText: string; shareUrl: string; onClose: () => void; children: ReactNode;
}) {
  const sheet = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState<null | "png" | "share">(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    document.body.classList.add("slip-open");
    return () => { window.removeEventListener("keydown", onKey); document.body.style.overflow = prev; document.body.classList.remove("slip-open"); };
  }, [onClose]);

  const png = async () => {
    if (!sheet.current) return null;
    try { return await renderPng(sheet.current); } catch { toast.error("Could not create the picture. Use Save PDF instead."); return null; }
  };
  const savePng = async () => {
    setBusy("png");
    const blob = await png();
    if (blob) { downloadBlob(blob, slipFileName(fileKind, fileId)); toast.success("Picture saved"); }
    setBusy(null);
  };
  const share = async () => {
    setBusy("share");
    const blob = await png();
    if (blob) {
      const out = await shareSlip({ blob, filename: slipFileName(fileKind, fileId), title, text: shareText, url: shareUrl });
      if (out.result === "fallback") toast.info(`${out.copiedLink ? "Link copied" : "Link not copied"}${out.downloaded ? " and picture saved" : ""}. Sharing a picture is not available here.`);
    }
    setBusy(null);
  };

  const btn = "inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold disabled:opacity-60";
  return createPortal(
    <div className="receipt-portal fixed inset-0 z-[10000] overflow-y-auto bg-slate-900/60 p-3 sm:p-6" role="dialog" aria-modal="true" aria-label={title} onClick={onClose}>
      <div className="mx-auto flex min-h-full w-full max-w-xl items-start justify-center sm:items-center">
        <div className="w-full overflow-hidden rounded-2xl bg-white shadow-2xl" onClick={(e) => e.stopPropagation()}>
          <div className="no-print sticky top-0 z-10 flex flex-wrap items-center gap-2 border-b bg-white/95 p-3" style={{ borderColor: "#e2e8f0" }}>
            <button onClick={() => void savePng()} disabled={busy !== null} className={btn} style={{ background: T.accent, color: "#fff" }}>
              {busy === "png" ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />} Save PNG
            </button>
            <button onClick={() => window.print()} className={btn} style={{ border: `1px solid ${T.accent}`, color: T.accent }}><FileText size={13} /> Save PDF</button>
            <button onClick={() => void share()} disabled={busy !== null} className={btn} style={{ border: `1px solid ${T.accent}`, color: T.accent }}>
              {busy === "share" ? <Loader2 size={13} className="animate-spin" /> : <Share2 size={13} />} Share
            </button>
            <button onClick={onClose} aria-label="Close" className={`${btn} ml-auto`} style={{ border: "1px solid #cbd5e1", color: T.muted }}><X size={13} /> Close</button>
          </div>
          <div ref={sheet} className="receipt-print bg-white p-4 text-black sm:p-6">{children}</div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
