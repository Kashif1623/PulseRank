import { useEffect, useRef } from "react";
import { useConfig } from "wagmi";
import { reconnect } from "wagmi/actions";
import { useQueryClient } from "@tanstack/react-query";
import { useModal } from "connectkit";

/**
 * Keeps the wallet session and the page calm when a phone user switches to a wallet app and back.
 *  - On return (visibility change or a back-forward-cache restore) it re-attaches the saved wallet
 *    connection once and refreshes only stale data once, instead of every query refetching at the same time.
 *  - While the connect modal is open it sets `ck-open` on <body> so floating widgets (watermark, AI button)
 *    can hide and stop overlapping the bottom sheet on small screens.
 * Nothing here reloads the page or touches signatures: a refresh only reads data.
 */
export function AppResume() {
  const config = useConfig();
  const queryClient = useQueryClient();
  const { open } = useModal();
  const hiddenAt = useRef<number | null>(null);
  const lastResume = useRef(0);

  useEffect(() => {
    document.body.classList.toggle("ck-open", open);
    return () => document.body.classList.remove("ck-open");
  }, [open]);

  useEffect(() => {
    const resume = () => {
      const now = Date.now();
      if (now - lastResume.current < 5_000) return; // at most once per 5 seconds
      lastResume.current = now;
      void reconnect(config).catch(() => { /* no saved connection to restore */ });
      setTimeout(() => { void queryClient.refetchQueries({ type: "active", stale: true }); }, 400);
    };
    const onVisibility = () => {
      if (document.hidden) { hiddenAt.current = Date.now(); return; }
      const away = hiddenAt.current ? Date.now() - hiddenAt.current : 0;
      hiddenAt.current = null;
      if (away >= 1_500) resume();
    };
    const onPageShow = (e: PageTransitionEvent) => { if (e.persisted) resume(); };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [config, queryClient]);

  return null;
}
