import { ExternalLink, Loader2, ShieldCheck } from "lucide-react";
import { addressLink, txLink } from "./proofLinks";
import { T, box } from "./style";
import type { PassportChain } from "./config";
import type { PassportSnapshot } from "./read";
import type { RegistryHistory } from "./registryHistory";
import { summariseRegistry } from "./registryHistory";
import type { AgentProfile } from "./metadataFetch";
import { ENDPOINT_KEYS } from "./metadata";

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const when = (sec: number) => (sec > 0 ? new Date(sec * 1000).toISOString().slice(0, 16).replace("T", " ") + " UTC" : "time unknown");

function Link({ href, children }: { href: string; children: React.ReactNode }) {
  return <a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-0.5 underline" style={{ color: T.accent }}>{children} <ExternalLink size={10} /></a>;
}
function Chip({ children, tone = "muted" }: { children: React.ReactNode; tone?: "good" | "bad" | "warn" | "muted" }) {
  const c = tone === "good" ? [T.green, "rgba(22,163,74,0.12)"] : tone === "bad" ? [T.red, "rgba(220,38,38,0.10)"] : tone === "warn" ? [T.amber, "rgba(180,83,9,0.10)"] : [T.subtle, "rgba(15,23,42,0.06)"];
  return <span className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium" style={{ color: c[0], background: c[1] }}>{children}</span>;
}
function Card({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="rounded-2xl p-4 space-y-3" style={box}>
      <div><h2 className="text-sm font-semibold" style={{ color: T.ink }}>{title}</h2>{hint && <p className="mt-0.5 text-[11px]" style={{ color: T.subtle }}>{hint}</p>}</div>
      {children}
    </section>
  );
}

/** ACTIVE or DEACTIVATED, from the registry's `active` flag (not from anything the agent wrote). */
export function StatusBadge({ active }: { active: boolean }) {
  return active
    ? <Chip tone="good"><ShieldCheck size={10} /> ACTIVE</Chip>
    : <Chip tone="bad">DEACTIVATED</Chip>;
}

const STATUS_TEXT = { registered: "Registered", deactivated: "Deactivated by the owner", reactivated: "Reactivated by the owner" } as const;

