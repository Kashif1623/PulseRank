import { beforeEach, describe, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { installWagmiMock, wagmiState } from "../helpers/wagmi-mock";
installWagmiMock();
mock.module("connectkit", () => ({ ConnectKitButton: () => <button>Connect wallet</button> }));

const { V3RegisterCard } = await import("../../src/v3/V3RegisterCard");
const { V3ClaimCard } = await import("../../src/v3/V3ClaimCard");
const { V3StreamList } = await import("../../src/v3/V3StreamList");
const { V3FunderPanel } = await import("../../src/v3/V3FunderPanel");
const { ScannedCardV3 } = await import("../../src/v3/ScannedCardV3");
const { funderActions, V3_STATUS } = await import("../../src/v3/write");
const { v3Deployment } = await import("../../src/v3/deployments");
import type { V3Stream } from "../../src/v3/write";
import { resetSelection } from "../../src/v3/selection";

const d = v3Deployment(5042002)!;
const ME = "0x00000000000000000000000000000000000000f1";
const AGENT = "0x00000000000000000000000000000000000000a1";
const NOW = 1_800_000_000;
const connect = (address = ME) => { wagmiState.account = { isConnected: true, address, chainId: 5042002 }; };

const stream = (over: Partial<V3Stream> = {}): V3Stream => ({
  id: 9n, funder: ME, agentId: 2n, payout: AGENT, totalAmount: 1_000_000n, durationSecs: 720n, mode: 1, status: V3_STATUS.Proposed,
  startTime: 0n, lastHeartbeat: 0n, earnedAmount: 0n, pausedAt: 0n, pausedDuration: 0n, livenessTotal: 1_000_000n, ratePerSecX18: 0n, heartbeatInterval: 300n, gracePeriod: 600n, ...over,
});
// getStream's decoded shape (what the list reads), built from the same fixture.
const raw = (s: V3Stream) => ({ ...s, milestoneTotal: 0n, agentBond: 0n, livenessBps: 10_000, taskId: 0n });

beforeEach(() => { resetSelection(); wagmiState.account = { isConnected: false }; wagmiState.contracts = undefined; wagmiState.balance = 25_000_000n; wagmiState.read = undefined; });

describe("cancel proposal (funder side rules)", () => {
  const as = (s: V3Stream, account: string | undefined) => funderActions(s, { account, nowSec: NOW });
  test("the funder can cancel a Proposed stream the agent never accepted", () => {
    expect(as(stream(), ME).cancel).toEqual({ allowed: true, reason: null });
  });
  test("nobody else can; the reason says so", () => {
    expect(as(stream(), AGENT).cancel).toEqual({ allowed: false, reason: "Only the funder can cancel a proposal." });
    expect(as(stream(), undefined).cancel.allowed).toBe(false);
  });
  test("once the agent accepted, cancel is closed and says what to do instead", () => {
    const a = as(stream({ status: V3_STATUS.Active, startTime: BigInt(NOW - 10) }), ME);
    expect(a.cancel).toEqual({ allowed: false, reason: "The agent already accepted. Settle or end the stream instead." });
    expect(as(stream({ status: V3_STATUS.Paused }), ME).cancel.allowed).toBe(false);
  });
  test("closed streams cannot be cancelled", () => {
    for (const status of [V3_STATUS.Completed, V3_STATUS.Reclaimed, V3_STATUS.Cancelled]) expect(as(stream({ status }), ME).cancel).toEqual({ allowed: false, reason: "This stream is already closed." });
  });
  test("adding cancel changed nothing else: a Proposed stream still cannot be paused, resumed or settled", () => {
    const a = as(stream(), ME);
    expect([a.pause.allowed, a.unpause.allowed, a.settle.allowed]).toEqual([false, false, false]);
    expect(a.settle.reason).toBe("The agent has not accepted yet.");
  });
});

describe("the funder's list shows Cancel proposal and why", () => {
  test("a Proposed stream has an enabled Cancel proposal button and the hint about refunds", () => {
    connect(); wagmiState.contracts = [{ status: "success", result: raw(stream()) }];
    const out = renderToStaticMarkup(<V3StreamList d={d} />);
    expect(out).toContain("V3 stream #");
    expect(out).toContain('aria-label="Cancel proposal"');
    expect(out).toContain("If it never does, cancel the proposal, then claim your refund below.");
  });
  test("an Active stream shows Cancel proposal off, with the reason printed", () => {
    connect(); wagmiState.contracts = [{ status: "success", result: raw(stream({ status: V3_STATUS.Active, startTime: BigInt(Math.floor(Date.now() / 1000) - 10) })) }];
    const out = renderToStaticMarkup(<V3StreamList d={d} />);
    expect(out).toContain('aria-label="Cancel proposal (unavailable: The agent already accepted. Settle or end the stream instead.)"');
    expect(out).toContain("Cancel proposal:</span> The agent already accepted.");
  });
});

describe("refund claim card in the Funder tab", () => {
  test("shows what is waiting and an enabled button when there is something", () => {
    connect(); wagmiState.balance = 1_000_000n;
    const out = renderToStaticMarkup(<V3ClaimCard d={d} />);
    expect(out).toContain("Refunds waiting on Arc Testnet");
    expect(out).toContain("Claimable by this wallet: <b>1 USDC</b>");
    expect(out).toContain('aria-label="Claim refund"');
    expect(out).toContain("stays in the contract until you claim it");
  });
  test("with nothing waiting the button is off and says why", () => {
    connect(); wagmiState.balance = 0n;
    const out = renderToStaticMarkup(<V3ClaimCard d={d} />);
    expect(out).toContain('aria-label="Claim refund (unavailable: Nothing to claim yet.');
  });
  test("no wallet, no card", () => {
    expect(renderToStaticMarkup(<V3ClaimCard d={d} />)).toBe("");
  });
  test("the V3 Funder panel carries the claim card and the list", () => {
    connect();
    const out = renderToStaticMarkup(<V3FunderPanel />);
    expect(out).toContain("Refunds waiting on Base Sepolia");
    expect(out).toContain("Your V3 streams on Base Sepolia");
  });
});

describe("registration form", () => {
  test("has every field: name, profile, minimum daily rate, payout and operator, on the right network", () => {
    connect();
    const out = renderToStaticMarkup(<V3RegisterCard d={d} defaultOpen />);
    expect(out).toContain("Register a new V3 agent on Arc Testnet");
    for (const label of ["Name", "Profile link (optional)", "Minimum daily rate (USDC)", "Payout address (optional)", "Operator (optional)"]) expect(out).toContain(label);
    expect(out).toContain("Leave blank to be paid to this wallet");
    expect(out).toContain("An operator needs a second confirmation after registration.");
    expect(out).toContain("it gets a new ID on Arc Testnet");
  });
  test("the button is off until the form is valid", () => {
    connect();
    const out = renderToStaticMarkup(<V3RegisterCard d={d} defaultOpen />);
    expect(out).toMatch(/<button type="submit" disabled=""[^>]*>Register agent<\/button>/);
  });
});

describe("a scanned V3 card", () => {
  const card = { chainId: 5042002, owner: AGENT, name: "phone-test-1", profileURI: "", profileHash: `0x${"00".repeat(32)}`, minDailyRate: "0", payout: AGENT, operator: "0x0000000000000000000000000000000000000000", expiry: "4102444800", nonce: `0x${"ab".repeat(32)}` } as const;
  test("shows the V3 badge, the network and every field it would register", () => {
    connect();
    wagmiState.read = (a) => (a.functionName === "agentIdByName" ? 0n : undefined);   // the name is free
    const out = renderToStaticMarkup(<ScannedCardV3 signed={{ card: { ...card }, signature: "0x12" }} />);
    expect(out).toContain("You are on V3");
    expect(out).toContain("Scanned V3 Agent Card");
    expect(out).toContain("Arc Testnet");
    expect(out).toContain("phone-test-1");
    expect(out).toContain("Payout address");
    expect(out).toContain("Operator");
    expect(out).toContain("None");
  });
  test("until the signature is checked there is nothing to submit, even if the name is already taken", () => {
    // The signature check is asynchronous, so the static render only proves the card still shows nothing to submit
    // while the signature is unchecked.
    connect();
    wagmiState.read = (a) => (a.functionName === "agentIdByName" ? 7n : a.functionName === "getAgent" ? { owner: "0x00000000000000000000000000000000000000b2" } : undefined);
    const out = renderToStaticMarkup(<ScannedCardV3 signed={{ card: { ...card }, signature: "0x12" }} />);
    expect(out).toContain("Checking signature…");
    expect(out).not.toContain("Register this agent");
  });
  test("a card for a network the app does not support is refused with a clear message", () => {
    const out = renderToStaticMarkup(<ScannedCardV3 signed={{ card: { ...card, chainId: 8453 }, signature: "0x12" }} />);
    expect(out).toContain("This V3 card is for chain 8453, which this app does not support.");
    expect(out).not.toContain("Register this agent");
  });
});
