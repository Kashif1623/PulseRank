import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { Window } from "happy-dom";

// A small real DOM, so the list is mounted the way a browser mounts it (hooks, effects, react-query).
const win = new Window({ url: "https://www.pulserank.tech/" });
Object.assign(globalThis, { window: win, document: win.document, navigator: win.navigator, HTMLElement: win.HTMLElement, Node: win.Node, IS_REACT_ACT_ENVIRONMENT: true });

const META = (cats: string[]) => `data:application/json,${encodeURIComponent(JSON.stringify({ schema: "pulserank-agent/v1", categories: cats, tags: ["demo"], endpoints: { website: "https://www.pulserank.tech" } }))}`;
const REG = "0x00000000000000000000000000000000000000a1";
const nameHex = (s: string) => `0x${Buffer.from(s).toString("hex").padEnd(64, "0")}`;
const snapshot = (id: bigint, uri: string) => ({ owner: "0x00000000000000000000000000000000000000b" + id, name: nameHex(`agent${id}`), active: true, scoreInitialized: id === 2n, score: id === 2n ? 400n : 0n, totalStreams: id, profileURI: uri });
let uris: Record<string, string> = { "1": "", "2": META(["Monitoring", "Research"]) };

const chain = { chainId: 84532, name: "Base Sepolia", isTestnet: true, core: REG, registry: REG, passportViews: REG, workTags: REG };
mock.module("../../src/passport/config", () => ({
  PASSPORT_CHAINS: [chain], PASSPORT_PENDING_CHAINS: [],
  readClient: () => ({
    getBlockNumber: async () => 100n,
    readContract: async (a: { functionName: string; args?: bigint[] }) => (a.functionName === "agentCount" ? 2n : snapshot(a.args![0], uris[a.args![0].toString()] ?? "")),
  }),
}));
const { createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { act } = await import("react");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { PassportsList } = await import("../../src/passport/PassportsList");

async function mount() {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRoot(host);
  await act(async () => { root.render(createElement(QueryClientProvider, { client: qc }, createElement(PassportsList))); });
  for (let i = 0; i < 40; i++) { await act(async () => { await new Promise((r) => setTimeout(r, 25)); }); }
  return { host, root };
}

const fetched: string[] = [];
const realFetch = globalThis.fetch;
beforeAll(() => {
  globalThis.fetch = (async (url: string) => {
    fetched.push(String(url));
    return String(url).endsWith("/.well-known/pulserank.json")
      ? new Response(JSON.stringify({ schema: "pulserank-domain/v1", agents: [{ chainId: 84532, agentId: "2" }] }))
      : new Response("nope", { status: 404 });
  }) as unknown as typeof fetch;
});
afterAll(() => { globalThis.fetch = realFetch; });

describe("V3 agents list: filters", () => {
  test("agents that declared categories make the category chips and the toggle appear", async () => {
    const { host, root } = await mount();
    const text = host.textContent ?? "";
    expect(text).toContain("agent2");
    expect(text).toContain("Monitoring");
    expect(host.querySelector('[aria-label="Filter agents"]')).not.toBeNull();
    expect(text).toContain("Monitoring, Research (self-declared)");
    act(() => root.unmount());
  });

  test("the category chips come from the profile alone: no website is asked until the switch is turned on", async () => {
    fetched.length = 0;
    const { host, root } = await mount();
    expect(host.querySelector('[aria-label="Filter agents"]')).not.toBeNull();
    expect(fetched.filter((u) => u.includes("well-known"))).toEqual([]);                 // regression: this used to block the chips
    const toggle = [...host.querySelectorAll("label")].find((l) => l.textContent?.includes("Website vouches only"))!.querySelector("input")!;
    await act(async () => { toggle.click(); });
    for (let i = 0; i < 20; i++) { await act(async () => { await new Promise((r) => setTimeout(r, 25)); }); }
    expect(fetched.filter((u) => u.includes("well-known")).length).toBeGreaterThan(0);   // asked now
    expect(host.textContent).toContain("agent2");                                         // the site names agent 2: it stays listed
    act(() => root.unmount());
  });

  test("with no profile at all there is no filter bar and nothing is invented", async () => {
    const saved = uris;
    uris = { "1": "", "2": "" };
    const { host, root } = await mount();
    expect(host.querySelector('[aria-label="Filter agents"]')).toBeNull();
    act(() => root.unmount());
    uris = saved;
  });

  test("a profile that cannot be used (bad link) shows no categories rather than a wrong one", async () => {
    const saved = uris;
    uris = { "1": "http://insecure.example/a.json", "2": "" };
    const { host, root } = await mount();
    expect(host.querySelector('[aria-label="Filter agents"]')).toBeNull();
    act(() => root.unmount());
    uris = saved;
  });
});
