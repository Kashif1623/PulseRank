import { describe, expect, test } from "bun:test";
import { parseOpenInput } from "../../src/agentLink";
import { encodeCardLink, type SignedAgentCard } from "../../src/agentCard";

const known = (id: number) => id === 84532 || id === 5042002;
const parse = (t: string) => parseOpenInput(t, { knownChain: known, currentHost: "localhost" });
const errorOf = (t: string) => { const r = parse(t); return r.kind === "error" ? r.message : `not an error: ${r.kind}`; };

const card: SignedAgentCard = {
  card: {
    owner: "0x7BfEAfC7857C3b678F0beC15f9D25c26D4c08BA5", name: "Sentinel", profileURI: "https://example.com/agent",
    minDailyRate: "1000000", expiry: "4102444800", nonce: `0x${"ab".repeat(32)}`,
  },
  signature: `0x${"cd".repeat(65)}`,
};

describe("passport links open the passport page", () => {
  for (const [label, input] of [
    ["relative path", "/agent/84532/2"],
    ["without the leading slash", "agent/84532/2"],
    ["trailing slash", "/agent/84532/2/"],
    ["full link with www", "https://www.pulserank.tech/agent/84532/2"],
    ["full link on the bare domain", "https://pulserank.tech/agent/84532/2"],
    ["with a query and a fragment", "https://www.pulserank.tech/agent/84532/2?utm=qr#top"],
    ["surrounded by spaces", "   /agent/84532/2  "],
  ] as const) {
    test(label, () => {
      const r = parse(input);
      expect(r.kind).toBe("passport");
      if (r.kind === "passport") { expect(r.chainId).toBe(84532); expect(r.agentId).toBe(2n); expect(r.path).toBe("/agent/84532/2"); }
    });
  }
  test("the Arc Testnet passport works too", () => {
    const r = parse("https://www.pulserank.tech/agent/5042002/1");
    expect(r.kind === "passport" && r.chainId === 5042002).toBe(true);
  });
  test("the host the app itself runs on is accepted", () => {
    expect(parseOpenInput("http://localhost:5173/agent/84532/2", { knownChain: known, currentHost: "localhost" }).kind).toBe("passport");
  });
});

describe("invalid input shows an inline error and opens nothing", () => {
  test("empty input", () => expect(errorOf("")).toContain("Paste"));
  test("a look-alike host is refused", () => {
    expect(errorOf("https://pulserank.tech.evil.com/agent/84532/2")).toContain("not on pulserank.tech");
    expect(errorOf("https://evilpulserank.tech/agent/84532/2")).toContain("not on pulserank.tech");
    expect(errorOf("https://evil.com/agent/84532/2")).toContain("not on pulserank.tech");
  });
  test("a malformed passport path", () => {
    expect(errorOf("/agent/abc/2")).toContain("passport link looks like");
    expect(errorOf("/agent/84532/")).toContain("passport link looks like");
    expect(errorOf("/agent/84532/2/extra")).toContain("passport link looks like");
    expect(errorOf("/agent/0/2")).toContain("passport link looks like");
  });
  test("a chain with no passport", () => expect(errorOf("/agent/1/2")).toContain("chain 1"));
  test("a V2 leaderboard link is not a card or passport", () => {
    expect(errorOf("https://www.pulserank.tech/#/agent/7")).toContain("V2 leaderboard link");
  });
  test("random text", () => expect(errorOf("hello world")).toContain("not a PulseRank Agent Card"));
});

describe("card links still open the card", () => {
  test("a full card link", () => {
    const r = parse(encodeCardLink(card));
    expect(r.kind).toBe("card");
    if (r.kind === "card") expect(r.signed.card.name).toBe("Sentinel");
  });
  test("a card hash", () => {
    const link = encodeCardLink(card);
    expect(parse(link.slice(link.indexOf("#"))).kind).toBe("card");
  });
});
