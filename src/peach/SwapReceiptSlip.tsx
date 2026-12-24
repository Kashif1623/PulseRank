import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { SlipModal } from "../passport/SlipModal";
import { buildSwapReceipt, type SwapReceiptData } from "./swapReceipt";

/**
 * The slip shown after a confirmed swap. It is drawn from the confirmed transaction only; the QR opens that exact
 * transaction on the explorer, so anyone holding the slip can check it. Save PNG, Save PDF and Share come from SlipModal.
 */
export function SwapReceiptSlip({ data, onClose }: { data: SwapReceiptData; onClose: () => void }) {
  const slip = buildSwapReceipt(data);
  const [qr, setQr] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    QRCode.toDataURL(slip.txUrl, { margin: 1, width: 240, errorCorrectionLevel: "M", color: { dark: "#000000", light: "#ffffff" } })
      .then((d) => { if (live) setQr(d); })
      .catch(() => { if (live) setQr(null); });
    return () => { live = false; };
  }, [slip.txUrl]);

  return (
    <SlipModal
      title={slip.title} fileKind="swap" fileId={data.txHash.slice(0, 18)}
      shareText={`${slip.title}: ${slip.subtitle}`} shareUrl={slip.txUrl} onClose={onClose}
    >
      <div className="space-y-4">
        <header className="border-b pb-3" style={{ borderColor: "#cbd5e1" }}>
          <p className="text-[11px] font-semibold uppercase tracking-widest" style={{ color: "#0284c7" }}>PulseRank</p>
          <h1 className="text-xl font-bold">{slip.title}</h1>
          <p className="text-sm text-slate-600">{slip.subtitle}</p>
        </header>

        <dl className="grid grid-cols-[8.5rem,1fr] gap-x-3 gap-y-1.5 text-[13px] sm:grid-cols-[10rem,1fr]">
          {slip.lines.map((l) => (
            <div key={l.label} className="contents">
              <dt className="text-slate-500">{l.label}</dt>
              <dd className="break-words font-medium [overflow-wrap:anywhere]">{l.href ? <a href={l.href} className="underline">{l.value}</a> : l.value}</dd>
            </div>
          ))}
        </dl>

        <section className="flex items-center gap-3 border-t pt-3" style={{ borderColor: "#cbd5e1" }}>
          {qr && <img src={qr} alt="QR code to this transaction on the explorer" width={112} height={112} />}
          <div className="min-w-0 text-[11px] text-slate-600">
            <p className="font-semibold text-black">Check it on the explorer</p>
            <p className="break-all">{slip.txUrl}</p>
          </div>
        </section>

        <footer className="space-y-1 text-[11px] text-slate-500">{slip.notes.map((n) => <p key={n}>{n}</p>)}</footer>
      </div>
    </SlipModal>
  );
}
