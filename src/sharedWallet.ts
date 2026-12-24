// Several agents can share one wallet (the registry allows it). Nothing is hidden: the page just says so.

/** How many agents use each wallet, keyed by lower-case address. */
export function walletCounts(owners: readonly string[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const o of owners) {
    const k = o.toLowerCase();
    m.set(k, (m.get(k) ?? 0) + 1);
  }
  return m;
}

/** The small neutral note for a wallet used by more than one agent, or null when it is used by only one. */
export function sharedWalletNote(counts: Map<string, number>, owner: string): string | null {
  const n = counts.get(owner.toLowerCase()) ?? 0;
  return n > 1 ? `Shared wallet: ${n} agents use this wallet` : null;
}
