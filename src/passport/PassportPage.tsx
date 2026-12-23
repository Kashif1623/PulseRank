import { useMemo, useState } from "react";
import { ArrowLeft, Loader2 } from "lucide-react";
import { PASSPORT_CHAINS, PASSPORT_PENDING_CHAINS, passportChain } from "./config";
import { computeVerifiedWork } from "./compute";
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

  const url = passportUrl(chain.chainId, agentId);
  return (
    <Shell>
      <HeaderCard chain={chain} data={data} nowSec={nowSec} />
      <ProfileCard loading={profile.isLoading} profile={profile.data} rawUri={data.snapshot.profileURI} />
      <div className="rounded-2xl p-4" style={box}>
        <PassportQr url={url} label={`${agentName(data.snapshot.name)}-${chain.chainId}-${agentId.toString()}`} />
        <p className="mt-2 text-center text-[11px]" style={{ color: T.subtle }}>Scan to open this live passport. The code holds only the link.</p>
      </div>
      <VerifiedWorkCard chain={chain} data={data} work={work} />
      <ExcludedCard work={work} />
      <StreamsCard chain={chain} work={work} complete={data.complete} ctx={receiptContext(chain, data)} readAtBlock={data.blockNumber} />
      <RegistryCard chain={chain} snapshot={data.snapshot} query={registry} />
      <SharePanel chain={chain} data={data} rows={work.rows} />
      <PreRegCard loading={hist.isLoading} history={hist.data} />
      <VerifyCard chain={chain} data={data} />
    </Shell>
  );
}
