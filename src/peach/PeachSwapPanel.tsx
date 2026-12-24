// "Swap EURC to USDC via Peach" card for the funding form (and back: USDC to EURC). Active on Arc Mainnet only; the quote, approval and
// swap are all checked in src/peach/*. Set VITE_PEACH_SWAP=off to hide it entirely.
import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { erc20Abi } from "viem";
import { useAccount, useReadContract, useSwitchChain } from "wagmi";
import { ArrowLeftRight, ChevronDown, ExternalLink, Loader2, ShieldCheck } from "lucide-react";
import { buildAddressExplorerUrl, buildTxExplorerUrl } from "../onchain-facts";
import {
  DEFAULT_DIRECTION, DEFAULT_SLIPPAGE_BPS, DIRECTIONS, MAX_SLIPPAGE_BPS, PEACH_CHAIN_ID, PEACH_V2_ROUTER, SLIPPAGE_PRESETS_BPS, USDC_FEE_RESERVE, type SwapDirection,
} from "./constants";
import { friendlyMessage } from "./errors";
import { formatUnits6, quoteInputState } from "./validate";
import { usePeachSwap } from "./usePeachSwap";
import { SwapReceiptSlip } from "./SwapReceiptSlip";

const ink = "#0f172a";
const subtle = "#64748b";
const accent = "#0284c7";
const field = { background: "rgba(255,255,255,0.8)", border: "1px solid rgba(186,230,253,0.9)", color: ink } as const;
const short = (a: string): string => `${a.slice(0, 6)}…${a.slice(-4)}`;
const pct = (bps: number): string => `${(bps / 100).toFixed(bps % 100 === 0 ? 0 : 2)}%`;

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3 text-xs">
      <span style={{ color: subtle }}>{label}</span>
      <span className="text-right font-medium break-all" style={{ color: ink }}>{children}</span>
    </div>
  );
}

