// How a score is named on screen. Pure, so it is tested.

/** Score 0 means the score contract has never scored this agent (it sets 400 on the first accepted stream). */
export const UNRATED = "Unrated";

/** "Unrated" instead of a "Bronze" the agent never earned: before its first accepted stream the score is 0 / 1000. */
export function tierLabel(score: number, tier: string): string {
  return !Number.isFinite(score) || score <= 0 ? UNRATED : tier;
}
