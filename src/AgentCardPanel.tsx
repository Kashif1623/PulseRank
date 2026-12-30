import { parseOpenInput } from "./agentLink";
import { passportChain } from "./passport/config";
import { useCallback, useEffect, useRef, useState } from "react";
import { useAccount, usePublicClient, useReadContract, useSignTypedData, useWriteContract } from "wagmi";
import { QrCode, ScanLine, ShieldCheck, ShieldAlert, Copy, Download, Camera, Image as ImageIcon, Loader2 } from "lucide-react";
import QRCode from "qrcode";
import { toast } from "sonner";
import { useStreamAgain } from "./StreamAgainContext";
import { AgentStatusV3 } from "./v3/AgentStatusV3";
import { canScanWithCamera, decodeQrFromCanvas, decodeQrFromFile, nativeDetector } from "./qrDecode";
import {
  CARD_CHAIN_ID, CARD_DOMAIN, CARD_TYPES, REGISTRY_ADDRESS, encodeCardLink, nameBytes32, randomNonce,
  toMessage, usdcToBase, validateCardFields, type SignedAgentCard,
} from "./agentCard";
import { decodeAnyCard, type SignedAgentCard3 } from "./v3/card3";
import { ScannedCardV3 } from "./v3/ScannedCardV3";
import { CreateCardV3 } from "./v3/CreateCardV3";
import { VersionSwitch } from "./VersionSwitch";

const REGISTRY_ABI = [
  { name: "nameToAgentId", type: "function", stateMutability: "view", inputs: [{ type: "bytes32" }], outputs: [{ type: "uint256" }] },
  { name: "agents", type: "function", stateMutability: "view", inputs: [{ type: "uint256" }],
    outputs: [{ name: "name", type: "bytes32" }, { name: "profileURI", type: "string" }, { name: "minDailyRate", type: "uint256" },
              { name: "registeredAt", type: "uint256" }, { name: "active", type: "bool" }, { name: "owner", type: "address" }] },
  { name: "registerAgent", type: "function", stateMutability: "nonpayable",
    inputs: [{ name: "name", type: "bytes32" }, { name: "profileURI", type: "string" }, { name: "minDailyRate", type: "uint256" }],
    outputs: [{ name: "agentId", type: "uint256" }] },
] as const;

const T = { ink: "#0f172a", muted: "#334155", subtle: "#64748b", accent: "#0284c7", green: "#16a34a", red: "#dc2626", amber: "#b45309", border: "rgba(186,230,253,0.80)" };
const box: React.CSSProperties = { background: "rgba(255,255,255,0.70)", border: `1px solid ${T.border}`, backdropFilter: "blur(18px)", WebkitBackdropFilter: "blur(18px)" };
const input = "w-full rounded-lg px-3 py-2 text-sm outline-none";
const inputStyle: React.CSSProperties = { background: "rgba(255,255,255,0.9)", border: `1px solid ${T.border}`, color: T.ink };

function short(a: string) { return `${a.slice(0, 6)}…${a.slice(-4)}`; }

// ── Camera scanner ────────────────────────────────────────────────────────────
// Uses the browser's BarcodeDetector where it exists and falls back to jsQR on camera frames (iOS Safari).
function CameraScanner({ onResult, onClose }: { onResult: (text: string) => void; onClose: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let stop = false;
    let stream: MediaStream | undefined;
    void (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
        const v = videoRef.current;
        if (!v) return;
        v.srcObject = stream;
        await v.play();
        const native = nativeDetector();
        const canvas = document.createElement("canvas");
        const loop = async () => {
          if (stop) return;
          try {
            let text: string | null = null;
            if (native) {
              const found = await native.detect(v);
              text = found[0]?.rawValue ?? null;
            } else if (v.videoWidth > 0) {
              canvas.width = v.videoWidth; canvas.height = v.videoHeight;
              canvas.getContext("2d", { willReadFrequently: true })?.drawImage(v, 0, 0);
              text = await decodeQrFromCanvas(canvas);
            }
            if (text) { onResult(text); return; }
          } catch { /* keep trying */ }
          setTimeout(() => { void loop(); }, 250);
        };
        void loop();
      } catch { setErr("Could not open the camera. Allow camera access, choose a photo from your gallery, or paste the link."); }
    })();
    return () => { stop = true; stream?.getTracks().forEach(t => t.stop()); };
  }, [onResult]);
  return (
    <div className="rounded-xl p-3 space-y-2" style={box}>
      {err ? <p className="text-xs" style={{ color: T.red }}>{err}</p> : <video ref={videoRef} playsInline muted className="w-full rounded-lg" style={{ maxHeight: 280 }} />}
      <button onClick={onClose} className="text-xs underline" style={{ color: T.accent }}>Close camera</button>
    </div>
  );
}