export function PeachSwapPanel() {
  const { address, chainId, isConnected } = useAccount();
  const { switchChain } = useSwitchChain();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [direction, setDirection] = useState<SwapDirection>(DEFAULT_DIRECTION);
  const [showSlip, setShowSlip] = useState(false);
  const { tokenIn, tokenOut } = DIRECTIONS[direction];
  const [amount, setAmount] = useState("");
  const [slippageBps, setSlippageBps] = useState(DEFAULT_SLIPPAGE_BPS);
  const [customSlippage, setCustomSlippage] = useState("");
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  const onArc = chainId === PEACH_CHAIN_ID;

  const balance = useReadContract({
    address: tokenIn.address, abi: erc20Abi, functionName: "balanceOf", args: address ? [address] : undefined,
    chainId: PEACH_CHAIN_ID, query: { enabled: open && onArc && !!address, refetchInterval: 15_000 },
  });
  const { state, getQuote, approve, swap, reset } = usePeachSwap(balance.data, direction);
  // Nothing to quote when the wallet holds none of the input token or the amount is empty, zero or more than the balance.
  const quoteReady = quoteInputState(amount, balance.data, tokenIn.symbol);
  const chooseDirection = (d: SwapDirection) => { if (d !== direction) { setDirection(d); setAmount(""); setShowSlip(false); reset(); } };
  const maxAmount = (): bigint | undefined => (balance.data === undefined ? undefined
    : tokenIn.symbol === "USDC" ? (balance.data > USDC_FEE_RESERVE ? balance.data - USDC_FEE_RESERVE : 0n) : balance.data);

  useEffect(() => {
    if (!open) return;
    const id = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(id);
  }, [open]);

  // After a finished swap, refresh balances everywhere (the new USDC shows up in the funding form).
  useEffect(() => {
    if (state.step === "done") void queryClient.invalidateQueries();
  }, [state.step, queryClient]);

  if (import.meta.env.VITE_PEACH_SWAP === "off" || !isConnected) return null;

  const q = state.quote?.validated;
  const secondsLeft = q ? Number(q.deadline) - now : 0;
  const expired = !!q && secondsLeft <= 0;
  const busy = state.step === "quoting" || state.step === "approving" || state.step === "swapping";

  const pickSlippage = (text: string) => {
    setCustomSlippage(text);
    const n = Math.round(Number(text) * 100);
    if (text && Number.isFinite(n) && n > 0) setSlippageBps(Math.min(n, MAX_SLIPPAGE_BPS + 1));
    reset();
  };

  return (
    <div className="glass rounded-2xl p-4 sm:p-5">
      <button type="button" onClick={() => setOpen(o => !o)} className="w-full flex items-center justify-between gap-3 text-left">
        <span className="flex min-w-0 items-start gap-2" style={{ color: ink }}>
          <ArrowLeftRight size={16} color={accent} className="mt-0.5 shrink-0" />
          <span className="min-w-0">
            <span className="block text-sm font-semibold">{direction === "EURC_TO_USDC" ? "Need USDC? Swap EURC to USDC" : "Swap USDC to EURC"}</span>
            <span className="block text-xs font-normal" style={{ color: subtle }}>via Peach · Arc Mainnet</span>
          </span>
        </span>
        <ChevronDown size={16} color={subtle} style={{ transform: open ? "rotate(180deg)" : undefined }} />
      </button>

      {!onArc && (
        <p className="mt-2 text-xs" style={{ color: subtle }}>
          Peach swap is available on Arc Mainnet (chain 5042) only. Test networks have no Peach liquidity.
        </p>
      )}

      {open && !onArc && (
        <div className="mt-3 space-y-2 text-xs" style={{ color: subtle }}>
          <button type="button" onClick={() => switchChain({ chainId: PEACH_CHAIN_ID })} className="rounded-lg px-3 py-1.5 font-semibold text-white" style={{ background: accent }}>
            Switch to Arc Mainnet
          </button>
        </div>
      )}

      {open && onArc && (
        <div className="mt-4 space-y-3">
          <div role="group" aria-label="Swap direction" className="grid grid-cols-2 gap-2">
            {(["EURC_TO_USDC", "USDC_TO_EURC"] as const).map(d => (
              <button key={d} type="button" disabled={busy} aria-pressed={direction === d} onClick={() => chooseDirection(d)}
                      className="rounded-xl px-3 py-2 text-xs font-semibold whitespace-nowrap disabled:opacity-60"
                      style={direction === d ? { background: accent, color: "#fff" } : { ...field }}>
                {DIRECTIONS[d].tokenIn.symbol} → {DIRECTIONS[d].tokenOut.symbol}
              </button>
            ))}
          </div>
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-xs font-semibold uppercase tracking-wider" style={{ color: subtle }}>{tokenIn.symbol} to swap</label>
              <span className="text-xs" style={{ color: subtle }}>Balance: {balance.data === undefined ? "…" : formatUnits6(balance.data)} {tokenIn.symbol}</span>
            </div>
            <div className="flex gap-2">
              <input className="flex-1 rounded-xl px-3 py-2 text-sm" style={field} inputMode="decimal" placeholder="e.g. 25.00" value={amount}
                     onChange={e => { setAmount(e.target.value); reset(); }} disabled={busy} />
              <button type="button" className="rounded-xl px-3 text-xs font-semibold" style={{ ...field, color: accent }}
                      onClick={() => { const m = maxAmount(); if (m !== undefined) { setAmount(formatUnits6(m)); reset(); } }} disabled={busy}>Max</button>
            </div>
            {tokenIn.symbol === "USDC" && (
              <p className="mt-1 text-[11px]" style={{ color: subtle }}>USDC also pays the network fee on Arc, so Max keeps {formatUnits6(USDC_FEE_RESERVE)} USDC in your wallet.</p>
            )}
          </div>

          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider mb-1.5" style={{ color: subtle }}>Slippage</label>
            <div className="flex flex-wrap items-center gap-2">
              {SLIPPAGE_PRESETS_BPS.map(b => (
                <button key={b} type="button" disabled={busy} onClick={() => { setSlippageBps(b); setCustomSlippage(""); reset(); }}
                        className="rounded-lg px-3 py-1.5 text-xs font-semibold"
                        style={slippageBps === b && !customSlippage ? { background: accent, color: "#fff" } : { ...field }}>{pct(b)}</button>
              ))}
              <input className="w-20 rounded-lg px-2 py-1.5 text-xs" style={field} inputMode="decimal" placeholder="custom %" value={customSlippage}
                     onChange={e => pickSlippage(e.target.value)} disabled={busy} />
            </div>
            {slippageBps > MAX_SLIPPAGE_BPS && <p className="text-xs mt-1" style={{ color: "#ef4444" }}>Maximum slippage is {pct(MAX_SLIPPAGE_BPS)}.</p>}
          </div>

          <button type="button" disabled={busy || !quoteReady.ok || slippageBps > MAX_SLIPPAGE_BPS} onClick={() => void getQuote(amount, slippageBps)}
                  className="w-full rounded-xl py-2.5 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-40" style={{ background: quoteReady.ok ? accent : "#94a3b8" }}
                  aria-describedby="peach-quote-hint">
            {state.step === "quoting" ? <span className="inline-flex items-center gap-2"><Loader2 size={14} className="animate-spin" /> Getting quote…</span> : q ? "Refresh quote" : "Get quote"}
          </button>

          {!quoteReady.ok && quoteReady.reason && <p id="peach-quote-hint" className="-mt-1 text-xs" style={{ color: subtle }}>{quoteReady.reason}</p>}

          {q && state.step !== "done" && (
            <div className="rounded-xl p-3 space-y-1.5" style={{ background: "rgba(240,249,255,0.8)", border: "1px solid rgba(186,230,253,0.9)" }}>
              <Row label="You pay">{formatUnits6(q.amountIn)} {q.tokenIn.symbol}</Row>
              <Row label="You get (expected)">{formatUnits6(q.expectAmountOut)} {q.tokenOut.symbol}</Row>
              <Row label="Rate">1 {q.tokenIn.symbol} = {q.rateText} {q.tokenOut.symbol}</Row>
              <Row label="Minimum received">{formatUnits6(q.minAmountOut)} {q.tokenOut.symbol}</Row>
              <Row label="Slippage">{pct(q.requestedSlippageBps)}</Row>
              <Row label="Route">{q.providers.join(" + ") || "—"}</Row>
              <Row label="Router (official V2)">
                <a href={buildAddressExplorerUrl(PEACH_CHAIN_ID, PEACH_V2_ROUTER)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1" style={{ color: accent }}>
                  {short(PEACH_V2_ROUTER)} <ExternalLink size={11} />
                </a>
              </Row>
              <Row label="Quote">{expired ? "expired, refresh" : `valid for ${secondsLeft}s`}</Row>
              <p className="flex items-start gap-1.5 text-[11px] pt-1" style={{ color: subtle }}>
                <ShieldCheck size={13} className="shrink-0 mt-px" color={accent} />
                {state.needsApproval
                  ? `Step 1 approves exactly ${formatUnits6(q.amountIn)} ${q.tokenIn.symbol} to this router, never unlimited.`
                  : "Approval already covers this swap."} The router is upgradeable by Peach, so approvals stay limited to the swap amount.
              </p>
              <div className="flex gap-2 pt-1">
                {state.needsApproval && (
                  <button type="button" disabled={busy || expired} onClick={() => void approve()}
                          className="flex-1 rounded-xl py-2.5 text-sm font-semibold text-white disabled:opacity-50" style={{ background: accent }}>
                    {state.step === "approving" ? "Approving…" : `Approve ${formatUnits6(q.amountIn)} ${q.tokenIn.symbol}`}
                  </button>
                )}
                <button type="button" disabled={busy || expired || state.needsApproval} onClick={() => void swap()}
                        className="flex-1 rounded-xl py-2.5 text-sm font-semibold text-white disabled:opacity-50" style={{ background: "linear-gradient(135deg, #0284c7 0%, #06b6d4 100%)" }}>
                  {state.step === "swapping" ? "Swapping…" : "Swap"}
                </button>
              </div>
            </div>
          )}

          {state.approvalHash && state.step !== "done" && (
            <a href={buildTxExplorerUrl(PEACH_CHAIN_ID, state.approvalHash)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs" style={{ color: accent }}>
              Approval transaction <ExternalLink size={11} />
            </a>
          )}

          {state.step === "done" && state.swapHash && (
            <div className="rounded-xl p-3 text-xs space-y-1" style={{ background: "rgba(236,253,245,0.9)", border: "1px solid rgba(110,231,183,0.9)", color: ink }}>
              <p className="font-semibold">Swap complete. Received {state.received !== undefined ? formatUnits6(state.received) : "—"} {tokenOut.symbol}.</p>
              <div className="flex flex-wrap items-center gap-3">
                <a href={buildTxExplorerUrl(PEACH_CHAIN_ID, state.swapHash)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1" style={{ color: accent }}>
                  {short(state.swapHash)} <ExternalLink size={11} />
                </a>
                {state.receipt && (
                  <button type="button" onClick={() => setShowSlip(true)} className="rounded-lg px-3 py-1 text-xs font-semibold text-white" style={{ background: accent }}>Receipt</button>
                )}
              </div>
            </div>
          )}

          {showSlip && state.receipt && <SwapReceiptSlip data={state.receipt} onClose={() => setShowSlip(false)} />}

          {state.error && (
            <p className="text-xs rounded-lg p-2.5" style={{ background: "rgba(254,242,242,0.9)", color: "#b91c1c" }}>{friendlyMessage(state.error.code)}</p>
          )}
        </div>
      )}
    </div>
  );
}
