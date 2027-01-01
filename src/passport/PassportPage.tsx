import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowLeft, Loader2 } from "lucide-react";
import { PASSPORT_CHAINS, PASSPORT_PENDING_CHAINS, passportChain } from "./config";
import { computeVerifiedWork, describeScore } from "./compute";
import { raterConcentration } from "./concentration";
import { buildPassportContext } from "./assistantContext";
import { pickHealthEndpoint, sameWallet, type LiveCheck } from "./health";
import { computeScoreEvidence } from "./scoreEvidence";
import { computeSybilSignals } from "./sybilSignals";
import { isTestAgent } from "./testAgents";
import { AevumCard, ConcentrationCard, HealthCard, useAevumRecord } from "./PassportExtras";
import { Valid8Card, useValid8StreamMatches } from "./Valid8Card";
import { OwnershipCard } from "./OwnershipCard";
import { useFunderSignals } from "./useFunderSignals";
import { domainToCheck } from "./metadata";
import { setViewContext } from "../ai/viewContext";
import { AiWidget } from "../AiWidget";
import { passportUrl } from "./proofLinks";
import { AgentNotFoundError } from "./read";
import { useAgentProfile, usePassport, usePreRegistration, useRegistryHistory } from "./usePassport";
import { PassportQr } from "./PassportQr";
import { ProfileCard, RegistryCard } from "./PassportPro";
import { SharePanel, receiptContext } from "./PassportShare";
import { ExcludedCard, HeaderCard, PreRegCard, StreamsCard, T, VerifiedWorkCard, VerifyCard, agentName, box } from "./PassportSections";

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen px-4 pt-6 pb-20" style={{ background: "linear-gradient(180deg,#f0f9ff 0%,#e0f2fe 100%)" }}>
      <div className="mx-auto max-w-xl space-y-3">
        <a href="/" className="inline-flex items-center gap-1 text-xs font-medium" style={{ color: T.accent }}>
          <ArrowLeft size={13} /> PulseRank
        </a>
        <h1 className="text-lg font-semibold" style={{ color: T.ink }}>Agent Passport</h1>
        {children}
        <div className="no-print"><AiWidget /></div>
        <footer className="pt-2 text-center">
          <a href="https://studio.arc.io" target="_blank" rel="noopener noreferrer" className="text-xs" style={{ color: T.subtle }}>Built with Arc Studio</a>
        </footer>
      </div>
    </div>
  );
}

function Notice({ title, body }: { title: string; body: string }) {
  return (
    <div className="rounded-2xl p-4 text-sm" style={box}>
      <p className="font-semibold" style={{ color: T.ink }}>{title}</p>
      <p className="mt-1 text-xs" style={{ color: T.muted }}>{body}</p>
    </div>
  );
}

