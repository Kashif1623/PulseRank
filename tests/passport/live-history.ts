import { fetchPreRegistrationHistory } from "../../src/passport/history";
const base = process.argv[2];
const arc = process.argv[3];
const later = Math.floor(Date.now() / 1000); // "registered now": everything so far is pre-registration
for (const [chainId, owner] of [[84532, base], [5042002, arc]] as const) {
  if (!owner) { console.log(chainId, "no address"); continue; }
  const r = await fetchPreRegistrationHistory({ chainId, owner, registeredAt: later, limit: 5 });
  if (r.status !== "ok") { console.log(chainId, r.status, r.reason); continue; }
  console.log(chainId, "ok empty=", r.empty, "first=", r.firstTxAt && new Date(r.firstTxAt * 1000).toISOString(),
    "sample=", r.sample.length, "complete=", r.sampleIsComplete, "contracts=", r.distinctContractsInSample, "lifetime=", r.lifetimeTxCount);
  for (const t of r.sample.slice(0, 3)) console.log("   ", t.timestamp, t.method, t.toIsContract ? "contract" : "eoa", t.url);
}
