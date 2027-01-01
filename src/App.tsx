import { useState, useEffect, useCallback, useRef, lazy, Suspense } from "react";
import {
  useAccount,
  useReadContract,
  useReadContracts,
  useWriteContract,
  useWaitForTransactionReceipt,
} from "wagmi";
import { parseUnits } from "viem";
import { ConnectKitButton } from "connectkit";
import { Toaster, toast } from "sonner";
import {
  Trophy, Zap, User, Globe, ChevronDown,
  ExternalLink, TrendingUp, Clock, Shield, Activity, Wallet, Loader2, BookOpen, QrCode,
} from "lucide-react";
import contractsJson from "./contracts.json";
import { StreamCard, type StreamData } from "./StreamCard";
const AgentCardPanel = lazy(() => import("./AgentCardPanel").then(m => ({ default: m.AgentCardPanel })));
const DocsPanel = lazy(() => import("./Docs").then(m => ({ default: m.DocsPanel })));
import { AiInspector } from "./AiInspector";
import { ActivityFeed, type FeedEvent, type ActivityFeedHandle } from "./ActivityFeed";
const AiWidget = lazy(() => import("./AiWidget").then(m => ({ default: m.AiWidget })));
import { ActivityChart } from "./ActivityChart";
import { OnboardingTour, TourButton } from "./OnboardingTour";
import { StreamAgainContext, durationToForm, type StreamPrefill } from "./StreamAgainContext";
import { customAgentName } from "./agentLabels";
import { useStreamRules, useOwnAgentProfile } from "./singleStream";
import { useFundStream } from "./useFundStream";
import { FunderVersionSwitch } from "./FunderVersionSwitch";
import { AgentVersionSwitch } from "./AgentVersionSwitch";
import { V3TryBanner, V3_ENTRY, V3_ENTRY_EVENT, isV3EntryHash } from "./V3TryBanner";
import { setSelection, useSelection } from "./v3/selection";
import { footerContracts } from "./v3/footer";
import { PeachSwapPanel } from "./peach/PeachSwapPanel";
import { PassportsList } from "./passport/PassportsList";
import { TRANSLATED_UI_LANGUAGES, showLanguageSwitcher } from "./uiLanguages";
import { useAgentLive, type AgentLive } from "./useAgentLive";
import { DEFAULT_MODE_TIMING, formatSecs, modeWindowLabel, scoringHeartbeats } from "./core/heartbeat";
import { TIER_BG, TIER_COLOR, tierLabel } from "./scoreDisplay";
import { ScoreVersionTag, ScoreScaleNote } from "./ScoreVersionTag";
import { sharedWalletNote, walletCounts } from "./sharedWallet";

// ── Chain / contract constants ─────────────────────────────────────────────────

const ARC_MAINNET_ID = 5042;

const CONTRACTS = {
  registry: contractsJson.contracts.PulseRegistryV2.address as `0x${string}`,
  score:    contractsJson.contracts.PulseScoreV2.address    as `0x${string}`,
  task:     contractsJson.contracts.PulseTaskV2.address     as `0x${string}`,
  stream:   contractsJson.contracts.PulseStreamV2.address   as `0x${string}`,
} as const;

// ── ABIs ───────────────────────────────────────────────────────────────────────

const REGISTRY_READ_ABI = [
  { name: "agentCount",  type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  {
    name: "agents",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "agentId", type: "uint256" }],
    outputs: [
      { name: "name",         type: "bytes32" },
      { name: "profileURI",   type: "string"  },
      { name: "minDailyRate", type: "uint256" },
      { name: "registeredAt", type: "uint256" },
      { name: "active",       type: "bool"    },
      { name: "owner",        type: "address" },
    ],
  },
] as const;

const REGISTRY_WRITE_ABI = [
  {
    name: "registerAgent",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "name",         type: "bytes32" },
      { name: "profileURI",   type: "string"  },
      { name: "minDailyRate", type: "uint256" },
    ],
    outputs: [{ name: "agentId", type: "uint256" }],
  },
] as const;

const SCORE_ABI = [
  {
    name: "getStats",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "agent", type: "address" }],
    outputs: [
      { name: "score",                type: "uint256" },
      { name: "tier",                 type: "string"  },
      { name: "successCount",         type: "uint256" },
      { name: "failedCount",          type: "uint256" },
      { name: "disputesAgainstCount", type: "uint256" },
      { name: "disputesWonCount",     type: "uint256" },
    ],
  },
] as const;

const STREAM_READ_ABI = [
  { name: "nextStreamId", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
] as const;

const STREAM_GET_ABI = [
  {
    name: "getStream",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "streamId", type: "uint256" }],
    outputs: [
      {
        type: "tuple",
        components: [
          { name: "funder",             type: "address" },
          { name: "agent",              type: "address" },
          { name: "totalAmount",        type: "uint256" },
          { name: "durationSecs",       type: "uint256" },
          { name: "ratePerSecX18",      type: "uint256" },
          { name: "startTime",          type: "uint256" },
          { name: "lastHeartbeat",      type: "uint256" },
          { name: "earnedAmount",       type: "uint256" },
          { name: "pausedAt",           type: "uint256" },
          { name: "pausedDuration",     type: "uint256" },
          { name: "missedHeartbeats",   type: "uint256" },
          { name: "lastMissCheckpoint", type: "uint256" },
          { name: "taskId",             type: "uint256" },
          { name: "mode",               type: "uint8"   },
          { name: "status",             type: "uint8"   },
        ],
      },
    ],
  },
] as const;

// ── Types ──────────────────────────────────────────────────────────────────────

type Tab  = "leaderboard" | "funder" | "agent" | "card" | "docs";
type Lang = "EN" | "ZH" | "ES";

interface AgentRow {
  agentId: number;
  name:    string;
  owner:   string;
  score:   number;
  tier:    string;
  success: number;
  failed:  number;
}

// ── Theme tokens (light blue) ──────────────────────────────────────────────────

const T = {
  accent:       "#0284c7",
  accentMid:    "#0ea5e9",
  accentLight:  "#06b6d4",
  accentGrad:   "linear-gradient(135deg, #0284c7 0%, #06b6d4 100%)",
  accentGradHov:"linear-gradient(135deg, #0369a1 0%, #0891b2 100%)",
  ink:          "#0f172a",
  ink2:         "#1e293b",
  muted:        "#334155",
  subtle:       "#64748b",
  placeholder:  "#94a3b8",
  border:       "rgba(186,230,253,0.80)",
  borderStrong: "rgba(125,211,252,0.90)",
  surface:      "rgba(255,255,255,0.70)",
  surfaceHover: "rgba(255,255,255,0.85)",
  headerBg:     "rgba(240,249,255,0.88)",
};

const TABS: { id: Tab; label: string; short: string; icon: React.ReactNode }[] = [
  { id: "leaderboard", label: "Leaderboard", short: "Ranks", icon: <Trophy   size={13} /> },
  { id: "funder",      label: "Funder", short: "Funder",      icon: <Zap      size={13} /> },
  { id: "agent",       label: "Agent", short: "Agent",       icon: <User     size={13} /> },
  { id: "card",        label: "Agent Card", short: "Card",  icon: <QrCode   size={13} /> },
  { id: "docs",        label: "Docs", short: "Docs",        icon: <BookOpen size={13} /> },
];

// ── Agent alive/dead status badge ─────────────────────────────────────────────

// Mode heartbeat+grace defaults (seconds) — matches PulseStreamV2 constructor
/** Live state of an agent's running stream, derived from the contract (see useAgentLive). */
const LIVE_STYLE: Record<string, { bg: string; fg: string; dot: string; text: string }> = {
  idle:     { bg: "rgba(100,116,139,0.12)", fg: "#64748b", dot: "#94a3b8", text: "Idle" },
  ok:       { bg: "rgba(34,197,94,0.12)",   fg: "#16a34a", dot: "#22c55e", text: "Live" },
  warn:     { bg: "rgba(245,158,11,0.14)",  fg: "#b45309", dot: "#f59e0b", text: "Due soon" },
  critical: { bg: "rgba(239,68,68,0.12)",   fg: "#ef4444", dot: "#ef4444", text: "At risk" },
  timedout: { bg: "rgba(239,68,68,0.12)",   fg: "#ef4444", dot: "#ef4444", text: "Timed Out" },
};

function AgentStatusBadge({ live }: { live: AgentLive }) {
  const st = LIVE_STYLE[live.state] ?? LIVE_STYLE.idle;
  const pulsing = live.state === "ok" || live.state === "warn";
  return (
    <span className="shrink-0 flex items-center gap-1 text-xs font-semibold px-2 py-0.5 rounded-full"
          style={{ background: st.bg, color: st.fg }}
          title={live.activeStreamId ? `Running stream #${live.activeStreamId}` : "No running stream"}>
      <span style={{
        display: "inline-block", width: 6, height: 6, borderRadius: "50%", background: st.dot,
        boxShadow: live.state === "idle" ? "none" : `0 0 6px 2px ${st.dot}88`,
        animation: pulsing ? "pulse-glow 2s ease-in-out infinite" : "none",
      }} />
      {st.text}
    </span>
  );
}

// ── Helpers ────────────────────────────────────────────────────────────────────

