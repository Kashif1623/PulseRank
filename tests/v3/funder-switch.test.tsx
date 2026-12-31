import { beforeEach, describe, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { installWagmiMock, wagmiState } from "../helpers/wagmi-mock";
import { resetSelection } from "../../src/v3/selection";
installWagmiMock();
mock.module("connectkit", () => ({ ConnectKitButton: () => <button>Connect wallet</button> }));

const { FunderVersionSwitch, VersionBadge, VERSION_TEXT } = await import("../../src/FunderVersionSwitch");
const { V3FunderPanel } = await import("../../src/v3/V3FunderPanel");

beforeEach(() => { resetSelection(); wagmiState.account = { isConnected: false }; wagmiState.balance = 25_000_000n; });

describe("which version am I on", () => {
  test("the V2.3 badge says live on Arc Mainnet with real USDC", () => {
    const out = renderToStaticMarkup(<VersionBadge version="v2" />);
    expect(out).toContain("You are on V2.3");
    expect(out).toContain("Live on Arc Mainnet. Real USDC.");
    expect(out).toContain('data-version="v2"');
  });
  test("the V3 badge says test networks only, no real money", () => {
    const out = renderToStaticMarkup(<VersionBadge version="v3" />);
    expect(out).toContain("You are on V3");
    expect(out).toContain("Test networks only. Test USDC, no real money.");
    expect(out).toContain('data-version="v3"');
    expect(VERSION_TEXT.v2.title).not.toBe(VERSION_TEXT.v3.title);
  });
});

describe("the Funder screen starts on V2.3", () => {
  test("the V2.3 panel is rendered as given, with the V2.3 badge and a V3 tab; the V3 panel is not mounted", () => {
    const out = renderToStaticMarkup(<FunderVersionSwitch v2={<div id="v2-panel">Create a Stream</div>} />);
    expect(out).toContain('id="v2-panel"');
    expect(out).toContain("You are on V2.3");
    expect(out).toContain("V2.3 · Arc Mainnet");
    expect(out).toContain("V3 · Test networks");
    expect(out).not.toContain("Create a V3 stream");
    expect(out).toContain('aria-selected="true"');
  });
});

describe("the V3 panel", () => {
  test("lists exactly the two test networks and says it is keyed by the V3 agent ID", () => {
    wagmiState.account = { isConnected: true, address: "0x7BfEAfC7857C3b678F0beC15f9D25c26D4c08BA5", chainId: 84532 };
    const out = renderToStaticMarkup(<V3FunderPanel />);
    expect(out).toContain("Create a V3 stream");
    expect(out).toContain("Base Sepolia");
    expect(out).toContain("Arc Testnet");
    expect(out).not.toContain("Arc Mainnet");
    expect(out).toContain("V3 agent ID or owner address");
    expect(out).toContain("Propose V3 stream");
    expect(out).toContain("Your V3 streams on Base Sepolia");
  });
  test("without a wallet it asks to connect and shows no stream list", () => {
    const out = renderToStaticMarkup(<V3FunderPanel />);
    expect(out).toContain("Connect your wallet to propose a V3 test stream.");
    expect(out).not.toContain("Your V3 streams on");
  });
});
