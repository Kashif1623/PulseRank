import { beforeEach, describe, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { installWagmiMock, wagmiState } from "../helpers/wagmi-mock";
installWagmiMock();
mock.module("connectkit", () => ({ ConnectKitButton: () => <button>Connect wallet</button> }));

const { AgentSideView, V3AgentPanel } = await import("../../src/v3/V3AgentPanel");
const { AgentVersionSwitch } = await import("../../src/AgentVersionSwitch");
const { claimState } = await import("../../src/v3/agent");
const { V3_STATUS } = await import("../../src/v3/write");
const { v3Deployment } = await import("../../src/v3/deployments");
import type { AgentSideViewProps } from "../../src/v3/V3AgentPanel";
import type { V3Stream } from "../../src/v3/write";
import { resetSelection } from "../../src/v3/selection";

const d = v3Deployment(5042002)!;
const NOW = 1_800_000_000;
const AGENT_WALLET = "0x00000000000000000000000000000000000000a1";
const FUNDER = "0x00000000000000000000000000000000000000f1";
const nameHex = `0x${Buffer.from("phonetest").toString("hex").padEnd(64, "0")}` as `0x${string}`;
const fmt = (v: bigint) => (Number(v) / 1e6).toFixed(6);

// MOCK data in the shapes the hooks return; no wallet and no chain are involved.
const stream = (over: Partial<V3Stream> = {}): V3Stream => ({
  id: 5n, funder: FUNDER, agentId: 2n, payout: AGENT_WALLET, totalAmount: 1_000_000n, durationSecs: 720n, mode: 1, status: V3_STATUS.Active,
  startTime: BigInt(NOW - 100), lastHeartbeat: BigInt(NOW - 100), earnedAmount: 0n, pausedAt: 0n, pausedDuration: 0n, livenessTotal: 1_000_000n,
  ratePerSecX18: 0n, heartbeatInterval: 300n, gracePeriod: 600n, ...over,
});
const view = (over: Partial<AgentSideViewProps> = {}): AgentSideViewProps => ({
  d, nowSec: NOW, account: AGENT_WALLET, manual: "", onManual: () => undefined, ownedIds: [2n], ownedLoading: false, agentId: 2n,
  auth: { agent: { name: nameHex, owner: AGENT_WALLET, payout: AGENT_WALLET, profileURI: "", profileHash: nameHex, minDailyRate: 0n, registeredAt: 1n, active: true }, loading: false, missing: false, isParty: true, isOwner: true, payout: AGENT_WALLET },
  rowsLoading: false, rowsError: false, rows: { rows: [], complete: true, total: 1n }, streams: [stream()],
  claim: claimState({ account: AGENT_WALLET, payout: AGENT_WALLET, pendingConnected: 0n, pendingPayout: 0n, fmt }), pending: null, onTx: () => undefined, ...over,
});
const html = (over: Partial<AgentSideViewProps> = {}) => { wagmiState.account = { isConnected: true, address: over.account ?? AGENT_WALLET, chainId: 5042002 }; return renderToStaticMarkup(<AgentSideView {...view(over)} />); };
const enabled = (out: string, label: string) => out.includes(`aria-label="${label}"`);
const disabledWith = (out: string, label: string) => out.includes(`aria-label="${label} (unavailable:`);

beforeEach(() => { resetSelection(); wagmiState.account = { isConnected: false }; });

describe("agent screen: the owner's view", () => {
  test("names the agent, its owner and payout address, and says the wallet is the owner", () => {
    const out = html();
    expect(out).toContain("Agent #2");
    expect(out).toContain("phonetest");
    expect(out).toContain("You are this agent&#x27;s owner. You can act on its streams.");
    expect(out).toContain("Payout address 0x0000…00a1");
  });
  test("the heartbeat window shows the interval, the grace time, the next time and the countdown", () => {
    const out = html();
    expect(out).toContain("Next heartbeat in 3m 20s");
    expect(out).toContain("Heartbeat every 5m 00s, then 10m 00s of grace.");
    expect(out).toContain("Timeout comes 13m 20s from now.");
    expect(out).toContain("Last heartbeat 1m 40s ago.");
    expect(out).toContain("Heartbeat window");
  });
  test("too early: Send heartbeat is off and the reason is printed on screen, not only in a tooltip", () => {
    const out = html();
    expect(disabledWith(out, "Send heartbeat")).toBe(true);
    expect(out).toContain("Too early. The next heartbeat is allowed in 3m 20s.");
    expect(out).toContain("Not timed out yet.");
    expect(enabled(out, "Settle")).toBe(true);
    expect(enabled(out, "End early (reclaim)")).toBe(true);
  });
  test("heartbeat due: the button is on and the window says to send within the grace", () => {
    const out = html({ nowSec: NOW + 250 });
    expect(enabled(out, "Send heartbeat")).toBe(true);
    expect(out).toContain("Heartbeat due now");
    expect(out).toContain("Send one within");
  });
  test("timed out: Reclaim timed out is on and a heartbeat is still allowed as a rescue", () => {
    const out = html({ nowSec: NOW + 850, streams: [stream({ durationSecs: 3600n })] });
    expect(out).toContain("Timed out 50s ago");
    expect(enabled(out, "Reclaim timed out")).toBe(true);
    expect(enabled(out, "Send heartbeat")).toBe(true);
  });
  test("a proposed stream offers Accept and says the agent must accept first", () => {
    const out = html({ streams: [stream({ status: V3_STATUS.Proposed, startTime: 0n, lastHeartbeat: 0n })] });
    expect(enabled(out, "Accept")).toBe(true);
    expect(out).toContain("Waiting for you to accept");
    expect(disabledWith(out, "Send heartbeat")).toBe(true);
    expect(out).toContain("Accept the stream first.");
  });
  test("the heartbeat note field and the end-early explanation are shown", () => {
    const out = html();
    expect(out).toContain("Heartbeat note (optional, only its hash goes onchain)");
    expect(out).toContain("End early stops the stream now");
  });
});

describe("agent screen: not the agent", () => {
  test("a wallet that is neither owner nor operator can look but every agent action is off, with reasons", () => {
    const out = html({ account: "0x00000000000000000000000000000000000000f9", auth: { ...view().auth, isParty: false, isOwner: false } });
    expect(out).toContain("not the owner or an operator of this agent");
    expect(disabledWith(out, "Accept")).toBe(true);           // the stream is already Active
    expect(out).toContain("Already accepted.");
    expect(out).toContain("Only the agent&#x27;s owner or operator can send heartbeats.");
    expect(disabledWith(out, "End early (reclaim)")).toBe(true);
  });
  test("an operator is told so", () => {
    expect(html({ auth: { ...view().auth, isOwner: false, isParty: true } })).toContain("You are an operator of this agent.");
  });
});

describe("agent screen: payout and states", () => {
  test("claim is on when the connected wallet has a payout credited", () => {
    const out = html({ claim: claimState({ account: AGENT_WALLET, payout: AGENT_WALLET, pendingConnected: 437_499n, pendingPayout: 437_499n, fmt }) });
    expect(out).toContain("Claimable by this wallet: <b>0.437499 USDC</b>");
    expect(enabled(out, "Claim payout")).toBe(true);
    expect(out).toContain("Claiming is a pull");
  });
  test("USDC waiting at another payout address: claim is off and says which wallet must claim", () => {
    const out = html({ account: FUNDER, claim: claimState({ account: FUNDER, payout: AGENT_WALLET, pendingConnected: 0n, pendingPayout: 2_000_000n, fmt }) });
    expect(disabledWith(out, "Claim payout")).toBe(true);
    expect(out).toContain("Waiting at the payout address: <b>2 USDC</b>");
    expect(out).toContain("Connect that wallet to claim.");
  });
  test("no agent owned: says so and points at the registration form above", () => {
    const out = html({ ownedIds: [], agentId: null });
    expect(out).toContain("owns no V3 agent on Arc Testnet");
    expect(out).toContain("Register one above, or enter an agent ID to look at one.");
    expect(out).toContain("Register a new V3 agent on Arc Testnet");
  });
  test("loading, missing and unreadable states are honest", () => {
    expect(html({ auth: { ...view().auth, loading: true, agent: undefined } })).toContain("Reading agent #2");
    expect(html({ auth: { ...view().auth, missing: true, agent: undefined } })).toContain("No V3 agent #2 on Arc Testnet.");
    expect(html({ rowsLoading: true, streams: [] })).toContain("Reading streams from Arc Testnet");
    expect(html({ rowsError: true, rows: undefined, streams: [] })).toContain("Could not read this agent&#x27;s streams");
  });
  test("no open streams, and a partial read is flagged", () => {
    expect(html({ streams: [], rows: { rows: [], complete: true, total: 3n } })).toContain("No open streams for this agent. 3 streams in total.");
    expect(html({ streams: [], rows: { rows: new Array(200).fill(0).map((_, i) => ({ streamId: BigInt(i + 1), status: 3, totalAmount: 1_000_000n, agentEarnedNow: 0n })) as never, complete: false, total: 900n } })).toContain("Only the newest 200 of 900 streams were read");
  });
});

describe("the Agent tab starts on V2.3 and offers V3", () => {
  test("V2.3 panel and badge by default; the V3 panel is not mounted", () => {
    const out = renderToStaticMarkup(<AgentVersionSwitch v2={<div id="v2-agent">Agent dashboard</div>} />);
    expect(out).toContain('id="v2-agent"');
    expect(out).toContain("You are on V2.3");
    expect(out).toContain("V3 · Test networks");
    expect(out).not.toContain("Your V3 agent");
  });
  test("the V3 panel without a wallet asks to connect and names both test networks", () => {
    wagmiState.account = { isConnected: false };
    const out = renderToStaticMarkup(<V3AgentPanel />);
    expect(out).toContain("Your V3 agent");
    expect(out).toContain("Connect your wallet to manage a V3 agent.");
    expect(out).toContain("Base Sepolia");
    expect(out).toContain("Arc Testnet");
    expect(out).not.toContain("Arc Mainnet");
  });
});

describe("a network without the passport reader", () => {
  test("says so instead of claiming the agent has no streams", () => {
    const out = html({ d: { ...d, passportViews: undefined }, streams: [] });
    expect(out).toContain("The agent stream reader is not deployed on Arc Testnet");
    expect(out).not.toContain("No open streams for this agent.");
  });
});
