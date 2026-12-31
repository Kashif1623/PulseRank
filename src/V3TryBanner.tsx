/**
 * "Try V3 on testnet": the first thing on the landing page. It says in one line what is live where, and its main
 * button takes the visitor straight into the V3 flow (Agent tab, V3 test networks, Arc Testnet, the register form).
 * V3 is test-network only; V2.3 is the live Arc Mainnet protocol. Nothing here claims otherwise.
 */
import { ArrowRight, FlaskConical } from "lucide-react";
import { T } from "./passport/style";

export const V3_TRY_TITLE = "Try V3 on testnet";
export const V3_TRY_LINE = "V3 Agent Passports are live on Arc Testnet and Base Sepolia with test USDC. V2.3 stays live on Arc Mainnet.";
export const V3_TRY_BUTTON = "Register a V3 agent on Arc Testnet";
export const V3_TRY_EXAMPLE = "See an example V3 Passport";
/** A real V3 agent on Arc Testnet (pulserank-demo-research) with a settled stream, so the passport has something to show. */
export const EXAMPLE_PASSPORT_PATH = "/agent/5042002/2";

/** The network and screen the main button opens. Kept here so the button, the link and the tests agree. */
export const V3_ENTRY = { chainId: 5042002, openRegister: true } as const;

export const V3_ENTRY_EVENT = "pulserank:open-v3-register";
const ENTRY_HASH = /^#\/v3\/register\/?$/;

/** A shareable `#/v3/register` link opens the same screen as the button. */
export function isV3EntryHash(hash: string): boolean {
  return ENTRY_HASH.test(hash);
}

/** Asks the app to open the V3 register screen. The app listens for this event (see App.tsx). */
export function openV3Register(target: Pick<EventTarget, "dispatchEvent"> = window): void {
  target.dispatchEvent(new CustomEvent(V3_ENTRY_EVENT));
}

export function V3TryBanner({ onStart = () => openV3Register() }: { onStart?: () => void }) {
  return (
    <section aria-label={V3_TRY_TITLE} data-testid="v3-try" className="glass rounded-2xl p-4 sm:p-5 space-y-3"
             style={{ border: "1px solid rgba(245,158,11,0.35)", background: "linear-gradient(135deg, rgba(255,251,235,0.85), rgba(240,249,255,0.85))" }}>
      <div className="flex items-center gap-2">
        <FlaskConical size={16} style={{ color: "#b45309" }} />
        <h2 className="display text-base sm:text-lg font-bold text-balance" style={{ color: T.ink }}>{V3_TRY_TITLE}</h2>
        <span className="ml-auto rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide whitespace-nowrap" style={{ background: "rgba(245,158,11,0.15)", color: "#b45309" }}>Test USDC</span>
      </div>
      <p className="text-sm text-pretty" style={{ color: T.muted }}>{V3_TRY_LINE}</p>
      <button type="button" onClick={onStart}
        className="w-full min-h-[48px] rounded-xl px-4 py-3 text-sm font-bold flex items-center justify-center gap-2 transition-all hover:brightness-105 active:scale-[0.98]"
        style={{ background: T.accent, color: "#fff", boxShadow: "0 4px 14px rgba(2,132,199,0.28)" }}>
        {V3_TRY_BUTTON} <ArrowRight size={15} />
      </button>
      <a href={EXAMPLE_PASSPORT_PATH} className="inline-flex items-center min-h-[44px] sm:min-h-0 text-xs font-semibold underline underline-offset-2" style={{ color: T.accent }}>
        {V3_TRY_EXAMPLE}
      </a>
    </section>
  );
}
