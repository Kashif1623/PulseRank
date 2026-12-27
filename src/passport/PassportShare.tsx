import { useState } from "react";
import { Copy, Download, FileText, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { T, box } from "./style";
import type { ClassifiedRow, VerifiedWork } from "./compute";
import { readClient, type PassportChain } from "./config";
import { fetchAgentHeartbeats } from "./heartbeats";
import { fetchRowProof, type RowProof, type RpcLike } from "./proofs";
import { badgeSnippets, heartbeatsCsv, mapLimit, streamsCsv, type ReceiptContext } from "./receipts";
import { passportUrl } from "./proofLinks";
import type { PassportData } from "./read";
import { evidenceView } from "./evidenceDisplay";
import type { ScoreEvidence } from "./scoreEvidence";
import { agentName } from "./PassportSections";

export function receiptContext(chain: PassportChain, data: PassportData, evidence?: ScoreEvidence): ReceiptContext {
  const s = data.snapshot;
  const v = evidence ? evidenceView(evidence) : null;
  return {
    chainId: chain.chainId, chainName: chain.name, isTestnet: chain.isTestnet, agentId: s.agentId, agentName: agentName(s.name),
    owner: s.owner, core: chain.core, passportUrl: passportUrl(chain.chainId, s.agentId),
    evidence: v ? { sample: v.sample, disputes: v.disputes, responseTime: v.responseTime, recency: v.recency } : undefined,
  };
}

/** Saves text as a file. A byte-order mark makes Excel read the UTF-8 correctly. */
function download(filename: string, text: string) {
  const url = URL.createObjectURL(new Blob(["\ufeff", text], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const copy = (text: string, what: string) =>
  navigator.clipboard.writeText(text).then(() => toast.success(`${what} copied`), () => toast.error("Could not copy"));

function Snippet({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="mb-0.5 flex items-center justify-between text-[11px]" style={{ color: T.subtle }}>
        <span>{label}</span>
        <button onClick={() => void copy(value, label)} className="inline-flex items-center gap-1 underline" style={{ color: T.accent }}><Copy size={10} /> Copy</button>
      </div>
      <textarea readOnly value={value} rows={3} onFocus={(e) => e.currentTarget.select()} className="w-full resize-none rounded-lg p-2 font-mono text-[10px]" style={{ background: "rgba(15,23,42,0.04)", border: `1px solid ${T.border}`, color: T.muted }} />
    </div>
  );
}

export function SharePanel({ chain, data, rows }: { chain: PassportChain; data: PassportData; rows: VerifiedWork["rows"] }) {
  const ctx = receiptContext(chain, data);
  const badge = badgeSnippets({ chainId: chain.chainId, agentId: data.snapshot.agentId, agentName: ctx.agentName, chainName: chain.name });
  const [busy, setBusy] = useState<null | "streams" | "heartbeats">(null);
  const [progress, setProgress] = useState("");
  const settled = rows.filter((c: ClassifiedRow) => c.row.status === 3 || c.row.status === 4);
  const file = (kind: string) => `pulserank-${kind}-${chain.chainId}-${data.snapshot.agentId.toString()}.csv`;

  const exportStreams = async () => {
    if (settled.length === 0) { toast.info("This agent has no settled streams yet."); return; }
    setBusy("streams");
    try {
      const client = readClient(chain.chainId);
      const rpc: RpcLike = { request: (a) => client.request(a as never) };
      const proofs = new Map<string, RowProof>();
      let done = 0;
      await mapLimit(settled, 3, async (c) => {
        try {
          proofs.set(c.row.streamId.toString(), await fetchRowProof({
            rpc, core: chain.core, tags: chain.workTags, streamId: c.row.streamId, status: c.row.status,
            proposedBlock: c.row.proposedBlock, settledBlock: c.row.settledBlock, taggedBlock: c.row.taggedBlock,
          }));
        } catch { /* the transaction cells stay empty: nothing is invented */ }
        setProgress(`${++done}/${settled.length}`);
      });
      download(file("streams"), streamsCsv(rows, proofs, ctx));
      const missing = settled.length - proofs.size;
      if (missing > 0) toast.warning(`${missing} transaction lookup(s) failed; those cells are empty.`);
    } catch { toast.error("Could not build the file."); }
    finally { setBusy(null); setProgress(""); }
  };

  const exportHeartbeats = async () => {
    setBusy("heartbeats");
    try {
      const r = await fetchAgentHeartbeats({ chainId: chain.chainId, core: chain.core, streamIds: new Set(rows.map((c) => c.row.streamId)) });
      if (r.rows.length === 0 && r.unavailable) { toast.error(`The explorer could not answer: ${r.unavailable}`); return; }
      if (r.rows.length === 0) { toast.info("No heartbeats were found for this agent."); return; }
      download(file("heartbeats"), heartbeatsCsv(r.rows, ctx));
      if (!r.complete) toast.warning("The explorer did not return every page, so older heartbeats may be missing from the file.");
    } catch { toast.error("Could not build the file."); }
    finally { setBusy(null); }
  };

  return (
    <section className="rounded-2xl p-4 space-y-3" style={box}>
      <div>
        <h2 className="text-sm font-semibold" style={{ color: T.ink }}>Share and export</h2>
        <p className="mt-0.5 text-[11px]" style={{ color: T.subtle }}>Files restate what the chain recorded, with block numbers and transaction links. Open a stream below for its printable receipt.</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <button onClick={() => void exportStreams()} disabled={busy !== null} className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold text-white disabled:opacity-60" style={{ background: T.accent }}>
          {busy === "streams" ? <Loader2 size={12} className="animate-spin" /> : <Download size={12} />} Settled streams CSV{busy === "streams" && progress ? ` (${progress})` : ""}
        </button>
        <button onClick={() => void exportHeartbeats()} disabled={busy !== null} className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold disabled:opacity-60" style={{ border: `1px solid ${T.accent}`, color: T.accent }}>
          {busy === "heartbeats" ? <Loader2 size={12} className="animate-spin" /> : <FileText size={12} />} Heartbeats CSV
        </button>
        <button onClick={() => void copy(badge.url, "Passport link")} className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium" style={{ border: "1px solid #cbd5e1", color: T.muted }}>
          <Copy size={12} /> Copy passport link
        </button>
      </div>
      <details>
        <summary className="cursor-pointer text-xs font-medium" style={{ color: T.accent }}>Embeddable passport badge</summary>
        <div className="mt-2 space-y-2">
          <p className="text-[11px]" style={{ color: T.subtle }}>A link to the live passport. It holds no numbers, so a visitor always sees the current ones.</p>
          <Snippet label="HTML" value={badge.html} />
          <Snippet label="Markdown" value={badge.markdown} />
        </div>
      </details>
    </section>
  );
}
