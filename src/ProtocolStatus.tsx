import { useEffect, useState } from "react";
import { useReadContracts } from "wagmi";
import { ShieldCheck } from "lucide-react";
import contractsJson from "./contracts.json";
import { compactSecs, formatSecs } from "./core/heartbeat";

const STREAM = contractsJson.contracts.PulseStreamV2.address as `0x${string}`;
const ZERO = "0x0000000000000000000000000000000000000000";

const ABI = [
  { name: "owner", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { name: "treasury", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { name: "pendingTreasury", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { name: "pendingTreasuryEffectiveAt", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { name: "disputeContract", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { name: "getModeConfig", type: "function", stateMutability: "view", inputs: [{ name: "mode", type: "uint8" }], outputs: [{ type: "uint256" }, { type: "uint256" }] },
] as const;

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const MODES = [{ id: 1, name: "Strict" }, { id: 2, name: "Normal" }, { id: 3, name: "Relaxed" }] as const;

function Row({ k, v, nowrap = false }: { k: string; v: string; nowrap?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-3 text-xs py-1" style={{ borderBottom: "1px solid rgba(186,230,253,0.5)" }}>
      <span className={nowrap ? "whitespace-nowrap" : undefined} style={{ color: "#64748b" }}>{k}</span>
      <span className={`font-mono text-right ${nowrap ? "whitespace-nowrap" : ""}`} style={{ color: "#0f172a" }}>{v}</span>
    </div>
  );
}

/** Read-only, live view of who controls the stream contract and the rules that apply right now. */
export function ProtocolStatus() {
  const base = { address: STREAM, abi: ABI, chainId: 5042 } as const;
  const { data, isLoading } = useReadContracts({
    contracts: [
      { ...base, functionName: "owner" },
      { ...base, functionName: "treasury" },
      { ...base, functionName: "pendingTreasury" },
      { ...base, functionName: "pendingTreasuryEffectiveAt" },
      { ...base, functionName: "disputeContract" },
      { ...base, functionName: "getModeConfig", args: [1] },
      { ...base, functionName: "getModeConfig", args: [2] },
      { ...base, functionName: "getModeConfig", args: [3] },
    ],
    query: { refetchInterval: 60_000, staleTime: 30_000 },
  });

  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => { const id = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000); return () => clearInterval(id); }, []);

  const val = <T,>(i: number): T | undefined => (data?.[i]?.status === "success" ? (data[i].result as T) : undefined);
  const owner = val<string>(0), treasury = val<string>(1), pending = val<string>(2);
  const pendingAt = val<bigint>(3), dispute = val<string>(4);

  return (
    <div className="glass rounded-2xl p-5">
      <h3 className="display text-sm font-bold mb-1 flex items-center gap-2" style={{ color: "#0f172a" }}>
        <ShieldCheck size={14} style={{ color: "#0284c7" }} /> Live protocol status
      </h3>
      <p className="text-xs mb-3" style={{ color: "#64748b" }}>Read straight from the stream contract. Nothing here can be edited from the app.</p>
      {isLoading ? <div className="text-xs" style={{ color: "#64748b" }}>Reading the contract…</div> : (
        <div>
          <Row k="Contract owner" v={owner ? `${short(owner)} (${owner.toLowerCase() === ZERO ? "none" : "one wallet"})` : "unavailable"} />
          <Row k="Treasury (receives the 5% timeout penalty)" v={!treasury ? "unavailable" : treasury === ZERO ? "not set: penalty goes back to the funder" : short(treasury)} />
          {pending && pending !== ZERO && pendingAt !== undefined && (
            <Row k="Treasury change pending" v={`${short(pending)} · ${Number(pendingAt) > now ? `active in ${formatSecs(Number(pendingAt) - now)}` : "ready to commit"}`} />
          )}
          <Row k="Dispute contract" v={!dispute ? "unavailable" : dispute === ZERO ? "not enabled" : short(dispute)} />
          {MODES.map((m, i) => {
            const r = data?.[5 + i];
            const cfg = r?.status === "success" ? (r.result as readonly [bigint, bigint]) : undefined;
            return <Row key={m.id} nowrap k={`${m.name} mode`} v={cfg ? `${compactSecs(Number(cfg[0]))} / ${compactSecs(Number(cfg[1]))} grace` : "unavailable"} />;
          })}
        </div>
      )}
    </div>
  );
}
