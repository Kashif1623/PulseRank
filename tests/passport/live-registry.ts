// Manual check against the real explorers: bun run tests/passport/live-registry.ts
import { readFileSync } from "node:fs";
import { fetchRegistryHistory, summariseRegistry } from "../../src/passport/registryHistory";
for (const [file, agentId] of [["v3-base-sepolia", 2n], ["v3-arc-testnet", 1n]] as const) {
  const d = JSON.parse(readFileSync(`contracts/deployments/${file}.json`, "utf8")) as { chainId: number; contracts: Record<string, string> };
  const h = await fetchRegistryHistory({ chainId: d.chainId, registry: d.contracts.PulseRegistryV3, agentId });
  const s = summariseRegistry(h.events);
  console.log(file, "events", h.events.map((e) => e.type), "complete", h.complete, h.unavailable ?? "");
  console.log("  status", s.status.map((x) => `${x.kind}@${new Date(x.timestamp * 1000).toISOString().slice(0, 16)}`), "payouts", s.payouts.length, "ids", s.linkedIds.length, "pending", s.pendingPayout);
}
