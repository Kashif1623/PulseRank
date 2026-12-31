// Create and sign a V3 Agent Card (nine-field EIP-712 message). Signing is free; the card is bound to one test
// network's registry. Anyone can later submit it with registerAgentWithSig, and the agent still belongs to the signer.
import { useState } from "react";
import { Copy, Download, Loader2, QrCode } from "lucide-react";
import QRCode from "qrcode";
import { toast } from "sonner";
import { useAccount, useSignTypedData, useSwitchChain } from "wagmi";
import { randomNonce } from "../agentCard";
import { T } from "../passport/style";
import { CARD3_TYPES, buildCard3, card3Domain, encodeCardLink3, toMessage3 } from "./card3";
import { V3_WRITE_CHAINS } from "./deployments";
import { selectedDeployment, setSelection, useSelection } from "./selection";
import { describeV3Error } from "./write";

const field = "w-full rounded-lg px-3 py-2 text-sm outline-none";
const fieldStyle: React.CSSProperties = { background: "rgba(255,255,255,0.9)", border: `1px solid ${T.border}`, color: T.ink };

export function CreateCardV3() {
  const { address, isConnected, chainId: walletChainId } = useAccount();
  const { signTypedDataAsync } = useSignTypedData();
  const { switchChainAsync } = useSwitchChain();
  const sel = useSelection();
  const chainId = selectedDeployment(sel)?.chainId ?? 0;
  const setChainId = (id: number) => setSelection({ chainId: id });
  const [name, setName] = useState("");
  const [uri, setUri] = useState("");
  const [rate, setRate] = useState("0");
  const [payout, setPayout] = useState("");
  const [operator, setOperator] = useState("");
  const [days, setDays] = useState("7");
  const [busy, setBusy] = useState(false);
  const [out, setOut] = useState<{ link: string; qr: string } | null>(null);
  const d = V3_WRITE_CHAINS.find((c) => c.chainId === chainId);

  async function create() {
    if (!d) return;
    const built = buildCard3({ owner: address, chainId, name, profileURI: uri, minDailyRate: rate, payout, operator, validDays: days, usdcDecimals: d.usdcDecimals, nowSec: Math.floor(Date.now() / 1000), nonce: randomNonce() });
    if (!built.ok) { toast.error(built.error); return; }
    setBusy(true); setOut(null);
    try {
      // Wallets refuse to sign typed data for a network other than the one they are on.
      if (walletChainId !== chainId) await switchChainAsync({ chainId });
      const signature = await signTypedDataAsync({ domain: card3Domain(chainId, d.registry), types: CARD3_TYPES, primaryType: "AgentCard", message: toMessage3(built.value) });
      const link = encodeCardLink3({ card: built.value, signature });
      setOut({ link, qr: await QRCode.toDataURL(link, { margin: 1, width: 300, errorCorrectionLevel: "M" }) });
    } catch (e) {
      const info = describeV3Error(e);
      if (info.kind === "rejected") toast.info(info.message); else toast.error(info.message);
    } finally { setBusy(false); }
  }

  return (
    <div className="rounded-2xl p-5 space-y-3" style={{ background: "rgba(255,255,255,0.70)", border: `1px solid ${T.border}` }}>
      <div className="flex items-center gap-2"><QrCode size={16} style={{ color: T.accent }} /><h3 className="text-sm font-bold" style={{ color: T.ink }}>Create a V3 Agent Card</h3></div>
      <p className="text-xs" style={{ color: T.subtle }}>Your wallet signs the card (free, no gas). Share the QR code or link: anyone can use it to register the agent on the network you pick, and the agent still belongs to your wallet. The card never contains a private key.</p>
      {!isConnected ? <p className="text-xs" style={{ color: T.amber }}>Connect your wallet to create a card. The card is signed by the wallet that will own the agent.</p> : (
        <div className="space-y-2">
          <div role="tablist" aria-label="Card network" className="inline-flex rounded-xl p-1" style={{ background: "rgba(255,255,255,0.60)", border: `1px solid ${T.border}` }}>
            {V3_WRITE_CHAINS.map((c) => (
              <button key={c.chainId} role="tab" type="button" aria-selected={c.chainId === chainId} onClick={() => { setChainId(c.chainId); setOut(null); }} className="min-h-[44px] sm:min-h-0 rounded-lg px-3 py-1.5 text-xs font-semibold"
                style={{ background: c.chainId === chainId ? "rgba(2,132,199,0.14)" : "transparent", color: c.chainId === chainId ? T.accent : T.muted }}>{c.name}</button>
            ))}
          </div>
          <input className={field} style={fieldStyle} placeholder="Agent name (3 to 32: a-z, 0-9, . _ -)" autoCapitalize="none" value={name} onChange={(e) => setName(e.target.value.toLowerCase())} />
          <input className={field} style={fieldStyle} placeholder="Profile link (optional, https:// or ipfs://)" autoCapitalize="none" value={uri} onChange={(e) => setUri(e.target.value)} />
          <div className="grid grid-cols-2 gap-2">
            <input className={field} style={fieldStyle} placeholder="Min daily rate (USDC)" inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} />
            <input className={field} style={fieldStyle} placeholder="Valid for (days)" inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value)} />
          </div>
          <input className={field} style={fieldStyle} placeholder="Payout address (blank = your wallet)" autoCapitalize="none" value={payout} onChange={(e) => setPayout(e.target.value)} />
          <input className={field} style={fieldStyle} placeholder="Operator address (optional)" autoCapitalize="none" value={operator} onChange={(e) => setOperator(e.target.value)} />
          <button type="button" onClick={() => void create()} disabled={busy} className="w-full min-h-[44px] rounded-xl py-2.5 text-sm font-bold text-white flex items-center justify-center gap-2" style={{ background: busy ? "#94a3b8" : "linear-gradient(135deg,#0ea5e9,#2563eb)" }}>
            {busy && <Loader2 size={14} className="animate-spin" />}{busy ? "Waiting for your signature…" : "Sign and create V3 card"}
          </button>
        </div>
      )}
      {out && (
        <div className="space-y-2 text-center">
          <img src={out.qr} alt="V3 Agent Card QR code" className="mx-auto rounded-lg bg-white p-2" width={240} height={240} />
          <div className="flex flex-wrap justify-center gap-2">
            <button type="button" onClick={() => { void navigator.clipboard.writeText(out.link).then(() => toast.success("Link copied.")); }} className="min-h-[44px] sm:min-h-0 flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-semibold" style={{ border: `1px solid ${T.border}`, color: T.accent }}><Copy size={12} /> Copy link</button>
            <a href={out.qr} download={`pulserank-v3-agent-${name.trim() || "card"}.png`} className="min-h-[44px] sm:min-h-0 flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-semibold" style={{ border: `1px solid ${T.border}`, color: T.accent }}><Download size={12} /> Download QR</a>
          </div>
        </div>
      )}
    </div>
  );
}