export function RegistryCard({ chain, snapshot, query }: {
  chain: PassportChain; snapshot: PassportSnapshot; query: { isLoading: boolean; data: RegistryHistory | undefined };
}) {
  const hist = query.data;
  const s = hist ? summariseRegistry(hist.events) : null;
  return (
    <Card title="Registry record" hint="What the registry contract recorded about this agent. Read from its own events; each line links to its transaction.">
      <dl className="grid grid-cols-[auto,1fr] gap-x-3 gap-y-1 text-xs" style={{ color: T.muted }}>
        <dt style={{ color: T.subtle }}>Status now</dt><dd><StatusBadge active={snapshot.active} /></dd>
        <dt style={{ color: T.subtle }}>Payout wallet</dt>
        <dd><Link href={addressLink(chain.chainId, snapshot.payout)}>{short(snapshot.payout)}</Link>{snapshot.payout.toLowerCase() === snapshot.owner.toLowerCase() && <span style={{ color: T.subtle }}> (same as owner)</span>}</dd>
      </dl>
      {query.isLoading && <p className="flex items-center gap-1 text-xs" style={{ color: T.subtle }}><Loader2 size={12} className="animate-spin" /> Reading the registry history…</p>}
      {hist?.unavailable && <p className="text-[11px]" style={{ color: T.amber }}>The history could not be read right now ({hist.unavailable}). The status and payout wallet above are read straight from the contract.</p>}
      {hist && !hist.complete && !hist.unavailable && <p className="text-[11px]" style={{ color: T.amber }}>Older events were not read, so this list may be missing early entries.</p>}
      {s && (
        <>
          {s.pendingPayout && (
            <p className="rounded-lg p-2 text-xs" style={{ background: "rgba(180,83,9,0.08)", color: T.amber }}>
              Payout change pending: <Link href={addressLink(chain.chainId, s.pendingPayout.payout)}>{short(s.pendingPayout.payout)}</Link> can take over from {when(s.pendingPayout.effectiveAt)}.{" "}
              <Link href={txLink(chain.chainId, s.pendingPayout.txHash)}>proposal tx</Link>
            </p>
          )}
          <div>
            <h3 className="text-[11px] font-semibold uppercase tracking-wide" style={{ color: T.subtle }}>Status history</h3>
            <ul className="mt-1 space-y-1 text-xs" style={{ color: T.muted }}>
              {s.status.map((r) => <li key={r.txHash} className="flex justify-between gap-2"><span>{STATUS_TEXT[r.kind]}</span><span className="shrink-0">{when(r.timestamp)} · <Link href={txLink(chain.chainId, r.txHash)}>tx</Link></span></li>)}
              {s.status.length === 0 && <li style={{ color: T.subtle }}>No status event was read.</li>}
            </ul>
          </div>
          <div>
            <h3 className="text-[11px] font-semibold uppercase tracking-wide" style={{ color: T.subtle }}>Payout wallet changes</h3>
            <ul className="mt-1 space-y-1 text-xs" style={{ color: T.muted }}>
              {s.payouts.map((p) => (
                <li key={p.txHash + p.kind} className="flex justify-between gap-2">
                  <span>{p.kind === "proposed" ? "Proposed" : "Took effect"}: <Link href={addressLink(chain.chainId, p.payout)}>{short(p.payout)}</Link></span>
                  <span className="shrink-0">{when(p.timestamp)} · <Link href={txLink(chain.chainId, p.txHash)}>tx</Link></span>
                </li>
              ))}
              {s.payouts.length === 0 && <li style={{ color: T.subtle }}>The payout wallet has not been changed since registration.</li>}
            </ul>
          </div>
          <div>
            <h3 className="text-[11px] font-semibold uppercase tracking-wide" style={{ color: T.subtle }}>Linked IDs and proof links <Chip tone="warn">self-declared</Chip></h3>
            <p className="mt-0.5 text-[11px]" style={{ color: T.subtle }}>The owner chose these. A value is a clickable link only when it is https or ipfs; anything else is shown as plain text.</p>
            <ul className="mt-1 space-y-1.5 text-xs" style={{ color: T.muted }}>
              {s.linkedIds.map((l) => (
                <li key={l.txHash + l.label} className="rounded-lg p-2" style={{ background: "rgba(255,255,255,0.7)", border: `1px solid ${T.border}` }}>
                  <div className="flex flex-wrap items-center gap-1.5"><span className="font-medium" style={{ color: T.ink }}>{l.label}</span>{l.isErc8004 && <Chip tone="muted">ERC-8004</Chip>}<span className="ml-auto" style={{ color: T.subtle }}>{when(l.timestamp)} · <Link href={txLink(chain.chainId, l.txHash)}>tx</Link></span></div>
                  <p className="mt-0.5 break-all">{l.href ? <Link href={l.href}>{l.value}</Link> : <span className="font-mono text-[11px]">{l.value}</span>}</p>
                </li>
              ))}
              {s.linkedIds.length === 0 && <li style={{ color: T.subtle }}>No linked IDs.</li>}
            </ul>
          </div>
        </>
      )}
    </Card>
  );
}

const ENDPOINT_LABEL: Record<(typeof ENDPOINT_KEYS)[number], string> = { a2a: "A2A", mcp: "MCP", health: "Health check", website: "Website", docs: "Docs", repo: "Repository" };