// ── Scanned card ──────────────────────────────────────────────────────────────
function ScannedCard({ signed }: { signed: SignedAgentCard }) {
  const { address } = useAccount();
  const publicClient = usePublicClient({ chainId: CARD_CHAIN_ID });
  const { writeContractAsync } = useWriteContract();
  const streamAgain = useStreamAgain();
  const c = signed.card;
  const [verified, setVerified] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [openedAt] = useState(() => Date.now());

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const ok = await publicClient?.verifyTypedData({
          address: c.owner, domain: CARD_DOMAIN, types: CARD_TYPES, primaryType: "AgentCard",
          message: toMessage(c), signature: signed.signature,
        });
        if (!cancelled) setVerified(!!ok);
      } catch { if (!cancelled) setVerified(false); }
    })();
    return () => { cancelled = true; };
  }, [publicClient, c, signed.signature]);

  const expired = Number(c.expiry) * 1000 < openedAt;
  const { data: agentId, refetch } = useReadContract({
    address: REGISTRY_ADDRESS, abi: REGISTRY_ABI, functionName: "nameToAgentId", args: [nameBytes32(c.name)], chainId: CARD_CHAIN_ID,
  });
  const { data: profile } = useReadContract({
    address: REGISTRY_ADDRESS, abi: REGISTRY_ABI, functionName: "agents", args: [agentId ?? 0n], chainId: CARD_CHAIN_ID,
    query: { enabled: !!agentId && agentId > 0n },
  });
  const registered = !!agentId && agentId > 0n;
  const registeredOwner = profile?.[5];
  const ownedByCardOwner = registered && registeredOwner?.toLowerCase() === c.owner.toLowerCase();
  const takenByOther = registered && !ownedByCardOwner;
  const isOwnerConnected = address?.toLowerCase() === c.owner.toLowerCase();
  const valid = verified === true && !expired;

  async function register() {
    if (!publicClient) return;
    setBusy(true);
    try {
      const hash = await writeContractAsync({
        address: REGISTRY_ADDRESS, abi: REGISTRY_ABI, functionName: "registerAgent",
        args: [nameBytes32(c.name), c.profileURI, BigInt(c.minDailyRate)], chainId: CARD_CHAIN_ID,
      });
      const rcpt = await publicClient.waitForTransactionReceipt({ hash, timeout: 90_000 });
      if (rcpt.status !== "success") throw new Error("The registration was reverted on-chain.");
      toast.success("Agent registered.");
      await refetch();
    } catch (e) {
      const m = ((e as { shortMessage?: string }).shortMessage ?? (e as Error).message ?? "Registration failed.").split("\n")[0];
      toast.error(/reject|denied/i.test(m) ? "Cancelled in your wallet." : m.slice(0, 140));
    } finally { setBusy(false); }
  }

  return (
    <div className="rounded-2xl p-5 space-y-3" style={box}>
      <div className="flex items-center gap-2">
        {valid ? <ShieldCheck size={16} style={{ color: T.green }} /> : <ShieldAlert size={16} style={{ color: T.red }} />}
        <h3 className="text-sm font-bold" style={{ color: T.ink }}>Scanned Agent Card</h3>
        <span className="ml-auto text-xs font-semibold" style={{ color: valid ? T.green : T.red }}>
          {verified === null ? "Checking signature…" : expired ? "Expired" : verified ? "Signature valid" : "Signature does NOT match"}
        </span>
      </div>
      <dl className="text-xs grid grid-cols-[110px_1fr] gap-y-1.5" style={{ color: T.muted }}>
        <dt style={{ color: T.subtle }}>Name</dt><dd className="font-semibold" style={{ color: T.ink }}>{c.name}</dd>
        <dt style={{ color: T.subtle }}>Owner wallet</dt><dd className="font-mono break-all">{c.owner}</dd>
        <dt style={{ color: T.subtle }}>Profile</dt><dd className="break-all">{c.profileURI}</dd>
        <dt style={{ color: T.subtle }}>Min daily rate</dt><dd>{(Number(c.minDailyRate) / 1e6).toFixed(2)} USDC</dd>
        <dt style={{ color: T.subtle }}>Valid until</dt><dd>{new Date(Number(c.expiry) * 1000).toLocaleString()}</dd>
      </dl>
      <p className="text-xs" style={{ color: T.subtle }}>
        Check these details before you act. A QR code can be copied by anyone; only the signature proves the owner approved this exact card.
      </p>

      {!valid && <p className="text-xs font-semibold" style={{ color: T.red }}>This card cannot be used: {expired ? "it has expired." : "the signature does not match the owner."}</p>}
      {valid && takenByOther && <p className="text-xs font-semibold" style={{ color: T.red }}>This name is already registered by a different wallet, so this card is not trustworthy.</p>}

      {valid && !takenByOther && !registered && (
        isOwnerConnected ? (
          <button onClick={() => { void register(); }} disabled={busy}
            className="w-full rounded-xl py-2.5 text-sm font-bold text-white" style={{ background: busy ? "#94a3b8" : "linear-gradient(135deg,#0ea5e9,#2563eb)" }}>
            {busy ? "Registering…" : "Register this agent"}
          </button>
        ) : (
          <p className="text-xs" style={{ color: T.amber }}>
            This agent is not registered yet. Only its owner ({short(c.owner)}) can register it, from that wallet. Ask the owner to open this card.
          </p>
        )
      )}

      {valid && ownedByCardOwner && (
        <div className="space-y-2">
          <p className="text-xs font-semibold" style={{ color: T.green }}>Registered on PulseRank as agent #{String(agentId)}.</p>
          <div className="flex flex-wrap gap-2">
            {streamAgain && (
              <button onClick={() => streamAgain({ agent: c.owner, amount: "", durationSecs: 600, mode: 2 })}
                className="rounded-xl px-4 py-2 text-xs font-bold text-white" style={{ background: "linear-gradient(135deg,#0ea5e9,#2563eb)" }}>
                Stream to this agent
              </button>
            )}
            <button onClick={() => { void navigator.clipboard.writeText(`bun run runner --agent ${c.owner}`).then(() => toast.success("Command copied.")); }}
              className="rounded-xl px-4 py-2 text-xs font-bold" style={{ border: `1px solid ${T.border}`, color: T.accent }}>
              Copy heartbeat check command
            </button>
          </div>
          <p className="text-xs" style={{ color: T.subtle }}>
            To keep the agent alive, run the heartbeat runner with that agent's wallet (see Docs, section 6).
          </p>
        </div>
      )}
    </div>
  );
}

