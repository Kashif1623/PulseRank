import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { Loader2, Printer, X } from "lucide-react";
import { T } from "./style";
import type { ClassifiedRow } from "./compute";
import type { PassportChain } from "./config";
import { buildReceipt, type ReceiptContext } from "./receipts";
import { useBlockTimes, useRowProof } from "./usePassport";

/**
 * A one-page slip for one settled stream: what the chain recorded, the block and transaction behind each line, and a
 * QR that opens the live passport. "Print or save as PDF" uses the browser's own print dialog; the print styles in
 * index.css hide everything except this slip.
 */
export function ReceiptSlip({ chain, ctx, c, readAtBlock, onClose }: {
  chain: PassportChain; ctx: ReceiptContext; c: ClassifiedRow; readAtBlock: bigint; onClose: () => void;
}) {
  const proof = useRowProof(chain, c.row, true);
  const times = useBlockTimes(chain, [c.row.proposedBlock, c.row.settledBlock], true);
  const [qr, setQr] = useState<string | null>(null);
  // Read once when the slip opens, so rendering stays pure.
  const [printedAt] = useState(() => new Date().toISOString().replace("T", " ").replace(/\.\d{3}Z$/, " UTC"));

  useEffect(() => {
    let live = true;
    QRCode.toDataURL(ctx.passportUrl, { margin: 1, width: 240, errorCorrectionLevel: "M", color: { dark: "#000000", light: "#ffffff" } })
      .then((d) => { if (live) setQr(d); })
      .catch(() => { if (live) setQr(null); });
    return () => { live = false; };
  }, [ctx.passportUrl]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const slip = buildReceipt(c, proof.data, ctx, {
    proposedAt: times.data?.[c.row.proposedBlock.toString()],
    settledAt: times.data?.[c.row.settledBlock.toString()],
  });
  const pending = proof.isLoading || times.isLoading;

  return (
    <div className="receipt-print fixed inset-0 z-[10000] overflow-auto bg-white p-4 sm:p-8" role="dialog" aria-modal="true" aria-label={slip.title}>
      <div className="mx-auto max-w-xl space-y-4 text-black">
        <div className="no-print flex items-center justify-between gap-2">
          <button onClick={() => window.print()} className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold text-white" style={{ background: T.accent }}>
            <Printer size={13} /> Print or save as PDF
          </button>
          <button onClick={onClose} aria-label="Close receipt" className="inline-flex items-center gap-1 rounded-lg px-3 py-2 text-xs font-medium" style={{ border: "1px solid #cbd5e1", color: T.muted }}>
            <X size={13} /> Close
          </button>
        </div>

        <header className="border-b pb-3" style={{ borderColor: "#cbd5e1" }}>
          <p className="text-[11px] font-semibold uppercase tracking-widest" style={{ color: T.accent }}>PulseRank</p>
          <h1 className="text-xl font-bold">{slip.title}</h1>
          <p className="text-sm text-slate-600">{slip.subtitle}</p>
        </header>

        <dl className="grid grid-cols-[9.5rem,1fr] gap-x-3 gap-y-1.5 text-[13px]">
          {slip.lines.map((l) => (
            <div key={l.label} className="contents">
              <dt className="text-slate-500">{l.label}</dt>
              <dd className="break-all font-medium">{l.href ? <a href={l.href} className="underline">{l.value}</a> : l.value}</dd>
            </div>
          ))}
        </dl>

        <section>
          <h2 className="text-sm font-semibold">Transactions</h2>
          {pending && <p className="no-print flex items-center gap-1 text-xs text-slate-500"><Loader2 size={12} className="animate-spin" /> Looking up transactions…</p>}
          {!pending && slip.txs.length === 0 && <p className="text-xs text-slate-500">No transaction was found in the recorded blocks. Nothing is filled in by guesswork.</p>}
          <ul className="mt-1 space-y-2 text-[12px]">
            {slip.txs.map((t) => (
              <li key={t.hash + t.label} className="break-all">
                <span className="font-semibold">{t.label}</span> · block {t.block}{t.at ? ` · ${t.at}` : ""}
                <br /><a href={t.href} className="font-mono underline">{t.hash}</a>
              </li>
            ))}
          </ul>
        </section>

        <section className="flex items-center gap-3 border-t pt-3" style={{ borderColor: "#cbd5e1" }}>
          {qr && <img src={qr} alt="QR code to the live passport" width={112} height={112} />}
          <div className="text-[11px] text-slate-600">
            <p className="font-semibold text-black">Check it live</p>
            <p className="break-all">{slip.passportUrl}</p>
            <p className="mt-1">Read at block {readAtBlock.toString()} · printed {printedAt}</p>
          </div>
        </section>

        <footer className="space-y-1 text-[11px] text-slate-500">{slip.notes.map((n) => <p key={n}>{n}</p>)}</footer>
      </div>
    </div>
  );
}