export function ProfileCard({ loading, profile, rawUri }: { loading: boolean; profile: AgentProfile | undefined; rawUri: string }) {
  return (
    <Card title="Agent profile" hint="Written by the agent itself. It says what the agent claims to do; it is not part of the verified work above.">
      {loading && <p className="flex items-center gap-1 text-xs" style={{ color: T.subtle }}><Loader2 size={12} className="animate-spin" /> Reading the profile file…</p>}
      {profile?.status === "none" && <p className="text-xs" style={{ color: T.subtle }}>This agent has not published a profile file.</p>}
      {profile?.status === "error" && (
        <div className="space-y-1 text-xs" style={{ color: T.muted }}>
          <p><Chip tone="warn">self-declared</Chip> The profile could not be used: {profile.reason}</p>
          {rawUri && <p className="break-all font-mono text-[11px]" style={{ color: T.subtle }}>{rawUri.slice(0, 200)}</p>}
        </div>
      )}
      {profile?.status === "ok" && (
        <div className="space-y-2 text-xs" style={{ color: T.muted }}>
          <div className="flex flex-wrap items-center gap-1.5">
            {profile.domain.state === "verified"
              ? <Chip tone="good"><ShieldCheck size={10} /> Website vouches for this agent</Chip>
              : <Chip tone="warn">self-declared</Chip>}
            {profile.integrity === "match" && <Chip tone="good">File matches the hash on chain</Chip>}
            {profile.integrity === "mismatch" && <Chip tone="bad">File changed since it was registered</Chip>}
            {profile.domain.state === "no-file" && <Chip tone="muted">No vouch file found</Chip>}
            {profile.domain.state === "mismatch" && <Chip tone="warn">Website file does not list this agent</Chip>}
            {profile.domain.state === "invalid" && <Chip tone="warn">Website file is not valid</Chip>}
            {profile.domain.state === "no-file" && <p className="text-[11px]" style={{ color: T.subtle }}>The agent's website does not host a <span className="font-mono">/.well-known/pulserank.json</span> yet. That is common and not a warning: the profile above is simply the agent's own word.</p>}
          {profile.domain.state === "unreachable" && <Chip tone="muted">Website not checked</Chip>}
          </div>
          {profile.domain.state === "verified" && <p className="text-[11px]" style={{ color: T.subtle }}>The agent's own site lists this agent in <span className="font-mono">/.well-known/pulserank.json</span>. That backs who wrote the profile, not the work.</p>}
          {profile.domain.state === "unreachable" && <p className="text-[11px]" style={{ color: T.subtle }}>The site could not be read from a browser (it may not allow it). That proves nothing either way.</p>}
          {profile.data.name && <p className="font-medium" style={{ color: T.ink }}>{profile.data.name}{profile.data.version && <span className="font-normal" style={{ color: T.subtle }}> · v{profile.data.version}</span>}</p>}
          {profile.data.description && <p>{profile.data.description}</p>}
          {(profile.data.categories.length > 0 || profile.data.tags.length > 0) && (
            <div className="flex flex-wrap gap-1">{profile.data.categories.map((c) => <Chip key={c} tone="muted">{c}</Chip>)}{profile.data.tags.map((t) => <Chip key={t} tone="muted">#{t}</Chip>)}</div>
          )}
          {ENDPOINT_KEYS.some((k) => profile.data.endpoints[k]) && (
            <ul className="space-y-0.5">
              {ENDPOINT_KEYS.filter((k) => profile.data.endpoints[k]).map((k) => (
                <li key={k} className="flex gap-2"><span className="w-20 shrink-0" style={{ color: T.subtle }}>{ENDPOINT_LABEL[k]}</span><span className="break-all"><Link href={profile.data.endpoints[k] as string}>{(profile.data.endpoints[k] as string).replace(/^https:\/\//, "")}</Link></span></li>
              ))}
            </ul>
          )}
          {profile.warnings.length > 0 && <p className="text-[11px]" style={{ color: T.amber }}>Ignored in the file: {profile.warnings.slice(0, 4).join("; ")}.</p>}
        </div>
      )}
    </Card>
  );
}
