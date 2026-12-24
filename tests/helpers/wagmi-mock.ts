import { mock } from "bun:test";

// mock.module is global to the whole test run, so every test file that needs wagmi installs this ONE shape, driven by
// shared state, instead of its own. (Two different mocks of the same module break whichever file loads second.)
export const wagmiState: { account: { address?: string; chainId?: number; isConnected: boolean }; balance: bigint | undefined; contracts: unknown } = {
  account: { isConnected: false }, balance: 25_000_000n, contracts: undefined,
};

export function installWagmiMock(): void {
  mock.module("wagmi", () => ({
    useAccount: () => wagmiState.account,
    useSwitchChain: () => ({ switchChain: () => undefined }),
    useReadContract: () => ({ data: wagmiState.balance }),
    useReadContracts: () => ({ data: wagmiState.contracts, isLoading: false }),
    usePublicClient: () => undefined,
    useSendTransaction: () => ({ sendTransactionAsync: async () => "0x" }),
  }));
}
