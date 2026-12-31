/**
 * The contract version (V2.3 on Arc Mainnet, or V3 on a test network) and the V3 test network the visitor picked.
 * One shared choice for every tab, kept for the browser session, so moving between Leaderboard, Funder, Agent and
 * Agent Card never quietly flips it back. Nothing here ever switches to V2.3 by itself: only a click on V2.3 does.
 *
 * Before the visitor has chosen anything the default is V2.3 (the live protocol the page has always opened on) and the
 * first V3 test network. Once they choose V3, or arrive from "Try V3 on testnet", that choice sticks.
 */
import { useSyncExternalStore } from "react";
import { V3_WRITE_CHAINS, v3Deployment, type V3Deployment } from "./deployments";

export type Version = "v2" | "v3";
export interface Selection { version: Version; chainId: number }

export const SELECTION_KEY = "pulserank:selection:v1";
const DEFAULT_CHAIN = V3_WRITE_CHAINS[0]?.chainId ?? 0;
export const DEFAULT_SELECTION: Selection = { version: "v2", chainId: DEFAULT_CHAIN };

/** Anything that is not a known version or a known V3 test network falls back to the default for that part. */
export function sanitizeSelection(raw: unknown): Selection {
  const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const version: Version = o.version === "v3" ? "v3" : "v2";
  const chainId = typeof o.chainId === "number" && V3_WRITE_CHAINS.some((c) => c.chainId === o.chainId) ? o.chainId : DEFAULT_CHAIN;
  return { version, chainId };
}

// Mobile wallet browsers can block or wipe storage; the choice then lives in memory for as long as the page does.
function storage(): Storage | null {
  try { return typeof sessionStorage === "undefined" ? null : sessionStorage; } catch { return null; }
}
export function loadSelection(): Selection {
  try {
    const text = storage()?.getItem(SELECTION_KEY);
    return text ? sanitizeSelection(JSON.parse(text)) : DEFAULT_SELECTION;
  } catch { return DEFAULT_SELECTION; }
}

let state: Selection = loadSelection();
const listeners = new Set<() => void>();

export const getSelection = (): Selection => state;
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };

/** Changes the shared choice. Unknown values are ignored, not stored. */
export function setSelection(patch: Partial<Selection>): void {
  const next = sanitizeSelection({ ...state, ...patch });
  if (next.version === state.version && next.chainId === state.chainId) return;
  state = next;
  try { storage()?.setItem(SELECTION_KEY, JSON.stringify(state)); } catch { /* storage blocked: keep it in memory */ }
  listeners.forEach((fn) => fn());
}

/** For tests: back to the first-visit default and forget what was stored. */
export function resetSelection(): void {
  state = DEFAULT_SELECTION;
  try { storage()?.removeItem(SELECTION_KEY); } catch { /* ignore */ }
  listeners.forEach((fn) => fn());
}

export function useSelection(): Selection {
  return useSyncExternalStore(subscribe, getSelection, getSelection);
}

/** The V3 test network the visitor picked (the first one if the stored id is no longer offered). */
export function selectedDeployment(sel: Selection = state): V3Deployment | undefined {
  return v3Deployment(sel.chainId) ?? V3_WRITE_CHAINS[0];
}
