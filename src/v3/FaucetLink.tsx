/** A small "Get test USDC" link for the V3 test-network cards. Circle's public faucet; test USDC only. */
import { ExternalLink } from "lucide-react";
import { T } from "../passport/style";

export const FAUCET_URL = "https://faucet.circle.com";
export const FAUCET_TEXT = "Get test USDC";

export function FaucetLink({ className = "" }: { className?: string }) {
  return (
    <a href={FAUCET_URL} target="_blank" rel="noopener noreferrer" data-faucet-link
       className={`inline-flex items-center gap-1 text-xs font-semibold underline underline-offset-2 min-h-[44px] sm:min-h-0 ${className}`} style={{ color: T.accent }}>
      {FAUCET_TEXT} <ExternalLink size={11} />
    </a>
  );
}
