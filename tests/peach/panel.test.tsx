import { beforeEach, describe, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

// The panel talks to wagmi and react-query; both are replaced so it can be rendered on its own.
let account: { address?: string; chainId?: number; isConnected: boolean } = { isConnected: false };
mock.module("wagmi", () => ({
  useAccount: () => account,
  useSwitchChain: () => ({ switchChain: () => undefined }),
  useReadContract: () => ({ data: 25_000_000n }),
  usePublicClient: () => undefined,
  useSendTransaction: () => ({ sendTransactionAsync: async () => "0x" }),
}));
mock.module("@tanstack/react-query", () => ({ useQueryClient: () => ({ invalidateQueries: () => undefined }) }));

const { PeachSwapPanel } = await import("../../src/peach/PeachSwapPanel");
const html = () => renderToStaticMarkup(<PeachSwapPanel />);

beforeEach(() => { account = { isConnected: false }; });

describe("Swap EURC to USDC via Peach", () => {
  test("shows nothing when no wallet is connected", () => {
    expect(html()).toBe("");
  });

  test("on a test network it says plainly that Peach is Arc Mainnet only", () => {
    account = { isConnected: true, address: "0x7BfEAfC7857C3b678F0beC15f9D25c26D4c08BA5", chainId: 5042002 };
    const out = html();
    expect(out).toContain("Swap EURC to USDC via Peach");
    expect(out).toContain("Arc Mainnet (chain 5042) only");
    expect(out).toContain("Test networks have no Peach liquidity");
  });

  test("on Arc Mainnet the panel is offered without the testnet warning", () => {
    account = { isConnected: true, address: "0x7BfEAfC7857C3b678F0beC15f9D25c26D4c08BA5", chainId: 5042 };
    const out = html();
    expect(out).toContain("Swap EURC to USDC via Peach");
    expect(out).not.toContain("Test networks have no Peach liquidity");
  });

  test("nothing in the panel talks about unlimited approvals", () => {
    account = { isConnected: true, address: "0x7BfEAfC7857C3b678F0beC15f9D25c26D4c08BA5", chainId: 5042 };
    expect(html().toLowerCase()).not.toContain("unlimited approval");
  });
});