// ── Create a card ─────────────────────────────────────────────────────────────
function CreateCard() {
  const { address, isConnected } = useAccount();
  const { signTypedDataAsync } = useSignTypedData();
  const [name, setName] = useState("");
  const [profileURI, setProfileURI] = useState("");
  const [rate, setRate] = useState("1");
  const [days, setDays] = useState("30");
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState<string | null>(null);
  const [qr, setQr] = useState<string | null>(null);

  async function create() {
    const err = validateCardFields({ name, profileURI, minDailyRate: rate });
    if (err) { toast.error(err); return; }
    if (!address) { toast.error("Connect your wallet first."); return; }
    setBusy(true);
    try {
      const card = {
        owner: address, name: name.trim(), profileURI: profileURI.trim(), minDailyRate: usdcToBase(rate),
        expiry: String(Math.floor(Date.now() / 1000) + Math.max(1, Number(days) || 30) * 86400), nonce: randomNonce(),
      };
      const signature = await signTypedDataAsync({ domain: CARD_DOMAIN, types: CARD_TYPES, primaryType: "AgentCard", message: toMessage(card) });
      const url = encodeCardLink({ card, signature });
      setLink(url);
      setQr(await QRCode.toDataURL(url, { margin: 1, width: 300, errorCorrectionLevel: "M" }));
    } catch (e) {
      const m = ((e as { shortMessage?: string }).shortMessage ?? (e as Error).message ?? "Could not sign.").split("\n")[0];
      toast.error(/reject|denied/i.test(m) ? "Cancelled in your wallet." : m.slice(0, 140));
    } finally { setBusy(false); }
  }

  return (
    <div className="rounded-2xl p-5 space-y-3" style={box}>
      <div className="flex items-center gap-2"><QrCode size={16} style={{ color: T.accent }} /><h3 className="text-sm font-bold" style={{ color: T.ink }}>Create an Agent Card</h3></div>
      <p className="text-xs" style={{ color: T.subtle }}>
        Your wallet signs a card (free, no gas). Share the QR code or link so people can find, verify and stream to your agent. The card never contains a private key.
      </p>
      {!isConnected ? (
        <p className="text-xs" style={{ color: T.amber }}>Connect your wallet to create a card. The card is signed by the wallet that owns the agent.</p>
      ) : (
        <div className="space-y-2">
          <input className={input} style={inputStyle} placeholder="Agent name (max 32 bytes)" value={name} onChange={e => setName(e.target.value)} />
          <input className={input} style={inputStyle} placeholder="Profile link (https://… or ipfs://…)" value={profileURI} onChange={e => setProfileURI(e.target.value)} />
          <div className="grid grid-cols-2 gap-2">
            <input className={input} style={inputStyle} placeholder="Min daily rate (USDC)" value={rate} onChange={e => setRate(e.target.value)} inputMode="decimal" />
            <input className={input} style={inputStyle} placeholder="Valid for (days)" value={days} onChange={e => setDays(e.target.value)} inputMode="numeric" />
          </div>
          <button onClick={() => { void create(); }} disabled={busy}
            className="w-full rounded-xl py-2.5 text-sm font-bold text-white" style={{ background: busy ? "#94a3b8" : "linear-gradient(135deg,#0ea5e9,#2563eb)" }}>
            {busy ? "Waiting for your signature…" : "Sign and create card"}
          </button>
        </div>
      )}
      {link && qr && (
        <div className="space-y-2 text-center">
          <img src={qr} alt="Agent Card QR code" className="mx-auto rounded-lg bg-white p-2" width={240} height={240} />
          <div className="flex flex-wrap justify-center gap-2">
            <button onClick={() => { void navigator.clipboard.writeText(link).then(() => toast.success("Link copied.")); }}
              className="flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-semibold" style={{ border: `1px solid ${T.border}`, color: T.accent }}><Copy size={12} /> Copy link</button>
            <a href={qr} download={`pulserank-agent-${name.trim() || "card"}.png`}
              className="flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-semibold" style={{ border: `1px solid ${T.border}`, color: T.accent }}><Download size={12} /> Download QR</a>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Panel ─────────────────────────────────────────────────────────────────────
export function AgentCardPanel() {
  // One scanner for both card versions: a V2.3 card (chain 5042) or a V3 card (test networks). Only one is shown at a time.
  const [signed, setSigned] = useState<SignedAgentCard | null>(() => { const a = decodeAnyCard(window.location.hash); return a?.version === "v2" ? a.signed : null; });
  const [signed3, setSigned3] = useState<SignedAgentCard3 | null>(() => { const a = decodeAnyCard(window.location.hash); return a?.version === "v3" ? a.signed : null; });
  const [pasted, setPasted] = useState("");
  const [openError, setOpenError] = useState<string | null>(null);
  const [camera, setCamera] = useState(false);
  const [reading, setReading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onHash = () => {
      const a = decodeAnyCard(window.location.hash);
      if (a?.version === "v2") { setSigned(a.signed); setSigned3(null); }
      if (a?.version === "v3") { setSigned3(a.signed); setSigned(null); }
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  // Opens a card (shown below) or a live passport (its own page). Anything else is an inline error.
  const open = useCallback((text: string) => {
    const r = parseOpenInput(text, { knownChain: id => !!passportChain(id), currentHost: window.location.hostname });
    if (r.kind === "passport") { setOpenError(null); window.location.assign(r.path); return; }
    if (r.kind === "card") { setSigned(r.signed); setSigned3(null); setCamera(false); setOpenError(null); return; }
    if (r.kind === "card3") { setSigned3(r.signed); setSigned(null); setCamera(false); setOpenError(null); return; }
    setOpenError(r.message);
  }, []);

  // A QR picked from the gallery or dropped on the box. The text is only a link: the card signature is
  // checked on the card screen before anything can be registered or streamed.
  const readFile = useCallback(async (file: File | undefined) => {
    if (!file) return;
    setReading(true);
    try {
      const text = await decodeQrFromFile(file);
      if (!text) toast.error("No QR code found in that image. Try a sharper picture with the whole code in view.");
      else open(text);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not read that image.");
    } finally {
      setReading(false);
      if (fileRef.current) fileRef.current.value = ""; // allow choosing the same file again
    }
  }, [open]);

  const btn = "flex items-center justify-center gap-2 rounded-xl px-3 py-3 text-xs font-bold min-h-[48px] transition-colors";
  return (
    <div className="max-w-xl mx-auto space-y-4 px-2 py-4">
      {signed && <ScannedCard signed={signed} />}
      {signed3 && <ScannedCardV3 signed={signed3} />}
      <div className="rounded-2xl p-5 space-y-3" style={{ ...box, ...(dragging ? { borderColor: T.accent, borderStyle: "dashed" } : null) }}
           onDragOver={e => { e.preventDefault(); setDragging(true); }}
           onDragLeave={() => setDragging(false)}
           onDrop={e => { e.preventDefault(); setDragging(false); void readFile(e.dataTransfer.files?.[0]); }}>
        <div className="flex items-center gap-2"><ScanLine size={16} style={{ color: T.accent }} /><h3 className="text-sm font-bold" style={{ color: T.ink }}>Open a card</h3></div>
        <p className="text-xs" style={{ color: T.subtle }}>
          Scan the QR with this device, pick a photo or screenshot of it from your gallery, drop an image here, or paste the link.
          Your phone camera app can also open the QR directly.
        </p>
        <div className="grid grid-cols-2 gap-2">
          {canScanWithCamera() && (
            <button onClick={() => setCamera(c => !c)} className={btn} style={{ background: T.accent, color: "#fff" }}>
              <Camera size={15} /> {camera ? "Close camera" : "Scan with camera"}
            </button>
          )}
          <button onClick={() => fileRef.current?.click()} disabled={reading}
                  className={`${btn} ${canScanWithCamera() ? "" : "col-span-2"}`}
                  style={{ background: "rgba(14,165,233,0.12)", color: T.accent, border: `1px solid ${T.border}` }}>
            {reading ? <Loader2 size={15} className="animate-spin" /> : <ImageIcon size={15} />}
            {reading ? "Reading image…" : "Choose from gallery"}
          </button>
        </div>
        <input ref={fileRef} type="file" accept="image/*" className="hidden" aria-label="Choose a QR code image"
               onChange={e => { void readFile(e.target.files?.[0]); }} />
        {camera && <CameraScanner onResult={open} onClose={() => setCamera(false)} />}
        <div className="flex gap-2">
          <input className={input} style={inputStyle} placeholder="Or paste a card or passport link" value={pasted}
                 aria-invalid={openError !== null} aria-describedby={openError ? "open-card-error" : undefined}
                 onChange={e => { setPasted(e.target.value); setOpenError(null); }}
                 onKeyDown={e => { if (e.key === "Enter") open(pasted); }} />
          <button onClick={() => open(pasted)} className="rounded-lg px-3 text-xs font-bold text-white" style={{ background: T.accent }}>Open</button>
        </div>
        {openError && <p id="open-card-error" role="alert" className="text-xs" style={{ color: "#b91c1c" }}>{openError}</p>}
      </div>
      <VersionSwitch v2={<CreateCard />} v3={<CreateCardV3 />} />
      <AgentStatusV3 />
    </div>
  );
}