function nameToBytes32(name: string): `0x${string}` {
  return `0x${Buffer.from(name.slice(0, 32)).toString("hex").padEnd(64, "0")}`;
}

function shortAddr(a: string) { return `${a.slice(0,6)}…${a.slice(-4)}`; }

// ── SVG PulseRank logo mark ────────────────────────────────────────────────────

function PulseLogoMark({ size = 32 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg">
      <circle cx="32" cy="32" r="30" stroke="url(#lRingOuter)" strokeWidth="2.5" fill="rgba(224,242,254,0.9)" />
      <circle cx="32" cy="32" r="22" stroke="url(#lRingMid)"   strokeWidth="1.5" fill="transparent" opacity="0.7" />
      <circle cx="32" cy="32" r="14" stroke="url(#lRingInner)" strokeWidth="1"   fill="transparent" opacity="0.5" />
      <path d="M8 32 L18 32 L21 24 L25 40 L29 26 L33 38 L36 29 L40 35 L44 32 L56 32"
            stroke="url(#lWave)" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" fill="none" />
      <circle cx="21" cy="24" r="1.8" fill="#0891b2" opacity="0.9" />
      <circle cx="29" cy="26" r="1.5" fill="#0284c7" opacity="0.9" />
      <circle cx="36" cy="29" r="1.5" fill="#06b6d4" opacity="0.9" />
      <circle cx="44" cy="32" r="1.8" fill="#0891b2" opacity="0.9" />
      <defs>
        <linearGradient id="lRingOuter" x1="0" y1="0" x2="64" y2="64" gradientUnits="userSpaceOnUse">
          <stop offset="0%"   stopColor="#0284c7" /><stop offset="100%" stopColor="#06b6d4" />
        </linearGradient>
        <linearGradient id="lRingMid" x1="0" y1="0" x2="64" y2="64" gradientUnits="userSpaceOnUse">
          <stop offset="0%"   stopColor="#0ea5e9" stopOpacity="0.8" /><stop offset="100%" stopColor="#38bdf8" stopOpacity="0.8" />
        </linearGradient>
        <linearGradient id="lRingInner" x1="0" y1="0" x2="64" y2="64" gradientUnits="userSpaceOnUse">
          <stop offset="0%"   stopColor="#0891b2" stopOpacity="0.6" /><stop offset="100%" stopColor="#0284c7" stopOpacity="0.6" />
        </linearGradient>
        <linearGradient id="lWave" x1="8" y1="32" x2="56" y2="32" gradientUnits="userSpaceOnUse">
          <stop offset="0%"   stopColor="#0284c7" /><stop offset="50%"  stopColor="#06b6d4" /><stop offset="100%" stopColor="#0284c7" />
        </linearGradient>
      </defs>
    </svg>
  );
}

// ── Splash screen ──────────────────────────────────────────────────────────────

function SplashScreen({ visible }: { visible: boolean }) {
  return (
    <div style={{
      position: "fixed", inset: 0, zIndex: 9999,
      background: "linear-gradient(135deg,#e0f2fe 0%,#f0f9ff 50%,#cffafe 100%)",
      display: "flex", flexDirection: "column",
      alignItems: "center", justifyContent: "center", gap: 24,
      transition: "opacity 0.6s ease, visibility 0.6s ease",
      opacity: visible ? 1 : 0, visibility: visible ? "visible" : "hidden",
      pointerEvents: visible ? "auto" : "none",
    }}>
      <div style={{ position: "relative", width: 120, height: 120,
                    display: "flex", alignItems: "center", justifyContent: "center" }}>
        <div style={{
          position: "absolute", inset: -16, borderRadius: "50%",
          background: "radial-gradient(circle, rgba(14,165,233,0.22) 0%, transparent 70%)",
          animation: "pulse-glow 2s ease-in-out infinite",
        }} />
        <PulseLogoMark size={112} />
      </div>
      <div style={{ textAlign: "center" }}>
        <div className="display" style={{
          fontSize: 32, fontWeight: 700, letterSpacing: "-0.03em",
          background: "linear-gradient(135deg,#0284c7 0%,#06b6d4 100%)",
          WebkitBackgroundClip: "text", WebkitTextFillColor: "transparent", backgroundClip: "text",
        }}>PulseRank</div>
        <div style={{ marginTop: 4, fontSize: 11, fontWeight: 600, letterSpacing: "0.18em",
                      color: "#0284c7", textTransform: "uppercase" }}>Agent Protocol</div>
      </div>
      <div style={{ width: 200, height: 3, borderRadius: 4,
                    background: "rgba(14,165,233,0.15)", overflow: "hidden" }}>
        <div style={{
          height: "100%", borderRadius: 4,
          background: "linear-gradient(90deg,#0284c7,#06b6d4,#0284c7)",
          backgroundSize: "200% 100%",
          animation: "progress-sweep 1.6s ease-in-out infinite",
        }} />
      </div>
      <style>{`
        @keyframes pulse-glow { 0%,100%{transform:scale(1);opacity:0.5}50%{transform:scale(1.12);opacity:1} }
        @keyframes progress-sweep { 0%{width:0%;background-position:0% 50%}60%{width:100%}100%{width:100%;background-position:200% 50%} }
      `}</style>
    </div>
  );
}

// ── Small components ───────────────────────────────────────────────────────────

function PulseLogo() {
  return (
    <div className="flex items-center gap-2 shrink-0">
      <PulseLogoMark size={30} />
      <span className="display font-bold text-base tracking-tight hidden sm:block" style={{ color: T.ink }}>
        PulseRank
      </span>
    </div>
  );
}

