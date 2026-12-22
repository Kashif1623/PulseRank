import { describe, expect, test } from "bun:test";
import { fetchPreRegistrationHistory } from "../../src/passport/history";
import { parsePassportPath, passportUrl, txLink, addressLink } from "../../src/passport/proofLinks";

const OWNER = "0x00000000000000000000000000000000000000d4";
const REG = 1_800_000_000; // registration time (unix seconds)

type Resp = { ok: boolean; status: number; body: unknown };
function mock(routes: { counters?: Resp; txs?: Resp; throws?: boolean }) {
  const calls: string[] = [];
  const f = async (url: string) => {
    calls.push(url);
    if (routes.throws) throw new Error("network down");
    const r = url.includes("/counters") ? routes.counters : routes.txs;
    if (!r) throw new Error("no route");
    return { ok: r.ok, status: r.status, json: async () => r.body };
  };
  return { f, calls };
}
const iso = (sec: number) => new Date(sec * 1000).toISOString();
const tx = (i: number, sec: number, isContract = false, to = "0xaa") => ({
  hash: `0x${i.toString(16).padStart(64, "0")}`, timestamp: iso(sec), method: i % 2 ? "swap" : "transfer",
  to: { hash: `${to}${i}`, is_contract: isContract, name: null },
});

describe("pre-registration history (explorer-indexed)", () => {
  test("an unsupported chain says so and never invents data", async () => {
    const r = await fetchPreRegistrationHistory({ chainId: 5042, owner: OWNER, registeredAt: REG });
    expect(r.status).toBe("unsupported");
  });

  test("a wallet with no activity at all is honestly empty", async () => {
    const { f } = mock({
      counters: { ok: true, status: 200, body: { transactions_count: "0" } },
      txs: { ok: true, status: 200, body: { items: [], next_page_params: null } },
    });
    const r = await fetchPreRegistrationHistory({ chainId: 84532, owner: OWNER, registeredAt: REG, fetchImpl: f });
    expect(r.status).toBe("ok");
    if (r.status !== "ok") return;
    expect(r.empty).toBe(true);
    expect(r.sample).toEqual([]);
    expect(r.firstTxAt).toBeNull();
    expect(r.lifetimeTxCount).toBe(0);
  });

  test("only activity BEFORE registration is shown; later activity is not mixed in", async () => {
    const items = [tx(1, REG - 5000, true), tx(2, REG - 3000, false), tx(3, REG + 10, true), tx(4, REG + 20, true)];
    const { f } = mock({
      counters: { ok: true, status: 200, body: { transactions_count: "4" } },
      txs: { ok: true, status: 200, body: { items, next_page_params: null } },
    });
    const r = await fetchPreRegistrationHistory({ chainId: 84532, owner: OWNER, registeredAt: REG, fetchImpl: f });
    expect(r.status).toBe("ok");
    if (r.status !== "ok") return;
    expect(r.empty).toBe(false);
    expect(r.sample.length).toBe(2);
    expect(r.sample.every((t) => t.timestamp < REG)).toBe(true);
    expect(r.firstTxAt).toBe(REG - 5000);
    expect(r.sampleIsComplete).toBe(true);
    expect(r.distinctContractsInSample).toBe(1);
    expect(r.lifetimeTxCount).toBe(4);
    expect(r.sample[0].url).toBe(txLink(84532, items[0].hash));
    expect(r.addressUrl).toBe(addressLink(84532, OWNER));
  });

  test("when the oldest page is all pre-registration and more pages exist, the sample says it is partial", async () => {
    const items = Array.from({ length: 50 }, (_, i) => tx(i + 1, REG - 100_000 + i * 10));
    const { f } = mock({
      counters: { ok: true, status: 200, body: { transactions_count: "400" } },
      txs: { ok: true, status: 200, body: { items, next_page_params: { block_number: 1 } } },
    });
    const r = await fetchPreRegistrationHistory({ chainId: 5042002, owner: OWNER, registeredAt: REG, fetchImpl: f, limit: 10 });
    if (r.status !== "ok") throw new Error("expected ok");
    expect(r.sampleIsComplete).toBe(false);
    expect(r.empty).toBe(false);
    expect(r.sample.length).toBe(10);
    expect(r.sample[0].timestamp).toBeLessThan(r.sample[9].timestamp);
  });

  test("a first transaction AFTER registration means nothing before it", async () => {
    const { f } = mock({
      counters: { ok: true, status: 200, body: { transactions_count: "1" } },
      txs: { ok: true, status: 200, body: { items: [tx(1, REG + 99)], next_page_params: null } },
    });
    const r = await fetchPreRegistrationHistory({ chainId: 84532, owner: OWNER, registeredAt: REG, fetchImpl: f });
    if (r.status !== "ok") throw new Error("expected ok");
    expect(r.empty).toBe(true);
    expect(r.firstTxAt).toBeNull();
  });

  test("rate limit, blocked or broken explorer is 'unavailable', never zeros", async () => {
    for (const status of [429, 403, 500]) {
      const { f } = mock({
        counters: { ok: false, status, body: {} },
        txs: { ok: false, status, body: {} },
      });
      const r = await fetchPreRegistrationHistory({ chainId: 84532, owner: OWNER, registeredAt: REG, fetchImpl: f });
      expect(r.status).toBe("unavailable");
    }
    const down = mock({ throws: true });
    expect((await fetchPreRegistrationHistory({ chainId: 84532, owner: OWNER, registeredAt: REG, fetchImpl: down.f })).status).toBe("unavailable");
    const junk = mock({ txs: { ok: true, status: 200, body: { nope: 1 } }, counters: { ok: true, status: 200, body: {} } });
    expect((await fetchPreRegistrationHistory({ chainId: 84532, owner: OWNER, registeredAt: REG, fetchImpl: junk.f })).status).toBe("unavailable");
  });

  test("the request asks for oldest-first and URL-encodes the address", async () => {
    const m = mock({
      counters: { ok: true, status: 200, body: { transactions_count: "0" } },
      txs: { ok: true, status: 200, body: { items: [], next_page_params: null } },
    });
    await fetchPreRegistrationHistory({ chainId: 84532, owner: OWNER, registeredAt: REG, fetchImpl: m.f });
    expect(m.calls.some((c) => c.includes("order=asc") && c.includes(OWNER))).toBe(true);
  });
});

describe("passport URL and route", () => {
  test("QR target is the production domain, chain and agent id", () => {
    expect(passportUrl(84532, 7n)).toBe("https://www.pulserank.tech/agent/84532/7");
    expect(passportUrl(5042002, "12", "https://example.org/")).toBe("https://example.org/agent/5042002/12");
  });
  test("the path parser accepts only strict digits and round-trips", () => {
    expect(parsePassportPath("/agent/84532/7")).toEqual({ chainId: 84532, agentId: 7n });
    expect(parsePassportPath("/agent/84532/7/")).toEqual({ chainId: 84532, agentId: 7n });
    for (const bad of ["/agent/84532", "/agent//7", "/agent/abc/7", "/agent/84532/-1", "/agent/84532/7/extra", "/agent/0/7", "/x/84532/7", "/agent/84532/1e3"]) {
      expect(parsePassportPath(bad)).toBeNull();
    }
    const u = new URL(passportUrl(84532, 99n));
    expect(parsePassportPath(u.pathname)).toEqual({ chainId: 84532, agentId: 99n });
  });
  test("explorer links use the chain's own explorer", () => {
    expect(txLink(84532, "0xabc")).toContain("basescan");
    expect(addressLink(5042002, OWNER)).toContain("testnet.arc.io");
  });
});