export function PassportPage({ chainId, agentId }: { chainId: number; agentId: bigint }) {
  const chain = passportChain(chainId);
  const q = usePassport(chain, agentId);
  const data = q.data;
  const hist = usePreRegistration(chain?.chainId, data?.snapshot.owner, data?.snapshot.registeredAt);
  const registry = useRegistryHistory(chain, agentId);
  const profile = useAgentProfile(chain, agentId);
  // "Now" for relative times is read once when the page opens, so rendering stays pure.
  const [nowSec] = useState(() => Math.floor(Date.now() / 1000));
  const work = useMemo(() => (data ? computeVerifiedWork(data.rows) : null), [data]);
  const agentWallets = useMemo(() => (data ? [data.snapshot.owner, data.snapshot.payout] : []), [data]);
  const funderSignals = useFunderSignals(chain?.chainId, data?.rows, agentWallets);
  const valid8Streams = useValid8StreamMatches(chain, agentWallets, useMemo(() => (work?.rows ?? []).map((c) => ({ streamId: c.row.streamId, funder: c.row.funder, startTime: c.row.startTime })), [work]));
  // Every "Run live check" the person pressed during this visit, oldest first. Nothing is stored or guessed: with none, response
  // time reads "Not checked" and uptime reads "No uptime checks yet".
  const [healthChecks, setHealthChecks] = useState<LiveCheck[]>([]);
  const healthCheck = healthChecks.length > 0 ? healthChecks[healthChecks.length - 1] : null;
  const addCheck = useCallback((r: LiveCheck) => setHealthChecks((prev) => [...prev, r]), []);
  const evidence = useMemo(
    () => (data ? computeScoreEvidence({ snapshot: data.snapshot, rows: data.rows, complete: data.complete, liveness: data.liveness, healthCheck, now: nowSec }) : null),
    [data, healthCheck, nowSec],
  );
  const signals = useMemo(() => (data ? computeSybilSignals({ rows: data.rows, healthChecks }) : null), [data, healthChecks]);
  const aevum = useAevumRecord(data?.snapshot.owner);
  const testAgent = !!data && isTestAgent({ name: agentName(data.snapshot.name), profileURI: data.snapshot.profileURI });
  const concentration = useMemo(
    () => raterConcentration((work?.rows ?? []).filter((c) => c.bucket === "verified").map((c) => c.row.funder)),
    [work],
  );

  // Tell the assistant what this page shows (read-only facts). Internal test agents are never described to it.
  const aevumData = aevum.data;
  const profileData = profile.data;
  useEffect(() => {
    if (!chain || !data || !work || testAgent) { setViewContext(null); return; }
    const endpoint = profileData && profileData.status === "ok" ? pickHealthEndpoint(profileData.data.endpoints) : null;
    let host: string | null = null;
    try { host = endpoint ? new URL(endpoint.url).host : null; } catch { host = null; }
    setViewContext(buildPassportContext({
      chain: { chainId: chain.chainId, name: chain.name, isTestnet: chain.isTestnet }, agentId, name: agentName(data.snapshot.name),
      owner: data.snapshot.owner, payout: data.snapshot.payout, active: data.snapshot.active, registeredAt: Number(data.snapshot.registeredAt),
      score: describeScore(data.snapshot), work, concentration, aevum: aevumData,
      payoutMatchesOwner: sameWallet(data.snapshot.owner, data.snapshot.payout), endpointHost: host, blockNumber: data.blockNumber,
      evidence: evidence ?? undefined, signals: signals ?? undefined,
    }));
    return () => setViewContext(null);
  }, [chain, data, work, concentration, aevumData, profileData, agentId, testAgent, evidence, signals]);

  if (!chain) {
    const pending = PASSPORT_PENDING_CHAINS.find((c) => c.chainId === chainId);
    return (
      <Shell>
        <Notice
          title={pending ? `Passports are not switched on for ${pending.name} yet` : "This chain has no PulseRank passports"}
          body={`Passports are available on: ${PASSPORT_CHAINS.map((c) => c.name).join(", ") || "no chain yet"}.`}
        />
      </Shell>
    );
  }

  if (q.isLoading) {
    return <Shell><div className="flex items-center gap-2 rounded-2xl p-4 text-sm" style={{ ...box, color: T.muted }}><Loader2 size={16} className="animate-spin" /> Reading {chain.name}…</div></Shell>;
  }
  if (q.isError) {
    return (
      <Shell>
        {q.error instanceof AgentNotFoundError
          ? <Notice title={`No agent #${agentId.toString()} on ${chain.name}`} body="Check the link or the chain. Nothing was invented for this id." />
          : <Notice title="Could not read the chain" body={`${chain.name} did not answer. Try again in a moment. No numbers are shown rather than wrong ones.`} />}
      </Shell>
    );
  }
  if (!data || !work) return <Shell><Notice title="Nothing to show" body="No data was returned." /></Shell>;

  if (testAgent) {
    return <Shell><Notice title="Test agent" body="This is an internal test agent. It is not shown in public views." /></Shell>;
  }

  const url = passportUrl(chain.chainId, agentId);
  return (
    <Shell>
      <HeaderCard chain={chain} data={data} nowSec={nowSec} />
      <ProfileCard loading={profile.isLoading} profile={profile.data} rawUri={data.snapshot.profileURI} />
      <OwnershipCard chain={chain} agentId={agentId} owner={data.snapshot.owner} origin={profile.data?.status === "ok" ? domainToCheck(profile.data.data) : null} />
      <div className="rounded-2xl p-4" style={box}>
        <PassportQr url={url} label={`${agentName(data.snapshot.name)}-${chain.chainId}-${agentId.toString()}`} />
        <p className="mt-2 text-center text-[11px]" style={{ color: T.subtle }}>Scan to open this live passport. The code holds only the link.</p>
      </div>
      <VerifiedWorkCard chain={chain} data={data} work={work} evidence={evidence ?? undefined} signals={signals ?? undefined} funders={funderSignals} />
      <ConcentrationCard c={concentration} />
      <ExcludedCard work={work} />
      <StreamsCard chain={chain} work={work} complete={data.complete} ctx={receiptContext(chain, data, evidence ?? undefined)} readAtBlock={data.blockNumber} valid8={valid8Streams} />
      <RegistryCard chain={chain} snapshot={data.snapshot} query={registry} />
      <HealthCard owner={data.snapshot.owner} payout={data.snapshot.payout} profile={profile.data} onChecked={addCheck} />
      <AevumCard wallet={data.snapshot.owner} />
      <Valid8Card chain={chain} agentId={agentId} owner={data.snapshot.owner} payout={data.snapshot.payout} />
      <SharePanel chain={chain} data={data} rows={work.rows} />
      <PreRegCard loading={hist.isLoading} history={hist.data} />
      <VerifyCard chain={chain} data={data} />
    </Shell>
  );
}