function LangSelector({ lang, setLang }: { lang: Lang; setLang: (l: Lang) => void }) {
  const [open, setOpen] = useState(false);
  const langs: Lang[] = [...TRANSLATED_UI_LANGUAGES];
  // ZH and ES have no translated text yet: a switcher that changes nothing is hidden until they do.
  if (!showLanguageSwitcher()) return null;
  return (
    <div className="relative">
      <button onClick={() => setOpen(o => !o)}
        className="flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-medium transition-colors"
        style={{ color: T.subtle, border: `1px solid ${T.border}`, background: T.surface }}>
        <Globe size={11} /><span>{lang}</span>
        <ChevronDown size={9} className={`transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div className="absolute right-0 top-full mt-1 z-50 rounded-xl overflow-hidden shadow-lg"
             style={{ background: "rgba(240,249,255,0.97)", border: `1px solid ${T.borderStrong}`, minWidth: 68 }}>
          {langs.map(l => (
            <button key={l} onClick={() => { setLang(l); setOpen(false); }}
              className="w-full px-3 py-2 text-xs font-medium text-left transition-colors"
              style={{ color: l === lang ? T.accent : T.muted,
                       background: l === lang ? "rgba(14,165,233,0.08)" : "transparent" }}>
              {l}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function TabBar({ active, setActive }: { active: Tab; setActive: (t: Tab) => void }) {
  return (
    <div className="flex items-center gap-0.5 p-0.5 rounded-xl"
         style={{ background: "rgba(186,230,253,0.35)", border: `1px solid ${T.border}` }}>
      {TABS.map(t => (
        <button key={t.id} onClick={() => setActive(t.id)}
          className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-all whitespace-nowrap"
          style={active === t.id
            ? { background: T.accentGrad, color: "#fff", boxShadow: "0 2px 8px rgba(2,132,199,0.35)" }
            : { color: T.subtle, border: "1px solid transparent" }}>
          {t.icon}<span>{t.label}</span>
        </button>
      ))}
    </div>
  );
}

// ── Phone bottom navigation ───────────────────────────────────────────────────
// On phones the five tabs do not fit in the header (they overflowed at 360 px), so they live in a fixed
// bottom bar with 56 px touch targets. From the `sm` breakpoint up the header tab bar is used instead.
function BottomNav({ active, setActive }: { active: Tab; setActive: (t: Tab) => void }) {
  return (
    <nav aria-label="Main" className="sm:hidden fixed bottom-0 inset-x-0 z-40 grid grid-cols-5"
         style={{ background: T.headerBg, borderTop: `1px solid ${T.border}`,
                  backdropFilter: "blur(20px)", WebkitBackdropFilter: "blur(20px)",
                  paddingBottom: "env(safe-area-inset-bottom)" }}>
      {TABS.map(t => {
        const on = active === t.id;
        return (
          <button key={t.id} onClick={() => { setActive(t.id); window.scrollTo({ top: 0 }); }}
            aria-current={on ? "page" : undefined}
            className="flex flex-col items-center justify-center gap-0.5 min-h-[56px] text-[10px] font-semibold transition-colors"
            style={{ color: on ? T.accent : T.subtle }}>
            <span className="flex items-center justify-center rounded-full px-3 py-1 transition-colors"
                  style={on ? { background: "rgba(14,165,233,0.14)" } : undefined}>
              {t.icon}
            </span>
            <span>{t.short}</span>
          </button>
        );
      })}
    </nav>
  );
}

// ── Shared input style ─────────────────────────────────────────────────────────

const inputStyle: React.CSSProperties = {
  background: "rgba(255,255,255,0.80)",
  border: `1px solid ${T.border}`,
  color: T.ink,
};
const inputCls = "w-full rounded-xl px-4 py-3 text-sm outline-none transition-all focus:ring-2 focus:ring-sky-300/60 placeholder-slate-400";

// ── Leaderboard panel ──────────────────────────────────────────────────────────

function LeaderboardPanel({ setTab }: { setTab: (t: Tab) => void }) {
  const [feedEvents, setFeedEvents] = useState<FeedEvent[]>([]);
  const live = useAgentLive(feedEvents);
  const feedRef = useRef<ActivityFeedHandle>(null);
  // A link like https://www.pulserank.tech/#/agent/7 opens that agent's row.
  const [expandedRow, setExpandedRow] = useState<number | null>(() => {
    const m = /^#\/agent\/(\d+)/.exec(window.location.hash);
    return m ? Number(m[1]) : null;
  });
  const handleEvent = useCallback((ev: FeedEvent) => {
    setFeedEvents(prev => {
      // Same id, or the same on-chain moment already known from another source (contract state vs log scan).
      if (prev.some(e => e.id === ev.id || (e.label === ev.label && Math.abs(e.ts - ev.ts) < 2_000))) return prev;
      return [ev, ...prev].slice(0, 300);
    });
  }, []);

  // Bridge from StreamCard action type → FeedEvent so stream actions
  // instantly appear in the activity feed and candlestick chart.
  const handleStreamEvent = useCallback((type: "heartbeat" | "accept" | "reclaim" | "settle" | "claim", streamId?: number) => {
    const now = Date.now();
    const sid = streamId ? ` #${streamId}` : "";
    const events: Record<typeof type, FeedEvent> = {
      heartbeat: { id: `hb-${now}`,  kind: "heartbeat",  label: `⚡ Heartbeat sent — Stream${sid}`,    detail: "Manual heartbeat confirmed",     ts: now, positive: true  },
      accept:    { id: `acc-${now}`, kind: "task",       label: `✅ Stream${sid} accepted (Active)`,   detail: "Stream now earning",             ts: now, positive: true  },
      reclaim:   { id: `rcl-${now}`, kind: "reclaimed",  label: `⚠ Stream${sid} reclaimed`,             detail: "Unspent USDC returned",          ts: now, positive: false },
      settle:    { id: `stl-${now}`, kind: "task",       label: `✅ Stream${sid} settled (Completed)`, detail: "Earnings distributed on-chain",  ts: now, positive: true  },
      claim:     { id: `clm-${now}`, kind: "heartbeat",  label: `💸 Payout claimed${sid}`,              detail: "USDC withdrawn to wallet",       ts: now, positive: true  },
    };
    const ev = events[type];
    handleEvent(ev);           // → chart
    feedRef.current?.push(ev); // → feed internal state (instant, no RPC wait)
  }, [handleEvent]);

  const { data: agentCountRaw, isLoading: countLoading } = useReadContract({
    address: CONTRACTS.registry, abi: REGISTRY_READ_ABI,
    functionName: "agentCount", chainId: ARC_MAINNET_ID,
    query: { retry: 5, retryDelay: 1500, staleTime: 15_000 },
  });
  const { data: nextStreamIdRaw } = useReadContract({
    address: CONTRACTS.stream, abi: STREAM_READ_ABI,
    functionName: "nextStreamId", chainId: ARC_MAINNET_ID,
    query: { retry: 5, retryDelay: 1500, staleTime: 15_000 },
  });

  const agentCount  = agentCountRaw  !== undefined ? Number(agentCountRaw)  : 0;
  const streamCount = nextStreamIdRaw !== undefined ? Math.max(0, Number(nextStreamIdRaw) - 1) : 0;

  const MAX_FETCH = Math.min(agentCount, 20);
  const agentCalls = Array.from({ length: MAX_FETCH }, (_, i) => ({
    address: CONTRACTS.registry, abi: REGISTRY_READ_ABI,
    functionName: "agents" as const, args: [BigInt(i + 1)] as [bigint], chainId: ARC_MAINNET_ID,
  }));

  const { data: agentProfiles, isLoading: profilesLoading } = useReadContracts({
    contracts: agentCalls, query: { enabled: MAX_FETCH > 0, retry: 4, retryDelay: 1500, staleTime: 15_000 },
  });

  const ownerAddresses: `0x${string}`[] = (agentProfiles ?? [])
    .map(r => (r.status === "success" && r.result ? (r.result as readonly unknown[])[5] : null))
    .filter((a): a is `0x${string}` => !!a);

  const scoreCalls = ownerAddresses.map(addr => ({
    address: CONTRACTS.score, abi: SCORE_ABI,
    functionName: "getStats" as const, args: [addr] as [`0x${string}`], chainId: ARC_MAINNET_ID,
  }));

  const { data: scoreResults, isLoading: scoresLoading } = useReadContracts({
    contracts: scoreCalls, query: { enabled: ownerAddresses.length > 0 },
  });

  const rows: AgentRow[] = [];
  // Several agents can use one wallet. Nothing is hidden; rows that share one say so.
  const owners = walletCounts(ownerAddresses);
  if (agentProfiles && scoreResults) {
    for (let i = 0; i < agentProfiles.length; i++) {
      const p = agentProfiles[i];
      const s = scoreResults[i];
      if (p?.status !== "success" || !p.result) continue;
      const tuple = p.result as readonly unknown[];
      const [nameBytes, , , , active, owner] = tuple;
      if (!active) continue;
      const nameHex = nameBytes as string;
      const nameStr = nameHex && nameHex !== "0x" + "0".repeat(64)
        ? Buffer.from(nameHex.slice(2).replace(/^(00)*/, ""), "hex")
            .toString("utf8").replace(/\0/g, "").trim() || `Agent #${i + 1}`
        : `Agent #${i + 1}`;
      let score = 0, tier = "Unrated", success = 0, failed = 0;
      if (s?.status === "success" && s.result) {
        const sr = s.result as readonly unknown[];
        score = Number(sr[0]); tier = tierLabel(score, sr[1] as string);
        success = Number(sr[2]); failed = Number(sr[3]);
      }
      rows.push({ agentId: i + 1, name: customAgentName(i + 1, owner as string) ?? nameStr, owner: owner as string, score, tier, success, failed });
    }
    rows.sort((a, b) => b.score - a.score);
  }

  const isLoading = countLoading || profilesLoading || scoresLoading;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1" data-testid="v2-label">
        <span className="rounded-full px-2.5 py-0.5 text-[11px] font-bold" style={{ background: "rgba(22,163,74,0.10)", color: "#15803d", border: "1px solid rgba(22,163,74,0.30)" }}>V2.3 on Arc Mainnet</span>
        <span className="text-[11px]" style={{ color: T.subtle }}>Live protocol, real USDC. These stats and the activity chart are V2.3 only. The event feed has a version filter.</span>
      </div>
      <div className="grid grid-cols-3 gap-2 sm:gap-3">
        {[
          { label: "Agents",   value: agentCountRaw !== undefined ? agentCount.toLocaleString() : "…", icon: <User size={13} style={{ color: T.accent }} /> },
          { label: "Streams",  value: streamCount > 0 ? streamCount.toLocaleString() : "0",            icon: <Zap      size={13} style={{ color: T.accentLight }} /> },
          { label: "Protocol", value: "Arc",                                                            icon: <Activity size={13} style={{ color: T.accentMid  }} /> },
        ].map(s => (
          <div key={s.label} className="glass rounded-2xl p-3 sm:p-4">
            <div className="flex items-center gap-1.5 mb-1.5">
              {s.icon}
              <span className="text-[10px] sm:text-xs uppercase tracking-wide sm:tracking-widest font-medium whitespace-nowrap" style={{ color: T.subtle }}>{s.label}</span>
            </div>
            <div className="display text-base sm:text-2xl font-bold tabular-nums" style={{ color: T.ink }}>{s.value}</div>
          </div>
        ))}
      </div>

      <div className="glass rounded-2xl overflow-hidden">
        <div className="px-4 py-3 border-b" style={{ borderColor: T.border }}>
          <div className="grid items-center gap-2 text-xs font-semibold uppercase tracking-wider"
               style={{ gridTemplateColumns: "1.5rem minmax(0,1fr) 3rem 3rem", color: T.subtle }}>
            <span>#</span><span>Agent</span><span className="text-right">Score</span><span className="text-right">Rate</span>
          </div>
        </div>

        {isLoading && (
          <div className="px-4 py-8 text-center text-sm" style={{ color: T.subtle }}>
            <TrendingUp size={18} className="mx-auto mb-2 animate-pulse" style={{ color: T.accent, opacity: 0.6 }} />
            Loading on-chain data…
          </div>
        )}

        {!isLoading && rows.length === 0 && agentCountRaw !== undefined && (
          <div className="px-4 py-10 flex flex-col items-center text-center">
            <div className="relative mb-4">
              <div style={{ position: "absolute", inset: -10, borderRadius: "50%",
                            background: "radial-gradient(circle, rgba(14,165,233,0.20) 0%, transparent 70%)" }} />
              <Shield size={36} style={{ color: T.accentLight, filter: "drop-shadow(0 0 8px rgba(6,182,212,0.55))" }} />
            </div>
            <p className="text-sm font-semibold mb-1" style={{ color: T.ink }}>No agents registered yet</p>
            <p className="text-xs mb-5" style={{ color: T.subtle }}>Be the first to register and top the leaderboard.</p>
            <button onClick={() => setTab("agent")}
              className="flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-bold transition-all hover:brightness-105 active:scale-[0.97]"
              style={{ background: T.accentGrad, color: "#fff", boxShadow: "0 4px 14px rgba(2,132,199,0.30)" }}>
              <User size={14} /> Register Agent Now
            </button>
          </div>
        )}

        <div className="overflow-x-auto" style={{ minHeight: rows.length === 0 ? 0 : undefined }}>
          {rows.map((a, i) => (
            <div key={a.agentId}>
              <div
                className="grid items-center gap-2 px-3 sm:px-4 py-3 transition-colors cursor-pointer"
                style={{ gridTemplateColumns: "1.5rem minmax(0,1fr) 3rem 3rem",
                         borderBottom: `1px solid ${T.border}` }}
                onClick={() => setExpandedRow(expandedRow === a.agentId ? null : a.agentId)}
                onMouseEnter={ev => (ev.currentTarget.style.background = "rgba(186,230,253,0.25)")}
                onMouseLeave={ev => (ev.currentTarget.style.background = "transparent")}>
                <span className="mono text-xs font-bold tabular-nums"
                      style={{ color: i === 0 ? "#b45309" : i === 1 ? "#64748b" : i === 2 ? "#c2410c" : T.placeholder }}>
                  {i + 1}
                </span>
                {/* Agent cell: avatar + name/addr + tier badge + status — all bounded by min-w-0 */}
                <div className="flex items-center gap-1.5 min-w-0">
                  <div className="w-6 h-6 sm:w-7 sm:h-7 rounded-full flex items-center justify-center text-xs font-bold shrink-0"
                       style={{ background: TIER_BG[a.tier] ?? "rgba(14,165,233,0.12)", color: T.accent }}>
                    {a.name[0]?.toUpperCase() ?? "?"}
                  </div>
                  <div className="min-w-0 flex-1 overflow-hidden">
                    {/* Name: no truncation below sm, truncate only at very narrow widths */}
                    <div className="text-xs sm:text-sm font-semibold leading-tight"
                         style={{ color: T.ink, wordBreak: "break-word", overflowWrap: "anywhere" }}>
                      {a.name}
                    </div>
                    <div className="mono text-[10px] sm:text-xs leading-tight" style={{ color: T.placeholder }}>
                      {shortAddr(a.owner)}
                    </div>
                    {sharedWalletNote(owners, a.owner) && (
                      <span className="inline-block text-[10px] font-medium px-1.5 rounded-full mt-0.5" style={{ background: "rgba(100,116,139,0.12)", color: "#475569" }}
                            title={sharedWalletNote(owners, a.owner) ?? undefined}>Shared wallet</span>
                    )}
                    {live.forOwner(a.owner).activeStreamId !== null && (live.forOwner(a.owner).streak > 0 || live.forOwner(a.owner).automated) && (
                      <div className="flex flex-wrap gap-1 mt-0.5">
                        {live.forOwner(a.owner).streak > 0 && (
                          <span className="text-[10px] font-semibold px-1.5 rounded-full" style={{ background: "rgba(14,165,233,0.12)", color: T.accent }}
                                title="Heartbeats in a row that arrived inside the timeout window">
                            {live.forOwner(a.owner).streak} on-time in a row
                          </span>
                        )}
                        {live.forOwner(a.owner).automated && (
                          <span className="text-[10px] font-semibold px-1.5 rounded-full" style={{ background: "rgba(139,92,246,0.12)", color: "#7c3aed" }}
                                title="Heartbeats arrive almost exactly one interval apart, like a script. A signal, not proof.">
                            Automated cadence
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                  {/* Tier + status — hidden on very small screens to preserve name space */}
                  <span className="text-[10px] sm:text-xs font-bold shrink-0 hidden xs:inline"
                        style={{ color: TIER_COLOR[a.tier] ?? T.subtle }}>
                    {a.tier}
                  </span>
                  <AgentStatusBadge live={live.forOwner(a.owner)} />
                </div>
                <span className="flex flex-col items-end gap-0.5">
                  <span className="mono text-xs sm:text-sm font-bold tabular-nums" style={{ color: T.ink }}>{a.score}</span>
                  <ScoreVersionTag version="V2.3" />
                </span>
                <span className="mono text-[10px] sm:text-xs tabular-nums text-right" style={{ color: T.accentMid }}>
                  {a.success + a.failed > 0 ? `${((a.success / (a.success + a.failed)) * 100).toFixed(0)}%` : "—"}
                </span>
              </div>
              {expandedRow === a.agentId && (
                <div className="px-4 pb-3 pt-1" style={{ borderBottom: `1px solid ${T.border}` }}>
                  <AiInspector agentOwner={a.owner} agentName={a.name} compact />
                  <button type="button"
                    onClick={() => {
                      void navigator.clipboard.writeText(`https://www.pulserank.tech/#/agent/${a.agentId}`)
                        .then(() => toast.success("Agent link copied."), () => toast.error("Could not copy the link."));
                    }}
                    className="mt-2 text-xs underline" style={{ color: T.accent }}>
                    Copy shareable link to this agent
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      </div>

      {/* Activity chart */}
      <div className="grid gap-3 lg:grid-cols-2 lg:items-start">
      <div className="glass rounded-2xl p-4 sm:p-5">
        <div className="flex items-center gap-2 mb-3">
          <TrendingUp size={13} style={{ color: T.accent }} />
          <span className="display text-sm font-bold" style={{ color: T.ink }}>Protocol Activity <span className="text-[11px] font-medium" style={{ color: T.subtle }}>· V2.3 on Arc Mainnet</span></span>
          {/* Next to the title, not at the card's right edge, where the floating AI button sits on phones. */}
          <span className="text-xs mono px-2 py-0.5 rounded-full"
                style={{ background: "rgba(34,197,94,0.12)", color: "#16a34a" }}>
            LIVE
          </span>
        </div>
        <ActivityChart events={feedEvents} streamCount={streamCount} />
      </div>

      {/* Live event feed */}
      <div className="glass rounded-2xl p-4 sm:p-5 min-w-0">
        <div className="flex items-center gap-2 mb-3">
          <Activity size={13} style={{ color: T.accentLight }} />
          <span className="display text-sm font-bold" style={{ color: T.ink }}>Live Event Feed <span className="text-[11px] font-medium" style={{ color: T.subtle }}>· filter by version below</span></span>
          <span className="text-xs mono px-2 py-0.5 rounded-full"
                style={{ background: "rgba(14,165,233,0.12)", color: T.accent }}>
            WATCHING
          </span>
        </div>
        <ActivityFeed ref={feedRef} onEvent={handleEvent} />
      </div>
      </div>

      {/* The connected wallet's own streams */}
      <div className="glass rounded-2xl p-5">
        <h3 className="display text-sm font-bold mb-3 flex items-center gap-2" style={{ color: T.ink }}>
          <Clock size={13} style={{ color: T.accent }} /> Your Streams <span className="text-[11px] font-medium" style={{ color: T.subtle }}>· V2.3 on Arc Mainnet</span>
        </h3>
        <GlobalStreamList onEvent={handleStreamEvent} />
      </div>
    </div>
  );
}

// ── Duration presets ───────────────────────────────────────────────────────────

// Quick-fill shortcuts shown above the custom input
/** The Live Event Feed on the V3 tab: V3 test-network events first (the filter follows the shared version choice). */
function V3FeedCard() {
  return (
    <div className="glass rounded-2xl p-4 sm:p-5 min-w-0" data-v3-feed>
      <div className="flex items-center gap-2 mb-3">
        <Activity size={13} style={{ color: T.accentLight }} />
        <span className="display text-sm font-bold" style={{ color: T.ink }}>Live Event Feed <span className="text-[11px] font-medium" style={{ color: T.subtle }}>· filter by version below</span></span>
      </div>
      <ActivityFeed />
    </div>
  );
}

/** Home: V2 Mainnet leaderboard, or the V3 test-network passports. */
function LeaderboardHome({ setTab }: { setTab: (t: Tab) => void }) {
  // The version is one shared choice (v3/selection): leaving this tab and coming back keeps it.
  const { version: net } = useSelection();
  const setNet = (version: "v2" | "v3") => setSelection({ version });
  const opts: { id: "v2" | "v3"; label: string }[] = [
    { id: "v2", label: "V2.3 · Arc Mainnet" },
    { id: "v3", label: "V3 Passports · Testnet" },
  ];
  return (
    <div className="space-y-3">
      <V3TryBanner />
      <div role="tablist" aria-label="Network" className="grid grid-cols-2 gap-1 rounded-xl p-1" style={{ background: "rgba(186,230,253,0.35)" }}>
        {opts.map(o => (
          <button key={o.id} role="tab" aria-selected={net === o.id} onClick={() => setNet(o.id)}
                  className="rounded-lg px-2 py-2 text-xs sm:text-sm font-semibold"
                  style={net === o.id ? { background: "#fff", color: T.accent, boxShadow: "0 1px 3px rgba(2,132,199,0.15)" } : { color: T.subtle }}>
            {o.label}
          </button>
        ))}
      </div>
      <ScoreScaleNote />
      {net === "v2" ? <LeaderboardPanel setTab={setTab} /> : (
        <>
          <PassportsList />
          <V3FeedCard />
        </>
      )}
    </div>
  );
}

const DURATION_SHORTCUTS = [
  { label: "5 min",   value: "5",   unit: "minutes" as const },
  { label: "30 min",  value: "30",  unit: "minutes" as const },
  { label: "1 day",   value: "1",   unit: "days"    as const },
  { label: "7 days",  value: "7",   unit: "days"    as const },
] as const;

// One-click starting points for the Funder form. They only fill in the existing fields.
const STREAM_PRESETS = [
  { label: "Quick demo",      hint: "0.20 USDC · 10 min · Strict",  amount: "0.20", value: "10", unit: "minutes" as const, mode: 1 as const },
  { label: "Daily monitor",   hint: "5 USDC · 1 day · Normal",      amount: "5",    value: "1",  unit: "days"    as const, mode: 2 as const },
  { label: "Weekend run",     hint: "20 USDC · 3 days · Relaxed",   amount: "20",   value: "3",  unit: "days"    as const, mode: 3 as const },
] as const;

// ── WalletGuard banner ──────────────────────────────────────────────────────────

function WalletGuard({ message, compact = false }: { message: string; compact?: boolean }) {
  return (
    <div
      className={`flex flex-col items-center justify-center gap-3 rounded-2xl text-center ${compact ? "py-5 px-4" : "py-10 px-6"}`}
      style={{
        background: "linear-gradient(135deg,rgba(14,165,233,0.08),rgba(6,182,212,0.06))",
        border: "1.5px dashed rgba(14,165,233,0.35)",
      }}
    >
      <div className="w-10 h-10 rounded-full flex items-center justify-center"
        style={{ background: "rgba(14,165,233,0.12)", boxShadow: "0 0 16px rgba(14,165,233,0.25)" }}>
        <Wallet size={18} style={{ color: "#0284c7" }} />
      </div>
      <div>
        <p className="text-sm font-semibold mb-0.5" style={{ color: "#0f172a" }}>Wallet Not Connected</p>
        <p className="text-xs" style={{ color: "#64748b" }}>{message}</p>
      </div>
      <ConnectKitButton />
    </div>
  );
}

// ── Stream cooldown helper (module-level — outside React, so Date is not "impure render") ──

const STREAM_CD_MS = 30 * 60 * 1000;
function streamCooldownKey(addr: string) { return `pulserank_stream_cd_${addr.toLowerCase()}`; }
function streamCooldownRemaining(addr: string): number {
  const last = parseInt(localStorage.getItem(streamCooldownKey(addr)) ?? "0", 10);
  return Math.max(0, STREAM_CD_MS - (performance.timeOrigin + performance.now() - last));
}
function recordStreamCreated(addr: string) {
  localStorage.setItem(streamCooldownKey(addr), String(Math.round(performance.timeOrigin + performance.now())));
}

// ── Funder panel ───────────────────────────────────────────────────────────────

function FunderPanel({ prefill }: { prefill?: StreamPrefill | null }) {
  const { address, isConnected } = useAccount();
  // "Stream Again" remounts this panel (via key) with the previous stream's parameters.
  const initialDuration = prefill ? durationToForm(prefill.durationSecs) : null;
  const [agentAddr,     setAgentAddr]     = useState(prefill?.agent ?? "");
  const [amount,        setAmount]        = useState(prefill?.amount ?? "");
  const [selectedMode,  setSelectedMode]  = useState<1 | 2 | 3>(prefill?.mode ?? 2);
  const [durationVal,  setDurationVal]  = useState(initialDuration?.value ?? "");
  const [durationUnit, setDurationUnit] = useState<"minutes" | "days">(initialDuration?.unit ?? "minutes");

  const durationNum  = parseFloat(durationVal) || 0;
  const durationSecs = Math.round(durationNum * (durationUnit === "minutes" ? 60 : 86400));

  // 1 funder -> 1 dedicated agent -> 1 open stream (live contract state)
  const agentIsValid = /^0x[0-9a-fA-F]{40}$/.test(agentAddr);
  const rules = useStreamRules(address, agentIsValid ? agentAddr : undefined);

  // Funding flow: allowance check -> approve -> proposeStream,
  // each step gated on its on-chain receipt (see useFundStream).
  const fundFlow = useFundStream(
    { agent: agentAddr, amount, durationSecs, mode: selectedMode },
    () => {
      setAgentAddr(""); setAmount(""); setDurationVal(""); setDurationUnit("minutes");
      // Record timestamp for the 30-min cooldown
      if (address) recordStreamCreated(address);
    },
  );

  const busy = fundFlow.busy;

  function handlePropose() {
    if (!isConnected || !address) { toast.error("Connect your wallet first."); return; }
    if (!agentAddr || !/^0x[0-9a-fA-F]{40}$/.test(agentAddr)) { toast.error("Enter a valid agent address."); return; }
    if (!amount || parseFloat(amount) < 0.20) { toast.error("Minimum stream amount is 0.20 USDC."); return; }
    if (durationSecs <= 0) { toast.error("Select a valid stream duration."); return; }

    // 30-minute cooldown between stream creations
    // The cooldown only applies while an earlier stream of yours is still open; once it is
    // settled, reclaimed or cancelled you can propose again right away.
    const earlierStreamEnded = !rules.checking && !rules.funderOpen;
    const remaining = earlierStreamEnded ? 0 : streamCooldownRemaining(address);
    if (remaining > 0) {
      const remMins = Math.ceil(remaining / 60_000);
      toast.error(`Cooldown active — wait ${remMins} more minute${remMins === 1 ? "" : "s"} before creating another stream.`);
      return;
    }

    void fundFlow.fund();
  }

  const btnLabel = fundFlow.label;

  return (
    <div className="space-y-4">
      <div className="glass rounded-2xl p-5 sm:p-6">
        <h2 className="display text-lg font-bold mb-1" style={{ color: T.ink }}>Create a Stream</h2>
        <p className="text-sm mb-5" style={{ color: T.subtle }}>Escrow USDC and stream it to an agent over time.</p>

        {!isConnected ? (
          <WalletGuard message="Connect your wallet to propose a stream and manage escrow." />
        ) : (
          <div className="space-y-3">
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider mb-1.5" style={{ color: T.subtle }}>
                Agent Address
              </label>
              <input className={inputCls} style={inputStyle} placeholder="0x…"
                     value={agentAddr} onChange={e => setAgentAddr(e.target.value)} />
              {!agentAddr && rules.dedicatedAgent && (
                <button type="button" onClick={() => setAgentAddr(rules.dedicatedAgent ?? "")}
                  className="text-xs mt-1.5 underline" style={{ color: T.accent }}>
                  Use your dedicated agent {rules.dedicatedAgent.slice(0, 6)}…{rules.dedicatedAgent.slice(-4)}
                </button>
              )}
            </div>

            {/* AI Inspector preview for the target agent */}
            {/^0x[0-9a-fA-F]{40}$/.test(agentAddr) && (
              <AiInspector agentOwner={agentAddr} agentName="Target Agent" compact />
            )}

            {/* Presets */}
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider mb-1.5" style={{ color: T.subtle }}>
                Quick start
              </label>
              <div className="flex flex-wrap gap-1.5">
                {STREAM_PRESETS.map(p => (
                  <button key={p.label} type="button" title={p.hint}
                    onClick={() => { setAmount(p.amount); setDurationVal(p.value); setDurationUnit(p.unit); setSelectedMode(p.mode); }}
                    className="px-3 py-1.5 rounded-lg text-xs font-semibold transition-all hover:brightness-105"
                    style={{ background: "rgba(255,255,255,0.60)", border: `1px solid ${T.border}`, color: T.muted }}>
                    {p.label} <span style={{ color: T.placeholder, fontWeight: 400 }}>· {p.hint}</span>
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider mb-1.5" style={{ color: T.subtle }}>
                Total Amount (USDC) <span style={{ color: T.accent, fontWeight: 400 }}>— min 0.20 USDC</span>
              </label>
              <input className={inputCls} style={inputStyle} type="number" min="0.20" step="0.01" placeholder="e.g. 100.00"
                     value={amount} onChange={e => setAmount(e.target.value)} />
              {amount && parseFloat(amount) > 0 && parseFloat(amount) < 0.20 && (
                <p className="text-xs mt-1" style={{ color: "#ef4444" }}>
                  Amount too low — minimum is 0.20 USDC on-chain.
                </p>
              )}
            </div>

            {/* Duration picker */}
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider mb-1.5" style={{ color: T.subtle }}>
                Stream Duration
              </label>

              {/* Quick-fill shortcuts */}
              <div className="flex flex-wrap gap-1.5 mb-2">
                {DURATION_SHORTCUTS.map(s => {
                  const active = durationVal === s.value && durationUnit === s.unit;
                  return (
                    <button key={s.label} type="button"
                      onClick={() => { setDurationVal(s.value); setDurationUnit(s.unit); }}
                      className="px-3 py-1.5 rounded-lg text-xs font-semibold transition-all"
                      style={{
                        background: active ? "rgba(2,132,199,0.12)" : "rgba(255,255,255,0.60)",
                        border: active ? `1px solid ${T.accent}` : `1px solid ${T.border}`,
                        color:  active ? T.accent : T.muted,
                      }}>
                      {s.label}
                    </button>
                  );
                })}
              </div>

              {/* Numeric input + unit toggle */}
              <div className="flex gap-2">
                <input
                  type="number" min="1" step="1"
                  value={durationVal}
                  onChange={e => setDurationVal(e.target.value)}
                  className={inputCls + " flex-1"}
                  style={inputStyle}
                  placeholder="Enter duration (e.g. 5)"
                />
                {/* Unit toggle: Minutes / Days */}
                <div className="flex rounded-xl overflow-hidden shrink-0"
                  style={{ border: `1px solid ${T.border}` }}>
                  {(["minutes", "days"] as const).map(u => (
                    <button key={u} type="button"
                      onClick={() => setDurationUnit(u)}
                      className="px-3 py-2 text-xs font-semibold transition-all capitalize"
                      style={{
                        background: durationUnit === u
                          ? "rgba(2,132,199,0.14)"
                          : "rgba(255,255,255,0.70)",
                        color: durationUnit === u ? T.accent : T.muted,
                        borderRight: u === "minutes" ? `1px solid ${T.border}` : "none",
                      }}>
                      {u === "minutes" ? "Min" : "Days"}
                    </button>
                  ))}
                </div>
              </div>

              {/* Live conversion helper */}
              {durationNum > 0 && (
                <p className="text-xs mono mt-1.5" style={{ color: T.accentLight }}>
                  <span style={{ color: T.muted }}>
                    {durationNum} {durationUnit === "minutes"
                      ? (durationNum === 1 ? "Minute" : "Minutes")
                      : (durationNum === 1 ? "Day"    : "Days")}
                  </span>
                  {" = "}
                  <span className="font-semibold" style={{ color: T.ink }}>
                    {durationSecs.toLocaleString()} seconds
                  </span>
                  {" on-chain"}
                </p>
              )}
            </div>

            {/* Heartbeat mode */}
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider mb-1.5" style={{ color: T.subtle }}>
                Heartbeat Mode
              </label>
              <div className="grid grid-cols-3 gap-2">
                {([
                  { id: 1 as const, label: "Strict",  sub: modeWindowLabel(DEFAULT_MODE_TIMING[1].interval, DEFAULT_MODE_TIMING[1].grace) },
                  { id: 2 as const, label: "Normal",  sub: modeWindowLabel(DEFAULT_MODE_TIMING[2].interval, DEFAULT_MODE_TIMING[2].grace) },
                  { id: 3 as const, label: "Relaxed", sub: modeWindowLabel(DEFAULT_MODE_TIMING[3].interval, DEFAULT_MODE_TIMING[3].grace) },
                ] as const).map(m => (
                  <button key={m.id} onClick={() => setSelectedMode(m.id)}
                    className="rounded-xl px-3 py-2.5 text-left transition-all"
                    style={{
                      background: selectedMode === m.id ? "rgba(2,132,199,0.10)" : "rgba(255,255,255,0.60)",
                      border: selectedMode === m.id ? `1px solid ${T.accent}` : `1px solid ${T.border}`,
                    }}>
                    <div className="text-sm font-semibold" style={{ color: selectedMode === m.id ? T.accent : T.ink }}>{m.label}</div>
                    <div className="text-xs mt-0.5 whitespace-nowrap" style={{ color: T.placeholder }} title="Heartbeat every / grace period after it">{m.sub}</div>
                  </button>
                ))}
              </div>
            </div>

            {/* Score preview: what the agent can earn from heartbeats on this stream */}
            {fundFlow.totalAmount !== null && durationSecs > 0 && (() => {
              const interval = DEFAULT_MODE_TIMING[selectedMode].interval;
              const pts = scoringHeartbeats(fundFlow.totalAmount, durationSecs, interval);
              return (
                <p className="text-xs rounded-lg px-3 py-2" style={{ background: "rgba(14,165,233,0.06)", border: `1px solid ${T.border}`, color: T.subtle }}>
                  <span className="font-semibold" style={{ color: T.muted }}>Score preview: </span>
                  {pts > 0
                    ? `up to +${pts} reputation points if the agent sends a heartbeat every ${formatSecs(interval)} (a little less in practice).`
                    : "this stream adds no reputation points. Heartbeats only score while at least 1 USDC of the stream is still unearned."}
                </p>
              );
            })()}

            {/* Heads-up about the agent and your other streams. Informational only: it never blocks Propose Stream. */}
            {rules.checks.some(c => !c.ok) && (
              <div className="rounded-xl px-3 py-2.5 space-y-1"
                   style={{ background: "rgba(245,158,11,0.08)", border: "1px solid rgba(245,158,11,0.28)" }}>
                <div className="text-xs font-semibold uppercase tracking-wider" style={{ color: "#b45309" }}>
                  Heads-up <span className="normal-case font-normal">· you can still propose</span>
                </div>
                {rules.checks.filter(c => !c.ok).map(c => (
                  <div key={c.id} className="text-xs" style={{ color: "#b45309" }}>
                    <span className="font-bold">!</span> {c.label}{c.detail && <span> — {c.detail}</span>}
                  </div>
                ))}
              </div>
            )}

            <button onClick={handlePropose} disabled={busy || fundFlow.insufficient}
              className="w-full rounded-xl py-3.5 text-sm font-bold transition-all hover:brightness-105 active:scale-[0.98] mt-1 flex items-center justify-center gap-2 disabled:opacity-60 disabled:cursor-not-allowed"
              style={{ background: T.accentGrad, color: "#fff", boxShadow: "0 4px 14px rgba(2,132,199,0.28)" }}>
              {busy && <Loader2 size={15} className="animate-spin" />}
              {btnLabel}
            </button>
            {fundFlow.insufficient && (
              <p className="text-xs text-center" style={{ color: "#b45309" }}>
                Your USDC balance ({fundFlow.usdcDisplay}) is below this budget. Add USDC to your wallet to continue.
              </p>
            )}
            {fundFlow.error && (
              <p className="text-xs text-center" style={{ color: "#dc2626" }}>{fundFlow.error}</p>
            )}
          </div>
        )}
      </div>

      <PeachSwapPanel />

      <div className="glass rounded-2xl p-5">
        <h3 className="display text-sm font-bold mb-3 flex items-center gap-2" style={{ color: T.ink }}>
          <Clock size={13} style={{ color: T.accent }} /> Your Streams
        </h3>
        <GlobalStreamList />
      </div>
    </div>
  );
}

// ── GlobalStreamList ────────────────────────────────────────────────────────
// Lists ONLY the streams where the connected wallet is the funder or the agent.
// Without a connected wallet it shows a connect prompt and reads nothing from the chain.
// It scans the latest MAX_GLOBAL stream IDs and filters them by the connected address.
// The StreamCard shows Accept / Heartbeat / Settle / Reclaim only to the matching party.

const MAX_GLOBAL = 50;

function GlobalStreamList({ onEvent }: {
  onEvent?: (type: "heartbeat" | "accept" | "reclaim" | "settle" | "claim", streamId?: number) => void;
}) {
  const { address } = useAccount();

  const { data: nextRaw, isLoading: nextLoading } = useReadContract({
    address: CONTRACTS.stream, abi: STREAM_READ_ABI,
    functionName: "nextStreamId", chainId: ARC_MAINNET_ID,
    query: { enabled: !!address },
  });

  const total = nextRaw !== undefined ? Math.max(0, Number(nextRaw) - 1) : 0;
  const fetchCount = Math.min(total, MAX_GLOBAL);
  const firstId = total - fetchCount + 1; // newest MAX_GLOBAL streams

  const streamCalls = Array.from({ length: fetchCount }, (_, i) => ({
    address: CONTRACTS.stream, abi: STREAM_GET_ABI,
    functionName: "getStream" as const, args: [BigInt(firstId + i)] as [bigint],
    chainId: ARC_MAINNET_ID,
  }));

  const { data: streamResults, isLoading: streamsLoading } = useReadContracts({
    contracts: streamCalls, query: { enabled: !!address && fetchCount > 0 },
  });

  if (!address) {
    return <WalletGuard message="Connect your wallet to view your streams." compact />;
  }

  if (nextLoading || streamsLoading) {
    return <div className="text-sm text-center py-6 flex items-center justify-center gap-2" style={{ color: T.subtle }}>
      <Loader2 size={14} className="animate-spin" style={{ color: T.accent }} /> Loading your streams…
    </div>;
  }

  const me = address.toLowerCase();
  const streams: StreamData[] = [];
  streamResults?.forEach((r, i) => {
    if (r.status !== "success" || !r.result) return;
    const t = r.result as Record<string, unknown>;
    const funder = t.funder as string;
    const agent  = t.agent  as string;
    // Only the connected wallet's own streams: it must be the funder or the agent.
    if (funder.toLowerCase() !== me && agent.toLowerCase() !== me) return;
    streams.push({
      streamId:           firstId + i,
      funder,
      agent,
      totalAmount:        t.totalAmount        as bigint,
      durationSecs:       t.durationSecs       as bigint,
      ratePerSecX18:      t.ratePerSecX18      as bigint,
      startTime:          t.startTime          as bigint,
      lastHeartbeat:      t.lastHeartbeat      as bigint,
      earnedAmount:       t.earnedAmount       as bigint,
      pausedAt:           t.pausedAt           as bigint,
      pausedDuration:     t.pausedDuration     as bigint,
      missedHeartbeats:   t.missedHeartbeats   as bigint,
      lastMissCheckpoint: t.lastMissCheckpoint as bigint,
      taskId:             t.taskId             as bigint,
      mode:               Number(t.mode),
      status:             Number(t.status),
    });
  });

  if (streams.length === 0) {
    return <div className="text-sm text-center py-6" style={{ color: T.placeholder }}>
      {total === 0
        ? "No streams have been created yet."
        : "You have no streams yet. Streams you fund, or that are assigned to you as an agent, appear here."}
    </div>;
  }

  // Sort: active first, then proposed, then the rest by streamId desc
  const sorted = [...streams].sort((a, b) => {
    const order = (s: number) => s === 1 ? 0 : s === 0 ? 1 : 2;
    const diff = order(a.status) - order(b.status);
    return diff !== 0 ? diff : b.streamId - a.streamId;
  });

  return (
    <div className="space-y-3">
      {total > MAX_GLOBAL && (
        <p className="text-xs text-center" style={{ color: T.subtle }}>
          Checked the latest {MAX_GLOBAL} of {total} streams
        </p>
      )}
      {sorted.map(s => {
        // The role only labels the card; actions follow the connected wallet inside StreamCard.
        const role: "funder" | "agent" = s.agent.toLowerCase() === me ? "agent" : "funder";
        return (
          <div key={s.streamId}>
            <StreamCard stream={s} role={role} onEvent={(type) => onEvent?.(type, s.streamId)} />
          </div>
        );
      })}
    </div>
  );
}

// ── Agent panel ────────────────────────────────────────────────────────────────

function AgentPanel() {
  const { address, isConnected } = useAccount();
  const [agentName, setAgentName] = useState("");
  const [profileURI, setProfileURI] = useState("");
  const [dailyRate,  setDailyRate]  = useState("");
  const ownAgent = useOwnAgentProfile(address);

  // Reputation score for connected wallet
  const { data: statsRaw, isLoading: statsLoading, refetch: refetchStats } = useReadContract({
    address: CONTRACTS.score, abi: SCORE_ABI,
    functionName: "getStats", args: address ? [address] : undefined,
    chainId: ARC_MAINNET_ID, query: { enabled: !!address },
  });

  const stats = statsRaw
    ? (() => {
        const sr = statsRaw as readonly unknown[];
        return { score: Number(sr[0]), tier: tierLabel(Number(sr[0]), sr[1] as string),
                 success: Number(sr[2]), failed: Number(sr[3]),
                 disputesAgainst: Number(sr[4]), disputesWon: Number(sr[5]) };
      })()
    : null;

  // Register agent write
  const { writeContract: register, data: regTxHash, isPending: registering } = useWriteContract();
  const { isLoading: regConfirming } = useWaitForTransactionReceipt({ hash: regTxHash });

  const busy = registering || regConfirming;

  function handleRegister() {
    if (!isConnected || !address) { toast.error("Connect your wallet first."); return; }
    if (!agentName.trim()) { toast.error("Agent name is required."); return; }
    if (agentName.length > 32) { toast.error("Agent name must be 32 characters or fewer."); return; }
    if (!profileURI.trim()) { toast.error("Profile URI is required."); return; }
    if (!profileURI.startsWith("http") && !profileURI.startsWith("ipfs://")) {
      toast.error("Profile URI must be a valid URL or IPFS URI."); return;
    }
    const rateFloat = parseFloat(dailyRate) || 0;

    register({
      address: CONTRACTS.registry,
      abi: REGISTRY_WRITE_ABI,
      functionName: "registerAgent",
      args: [
        nameToBytes32(agentName),
        profileURI,
        parseUnits(rateFloat.toFixed(6), 6),
      ],
      chainId: ARC_MAINNET_ID,
    }, {
      onError: (e) => toast.error(`Registration failed: ${e.message.slice(0, 100)}`),
      onSuccess: () => {
        toast.success("Agent registered successfully! Your profile is now on-chain.");
        setAgentName(""); setProfileURI(""); setDailyRate("");
        void refetchStats();
      },
    });
  }

  return (
    <div className="space-y-4">

      {/* Register form */}
      <div className="glass rounded-2xl p-5 sm:p-6">
        <h2 className="display text-lg font-bold mb-1" style={{ color: T.ink }}>Register as Agent</h2>
        <p className="text-sm mb-5" style={{ color: T.subtle }}>Create your on-chain identity and start earning.</p>
        {isConnected && ownAgent.registered && (
          <div className="rounded-xl px-3 py-2 text-xs mb-4"
               style={{ background: "rgba(22,163,74,0.08)", border: "1px solid rgba(22,163,74,0.25)", color: "#15803d" }}>
            ✓ This wallet already has an agent profile{ownAgent.name ? ` (${ownAgent.name})` : ""}. You can still register another one if you need it.
          </div>
        )}

        {!isConnected ? (
          <WalletGuard message="Connect your wallet to register as an agent and start earning." />
        ) : (
          <div className="space-y-3">
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider mb-1.5" style={{ color: T.subtle }}>
                Agent Name
              </label>
              <input className={inputCls} style={inputStyle} placeholder="e.g. ArcMind (max 32 chars)"
                     value={agentName} onChange={e => setAgentName(e.target.value)} maxLength={32} />
            </div>
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider mb-1.5" style={{ color: T.subtle }}>
                Profile URI
              </label>
              <input className={inputCls} style={inputStyle} placeholder="https://… or ipfs://…"
                     value={profileURI} onChange={e => setProfileURI(e.target.value)} />
            </div>
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider mb-1.5" style={{ color: T.subtle }}>
                Min Daily Rate (USDC)
              </label>
              <input className={inputCls} style={inputStyle} type="number" min="0" step="0.01" placeholder="e.g. 10.00"
                     value={dailyRate} onChange={e => setDailyRate(e.target.value)} />
              <p className="text-xs mt-1 mono" style={{ color: T.placeholder }}>
                {parseFloat(dailyRate) > 0
                  ? `${parseFloat(dailyRate).toFixed(6)} USDC = ${parseUnits((parseFloat(dailyRate)||0).toFixed(6), 6).toString()} on-chain units`
                  : "0 = no minimum"}
              </p>
            </div>
            <button onClick={handleRegister} disabled={busy}
              className="w-full rounded-xl py-3.5 text-sm font-bold transition-all hover:brightness-105 active:scale-[0.98] flex items-center justify-center gap-2 disabled:opacity-60 disabled:cursor-not-allowed"
              style={{ background: T.accentGrad, color: "#fff", boxShadow: "0 4px 14px rgba(2,132,199,0.28)" }}>
              {busy && <Loader2 size={15} className="animate-spin" />}
              {registering ? "Waiting for wallet…" : regConfirming ? "Confirming on-chain…" : "Register Agent"}
            </button>
          </div>
        )}
      </div>

      {/* Reputation score */}
      <div className="glass rounded-2xl p-5">
        <h3 className="display text-sm font-bold mb-3 flex items-center gap-2" style={{ color: T.ink }}>
          <Shield size={13} style={{ color: T.accentLight }} /> Reputation Score <ScoreVersionTag version="V2.3" />
        </h3>
        {!isConnected ? (
          <WalletGuard message="Connect your wallet to view your reputation score and tier." compact />
        ) : statsLoading ? (
          <div className="text-sm text-center py-6 flex items-center justify-center gap-2" style={{ color: T.subtle }}>
            <Loader2 size={14} className="animate-spin" style={{ color: T.accent }} /> Loading score…
          </div>
        ) : stats ? (
          <div className="space-y-3">
            <div className="flex items-end justify-between">
              <div>
                <div className="display text-4xl font-bold tabular-nums" style={{ color: T.ink }}>{stats.score}</div>
                <div className="text-xs mt-0.5 font-semibold uppercase tracking-wider" style={{ color: T.subtle }}>/ 1000</div>
              </div>
              <span className="text-sm font-bold px-3 py-1 rounded-lg"
                    style={{ background: TIER_BG[stats.tier] ?? "rgba(14,165,233,0.12)",
                             color: TIER_COLOR[stats.tier] ?? T.accent }}>
                {stats.tier}
              </span>
            </div>
            {/* Score bar */}
            <div className="h-2 rounded-full overflow-hidden" style={{ background: "rgba(186,230,253,0.40)" }}>
              <div className="h-full rounded-full transition-all"
                   style={{ width: `${(stats.score / 1000) * 100}%`, background: T.accentGrad }} />
            </div>
            <div className="grid grid-cols-2 gap-2 pt-1">
              {[
                { label: "Successful", value: stats.success },
                { label: "Failed",     value: stats.failed },
                { label: "Disputes Won",     value: stats.disputesWon },
                { label: "Disputes Against", value: stats.disputesAgainst },
              ].map(s => (
                <div key={s.label} className="rounded-xl p-3"
                     style={{ background: "rgba(186,230,253,0.20)", border: `1px solid ${T.border}` }}>
                  <div className="text-lg font-bold tabular-nums" style={{ color: T.ink }}>{s.value}</div>
                  <div className="text-xs" style={{ color: T.subtle }}>{s.label}</div>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div className="text-sm text-center py-6" style={{ color: T.placeholder }}>
            No score yet. Register as an agent and complete streams to earn reputation.
          </div>
        )}
      </div>

      {/* AI Inspector — full view for connected wallet's agent */}
      {isConnected && address && (
        <AiInspector agentOwner={address} agentName="Your Agent" />
      )}

      {/* Incoming streams */}
      <div className="glass rounded-2xl p-5">
        <h3 className="display text-sm font-bold mb-3 flex items-center gap-2" style={{ color: T.ink }}>
          <Zap size={13} style={{ color: T.accent }} /> Your Streams
        </h3>
        <GlobalStreamList />
      </div>

      {/* Live work feed */}
      <div className="glass rounded-2xl p-5">
        <h3 className="display text-sm font-bold mb-3 flex items-center gap-2" style={{ color: T.ink }}>
          <Activity size={13} style={{ color: T.accentLight }} /> Live Work & Activity Feed
          <span className="ml-auto text-xs mono px-2 py-0.5 rounded-full"
                style={{ background: "rgba(14,165,233,0.12)", color: T.accent }}>WATCHING</span>
        </h3>
        <ActivityFeed />
      </div>
    </div>
  );
}

// ── Contract addresses bar ─────────────────────────────────────────────────────

function ContractBar() {
  const sel = useSelection();
  const f = footerContracts(sel, CONTRACTS, "https://explorer.arc.io/address/");
  const live = f.version === "v2";
  return (
    <div className="flex flex-wrap justify-center items-center gap-x-3 gap-y-1.5 px-4 py-3"
         style={{ borderTop: `1px solid ${T.border}` }} data-footer-version={f.version}>
      <span className="rounded-full px-2 py-0.5 text-[10px] font-bold whitespace-nowrap"
            style={live ? { background: "rgba(22,163,74,0.10)", color: "#15803d" } : { background: "rgba(245,158,11,0.14)", color: "#b45309" }}>
        {f.label}
      </span>
      {f.entries.map(e => (
        <a key={e.label} href={e.href}
           target="_blank" rel="noopener noreferrer"
           className="flex items-center gap-1 text-xs transition-colors"
           style={{ color: T.placeholder }}
           onMouseEnter={ev => (ev.currentTarget.style.color = T.accent)}
           onMouseLeave={ev => (ev.currentTarget.style.color = T.placeholder)}>
          <span style={{ color: T.subtle }}>{e.label}:</span>
          <span className="mono">{shortAddr(e.addr)}</span>
          <ExternalLink size={9} />
        </a>
      ))}
    </div>
  );
}

// ── Root App ───────────────────────────────────────────────────────────────────

export default function App() {
  const [tab,       setTab]      = useState<Tab>(() => {
    // A #/v3/register link is a request for V3 on Arc Testnet: store it as the visitor's choice before the first render.
    if (isV3EntryHash(window.location.hash)) setSelection({ version: "v3", chainId: V3_ENTRY.chainId });
    return /^#\/a\//.test(window.location.hash) ? "card" : isV3EntryHash(window.location.hash) ? "agent" : "leaderboard";
  });
  // "Try V3 on testnet": open the Agent tab on V3 / Arc Testnet with the register form. `v3Nonce` remounts the tab for
  // each request; `v3Start` is cleared once the tab has used it, so a later visit to Agent opens V2.3 as before.
  const [v3Start,   setV3Start]  = useState(() => isV3EntryHash(window.location.hash));
  const [v3Nonce,   setV3Nonce]  = useState(0);
  const clearV3Start = useCallback(() => setV3Start(false), []);
  const [lang,      setLang]     = useState<Lang>("EN");
  const [splash,    setSplash]   = useState(true);
  const [tourOpen,  setTourOpen] = useState(false);
  const [tourKey,   setTourKey]  = useState(0);
  // "Stream Again": a finished stream's parameters, plus a counter that remounts the form
  const [prefill,   setPrefill]  = useState<{ data: StreamPrefill; nonce: number } | null>(null);
  const handleStreamAgain = useCallback((p: StreamPrefill) => {
    setPrefill(prev => ({ data: p, nonce: (prev?.nonce ?? 0) + 1 }));
    setTab("funder");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, []);

  useEffect(() => {
    const t = setTimeout(() => setSplash(false), 2200);
    return () => clearTimeout(t);
  }, []);

  // Scanning an Agent Card QR opens a #/a/<card> link: show the Agent Card tab.
  useEffect(() => {
    const onHash = () => { if (/^#\/a\//.test(window.location.hash)) setTab("card"); };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    const open = () => { setSelection({ version: "v3", chainId: V3_ENTRY.chainId }); setV3Start(true); setV3Nonce(n => n + 1); setTab("agent"); window.scrollTo({ top: 0, behavior: "smooth" }); };
    const onHash = () => { if (isV3EntryHash(window.location.hash)) open(); };
    window.addEventListener(V3_ENTRY_EVENT, open);
    window.addEventListener("hashchange", onHash);
    return () => { window.removeEventListener(V3_ENTRY_EVENT, open); window.removeEventListener("hashchange", onHash); };
  }, []);

  // The AI assistant's action buttons ("Open Agent tab") switch tabs through this event.
  useEffect(() => {
    const onNavigate = (e: Event) => {
      const t = (e as CustomEvent<string>).detail;
      if (t === "leaderboard" || t === "funder" || t === "agent" || t === "card" || t === "docs") setTab(t);
    };
    window.addEventListener("pulserank:navigate", onNavigate);
    return () => window.removeEventListener("pulserank:navigate", onNavigate);
  }, []);

  return (
    <>
      <Toaster position="top-right" richColors closeButton />
      <SplashScreen visible={splash} />
      <OnboardingTour key={tourKey} forceOpen={tourOpen} onClose={() => setTourOpen(false)} />

      <div className="min-h-dvh flex flex-col">
        <header className="sticky top-0 z-40 w-full" style={{
          background: T.headerBg,
          borderBottom: `1px solid ${T.border}`,
          backdropFilter: "blur(20px)",
          WebkitBackdropFilter: "blur(20px)",
          boxShadow: "0 1px 12px rgba(14,165,233,0.08)",
        }}>
          <div className={`flex items-center justify-between gap-2 px-4 py-2.5 mx-auto w-full ${tab === "leaderboard" ? "max-w-4xl lg:max-w-6xl" : "max-w-4xl"}`}>
            <PulseLogo />
            <div className="flex items-center gap-2 shrink-0">
              <TourButton onStart={() => { setTourKey(k => k + 1); setTourOpen(true); }} />
              <LangSelector lang={lang} setLang={setLang} />
              <ConnectKitButton.Custom>
                {({ isConnected, show, address }) => (
                  <button onClick={show}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold transition-all hover:brightness-105 active:scale-95 shrink-0 whitespace-nowrap"
                    style={{ background: T.accentGrad, color: "#fff",
                             boxShadow: "0 2px 8px rgba(2,132,199,0.30)" }}>
                    <Wallet size={12} strokeWidth={2.5} />
                    {isConnected && address
                      ? <span>{address.slice(0,6)}…{address.slice(-4)}</span>
                      : <span>Connect</span>}
                  </button>
                )}
              </ConnectKitButton.Custom>
            </div>
          </div>
          <div className={`hidden sm:flex items-center justify-center px-4 pb-2.5 mx-auto w-full ${tab === "leaderboard" ? "max-w-4xl lg:max-w-6xl" : "max-w-4xl"}`}>
            <TabBar active={tab} setActive={setTab} />
          </div>
        </header>

        <StreamAgainContext.Provider value={handleStreamAgain}>
          <main className={`flex-1 px-4 pt-5 pb-28 sm:pb-5 mx-auto w-full ${tab === "leaderboard" ? "max-w-4xl lg:max-w-6xl" : "max-w-4xl"}`}>
            {tab === "leaderboard" && <LeaderboardHome setTab={setTab} />}
            {tab === "funder"      && <FunderVersionSwitch key={prefill?.nonce ?? 0} v2={<FunderPanel prefill={prefill?.data} />} />}
            {tab === "agent"       && <AgentVersionSwitch key={v3Nonce} v2={<AgentPanel />} startOnV3={v3Start} onStarted={clearV3Start} />}
            {tab === "card"        && <Suspense fallback={null}><AgentCardPanel /></Suspense>}
            {tab === "docs"        && <Suspense fallback={null}><DocsPanel /></Suspense>}
          </main>
        </StreamAgainContext.Provider>

        <ContractBar />

        <BottomNav active={tab} setActive={setTab} />

        <Suspense fallback={null}><AiWidget /></Suspense>

        <div className="flex justify-center pb-24 sm:pb-5 pt-1">
          <a href="https://studio.arc.io" target="_blank" rel="noopener noreferrer"
             className="flex items-center gap-1.5 text-xs transition-colors"
             style={{ color: T.placeholder }}
             onMouseEnter={ev => (ev.currentTarget.style.color = T.accent)}
             onMouseLeave={ev => (ev.currentTarget.style.color = T.placeholder)}>
            <PulseLogoMark size={13} />
            Built with Arc Studio
          </a>
        </div>
      </div>
    </>
  );
}
