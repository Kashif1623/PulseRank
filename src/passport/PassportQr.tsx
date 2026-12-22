import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { Copy, Download } from "lucide-react";
import { toast } from "sonner";

/**
 * The QR carries ONLY the passport URL. No stats are inside it, so it can never go stale or be edited:
 * whoever scans it lands on a page that recomputes everything from the chain.
 */
export function PassportQr({ url, label }: { url: string; label: string }) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    QRCode.toDataURL(url, { margin: 2, width: 320, errorCorrectionLevel: "M", color: { dark: "#0f172a", light: "#ffffff" } })
      .then((d) => { if (live) setSrc(d); })
      .catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [url]);

  const copy = () => {
    navigator.clipboard.writeText(url).then(() => toast.success("Passport link copied"), () => toast.error("Could not copy the link"));
  };

  return (
    <div className="flex flex-col items-center gap-2">
      <div className="rounded-xl bg-white p-1" style={{ border: "1px solid rgba(186,230,253,0.8)" }}>
        {src ? (
          <img src={src} alt={`QR code for ${label}`} width={176} height={176} className="block" />
        ) : (
          <div className="flex items-center justify-center text-xs" style={{ width: 176, height: 176, color: "#64748b" }}>
            {failed ? "QR unavailable" : "Making QR…"}
          </div>
        )}
      </div>
      <p className="max-w-[240px] break-all text-center text-[11px]" style={{ color: "#64748b" }}>{url}</p>
      <div className="flex gap-2">
        <button onClick={copy} className="flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium"
          style={{ background: "rgba(2,132,199,0.10)", color: "#0369a1" }}>
          <Copy size={13} /> Copy link
        </button>
        {src && (
          <a href={src} download={`pulserank-passport-${label}.png`} className="flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium"
            style={{ background: "rgba(2,132,199,0.10)", color: "#0369a1" }}>
            <Download size={13} /> Download QR
          </a>
        )}
      </div>
    </div>
  );
}
