// Concentration signal: how spread out the people behind a number are. Informational only. It is computed from data
// already on the page and never changes the onchain score.

export type ConcentrationLevel = "diverse" | "high" | "too_few";
export interface Concentration { total: number; unique: number; topCount: number; topShare: number; topSharePct: number; level: ConcentrationLevel }

export const MIN_ITEMS = 3;      // below this there is nothing meaningful to say
export const HIGH_SHARE_PCT = 60; // one party at or above this share of the items is "high concentration"

export function raterConcentration(raters: readonly string[]): Concentration {
  const per = new Map<string, number>();
  let total = 0;
  for (const r of raters) {
    const k = r.trim().toLowerCase();
    if (!k) continue;
    per.set(k, (per.get(k) ?? 0) + 1);
    total++;
  }
  const topCount = Math.max(0, ...per.values());
  const topShare = total === 0 ? 0 : topCount / total;
  const level: ConcentrationLevel = total < MIN_ITEMS ? "too_few" : topCount * 100 >= HIGH_SHARE_PCT * total ? "high" : "diverse";
  return { total, unique: per.size, topCount, topShare, topSharePct: total === 0 ? 0 : Math.round(topShare * 100), level };
}

export interface Words { who: string; what: string; diverse: string; high: string; tooFew: string }
/** For a real ratings list. */
export const RATER_WORDS: Words = { who: "raters", what: "ratings", diverse: "Diverse raters", high: "High concentration", tooFew: "Too few ratings" };
/** PulseRank has no ratings list. The people behind a passport are the clients who funded its counted streams. */
export const CLIENT_WORDS: Words = { who: "clients", what: "counted streams", diverse: "Diverse clients", high: "High concentration", tooFew: "Too few streams" };

export function pillText(c: Concentration, w: Words): string {
  return c.level === "diverse" ? w.diverse : c.level === "high" ? w.high : w.tooFew;
}
/** "4 unique clients / 10 counted streams" */
export function countsText(c: Concentration, w: Words): string {
  return `${c.unique} unique ${w.who} / ${c.total} ${w.what}`;
}
