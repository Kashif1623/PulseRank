// "Stream again" and "Stream to this agent" for V3: a one-shot hand-over of a few form values to the V3 Funder form,
// possibly from another tab. Pure data plus a tiny store, like selection.ts. It never sends anything.
import { useSyncExternalStore } from "react";
import { V3_WRITE_CHAINS } from "./deployments";

export interface V3Prefill {
  chainId: number;
  /** The V3 agent id, as text. */
  agentId: string;
  /** USDC as typed, for example "1.5". Left empty when only the agent is known. */
  amount?: string;
  durationSecs?: number;
  mode?: number;
}

export type DurationUnit = "minutes" | "hours" | "days";

/** The largest unit that divides the duration evenly, so the form shows "2 hours" and not "120 minutes". */
export function durationFields(secs: number): { value: string; unit: DurationUnit } {
  if (secs > 0 && secs % 86400 === 0) return { value: String(secs / 86400), unit: "days" };
  if (secs > 0 && secs % 3600 === 0) return { value: String(secs / 3600), unit: "hours" };
  return { value: String(Math.round((secs / 60) * 1000) / 1000), unit: "minutes" };
}

/** Only well-formed values get through: a known test network, a numeric agent id, a plain USDC amount, a real mode. */
export function sanitizePrefill(p: V3Prefill): V3Prefill | null {
  if (!V3_WRITE_CHAINS.some((c) => c.chainId === p.chainId)) return null;
  if (!/^\d{1,18}$/.test(p.agentId)) return null;
  const out: V3Prefill = { chainId: p.chainId, agentId: p.agentId };
  if (p.amount !== undefined && /^\d{1,12}(\.\d{1,6})?$/.test(p.amount)) out.amount = p.amount;
  if (p.durationSecs !== undefined && Number.isInteger(p.durationSecs) && p.durationSecs > 0 && p.durationSecs <= 366 * 86400) out.durationSecs = p.durationSecs;
  if (p.mode !== undefined && [1, 2, 3].includes(p.mode)) out.mode = p.mode;
  return out;
}

let current: V3Prefill | null = null;
const listeners = new Set<() => void>();
export const getV3Prefill = (): V3Prefill | null => current;
export function setV3Prefill(p: V3Prefill): boolean {
  const clean = sanitizePrefill(p);
  if (!clean) return false;
  current = clean;
  listeners.forEach((l) => l());
  return true;
}
export function clearV3Prefill(): void { if (current) { current = null; listeners.forEach((l) => l()); } }
export function useV3Prefill(): V3Prefill | null {
  return useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, getV3Prefill, getV3Prefill);
}
