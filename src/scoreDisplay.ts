// How a score is named on screen. Pure, so it is tested.

/** Score 0 means the score contract has never scored this agent (it sets 400 on the first accepted stream). */
export const UNRATED = "Unrated";

/** "Unrated" instead of a "Bronze" the agent never earned: before its first accepted stream the score is 0 / 1000. */
export function tierLabel(score: number, tier: string): string {
  return !Number.isFinite(score) || score <= 0 ? UNRATED : tier;
}

/** Tier label colours, shared by the V2.3 leaderboard and the V3 ranking so the two tables read the same. */
export const TIER_COLOR: Record<string, string> = {
  Elite: "#b45309", Gold: "#d97706", Silver: "#475569", Bronze: "#c2410c", Unrated: "#64748b",
};
export const TIER_BG: Record<string, string> = {
  Elite: "rgba(251,191,36,0.15)", Gold: "rgba(251,191,36,0.10)", Silver: "rgba(148,163,184,0.12)", Bronze: "rgba(251,146,60,0.12)", Unrated: "rgba(100,116,139,0.12)",
};
