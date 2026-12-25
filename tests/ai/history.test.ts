import { describe, expect, test } from "bun:test";
import {
  HISTORY_KEY, HistoryStore, MAX_SESSIONS, MAX_STORED_MESSAGES, MAX_TEXT_CHARS, TITLE_CHARS, cleanSession, defaultStore, formatWhen, newSessionId,
  parseSessions, resetDefaultStore, sessionFromMessages, titleFromMessages, upsertSession, type ChatSession, type StorageLike,
} from "../../src/ai/chatHistory";

const m = (role: "user" | "ai", text: string) => ({ role, text });
const sess = (n: number, over: Partial<ChatSession> = {}): ChatSession => ({ id: `s${n}`, title: `chat ${n}`, updatedAt: 1_000 + n, messages: [m("user", `question ${n}`), m("ai", `answer ${n}`)], ...over });

class FakeStorage implements StorageLike {
  data = new Map<string, string>(); failSet: ((v: string) => boolean) | null = null; failGet = false;
  getItem(k: string) { if (this.failGet) throw new Error("denied"); return this.data.get(k) ?? null; }
  setItem(k: string, v: string) { if (this.failSet?.(v)) throw new DOMException("full", "QuotaExceededError"); this.data.set(k, v); }
  removeItem(k: string) { this.data.delete(k); }
}

describe("titles and ids", () => {
  test("the title is the first question, tidied and short", () => {
    expect(titleFromMessages([m("ai", "hello"), m("user", "  How do   heartbeats\nwork?  ")])).toBe("How do heartbeats work?");
    const long = titleFromMessages([m("user", "x".repeat(200))]);
    expect(long.length).toBeLessThanOrEqual(TITLE_CHARS);
    expect(long.endsWith("…")).toBe(true);
    expect(titleFromMessages([m("user", "مجھے heartbeat کے بارے میں بتائیں")])).toBe("مجھے heartbeat کے بارے میں بتائیں");
    expect(titleFromMessages([m("user", "a\u0000b\u0007c")])).toBe("a b c");
    expect(titleFromMessages([])).toBe("New chat");
    expect(titleFromMessages([m("ai", "only the assistant spoke"), m("user", "   ")])).toBe("New chat");
  });
  test("ids are unique and plain", () => {
    expect(newSessionId(1_700_000_000_000, () => 0.5)).toBe(newSessionId(1_700_000_000_000, () => 0.5));
    expect(newSessionId(1, () => 0.1)).not.toBe(newSessionId(1, () => 0.9));
    expect(newSessionId()).toMatch(/^c[0-9a-z]+$/);
  });
});

describe("cleaning what comes back from storage", () => {
  test("a good session passes", () => { expect(cleanSession(sess(1))).toEqual(sess(1)); });
  test("bad shapes are dropped", () => {
    for (const bad of [null, undefined, 5, "x", [], {}, { id: "", messages: [m("user", "q")] }, { id: "a".repeat(65), messages: [m("user", "q")] }, { id: "a", messages: "no" },
      { id: "a", messages: [m("ai", "no user message")] }, { id: "a", messages: [{ role: "user", text: 5 }] }]) expect(cleanSession(bad)).toBeNull();
  });
  test("odd messages are dropped, texts are cut, control characters removed, only the newest 60 kept", () => {
    const messages = [{ role: "system", text: "x" }, { role: "user", text: "" }, { role: "user" }, null, m("user", `a\u0000${"y".repeat(MAX_TEXT_CHARS + 50)}`),
      ...Array.from({ length: 70 }, (_, i) => m(i % 2 ? "ai" : "user", `msg ${i}`))];
    const s = cleanSession({ id: "id1", title: "t", updatedAt: 5, messages })!;
    expect(s.messages).toHaveLength(MAX_STORED_MESSAGES);
    expect(s.messages[s.messages.length - 1].text).toBe("msg 69");
    const long = cleanSession({ id: "id2", messages: [m("user", `a\u0000${"y".repeat(MAX_TEXT_CHARS + 50)}`)] })!;
    expect(long.messages[0].text).toHaveLength(MAX_TEXT_CHARS);
    expect(long.messages[0].text.startsWith("a y")).toBe(true);
    expect(s.messages.every((x) => x.role === "user" || x.role === "ai")).toBe(true);
  });
  test("a missing or odd title and time are repaired", () => {
    const s = cleanSession({ id: "i", title: 42, updatedAt: "yesterday", messages: [m("user", "hello there")] })!;
    expect(s.title).toBe("hello there");
    expect(s.updatedAt).toBe(0);
    expect(cleanSession({ id: "i", title: "x".repeat(500), updatedAt: -3, messages: [m("user", "q")] })!.title.length).toBeLessThanOrEqual(TITLE_CHARS + 2);
  });
});

describe("parsing the saved list", () => {
  test("corrupt, empty or wrong-type data gives an empty list, never an error", () => {
    for (const raw of [null, "", "{not json", "null", "5", "{\"a\":1}", "[1,2,3]", "x".repeat(5_000_001)]) expect(parseSessions(raw)).toEqual([]);
  });
  test("newest first, duplicates and bad entries dropped, at most 20", () => {
    const list = [...Array.from({ length: 25 }, (_, i) => sess(i)), sess(3, { updatedAt: 9_999 }), { bad: true }];
    const out = parseSessions(JSON.stringify(list));
    expect(out).toHaveLength(MAX_SESSIONS);
    expect(out[0].id).toBe("s3");                                              // the duplicate with the later time wins
    expect(new Set(out.map((x) => x.id)).size).toBe(out.length);
    for (let i = 1; i < out.length; i++) expect(out[i - 1].updatedAt).toBeGreaterThanOrEqual(out[i].updatedAt);
  });
});

describe("turning a live conversation into a saved one", () => {
  test("unfinished and empty messages are left out; no question means nothing to save", () => {
    expect(sessionFromMessages("a", [m("ai", "welcome")], 5)).toBeNull();
    expect(sessionFromMessages("a", [{ role: "user", text: "   " }], 5)).toBeNull();
    const s = sessionFromMessages("a", [m("user", "How do streams work?"), { role: "ai", text: "", running: true }, m("ai", "A funder locks USDC.")], 123)!;
    expect(s).toEqual({ id: "a", title: "How do streams work?", updatedAt: 123, messages: [m("user", "How do streams work?"), m("ai", "A funder locks USDC.")] });
  });
  test("a very long chat keeps its first question as the title and its newest 60 messages", () => {
    const msgs = Array.from({ length: 100 }, (_, i) => m(i % 2 ? "ai" : "user", i === 0 ? "the very first question" : `m${i}`));
    const s = sessionFromMessages("a", msgs, 1)!;
    expect(s.title).toBe("the very first question");
    expect(s.messages).toHaveLength(MAX_STORED_MESSAGES);
    expect(s.messages[s.messages.length - 1].text).toBe("m99");
  });
  test("saving the same chat again replaces it and moves it to the top; the list never passes 20", () => {
    let list: ChatSession[] = [];
    for (let i = 0; i < 25; i++) list = upsertSession(list, sess(i));
    expect(list).toHaveLength(MAX_SESSIONS);
    expect(list[0].id).toBe("s24");
    expect(list.some((x) => x.id === "s0")).toBe(false);                       // the oldest fell off
    const again = upsertSession(list, sess(10, { updatedAt: 99_999, title: "renamed" }));
    expect(again[0]).toMatchObject({ id: "s10", title: "renamed" });
    expect(again.filter((x) => x.id === "s10")).toHaveLength(1);
    expect(again).toHaveLength(MAX_SESSIONS);
  });
});

describe("showing when a chat happened", () => {
  const now = Date.UTC(2026, 11, 25, 15, 0, 0);
  test("today, yesterday and older (24-hour clock)", () => {
    expect(formatWhen(Date.UTC(2026, 11, 25, 9, 5), now, "UTC")).toBe("Today 09:05");
    expect(formatWhen(Date.UTC(2026, 11, 24, 18, 20), now, "UTC")).toBe("Yesterday 18:20");
    expect(formatWhen(Date.UTC(2026, 11, 20, 7, 0), now, "UTC")).toBe("Dec 20, 07:00");
    expect(formatWhen(0, now, "UTC")).toBe("Earlier");
  });
});

describe("the store", () => {
  test("it saves, reloads, deletes and clears", () => {
    const st = new FakeStorage(); const store = new HistoryStore(st);
    expect(store.persistent).toBe(true);
    store.upsert(sess(1)); store.upsert(sess(2));
    expect(store.load().map((s) => s.id)).toEqual(["s2", "s1"]);
    expect(new HistoryStore(st).load().map((s) => s.id)).toEqual(["s2", "s1"]);           // really in storage, a new store sees it
    expect(store.remove("s2").map((s) => s.id)).toEqual(["s1"]);
    store.clear();
    expect(store.load()).toEqual([]);
    expect(st.data.has(HISTORY_KEY)).toBe(false);
  });
  test("only the 20 newest chats are written", () => {
    const st = new FakeStorage(); const store = new HistoryStore(st);
    for (let i = 0; i < 30; i++) store.upsert(sess(i));
    expect(JSON.parse(st.data.get(HISTORY_KEY)!)).toHaveLength(MAX_SESSIONS);
  });
  test("corrupt stored data loads as empty and is replaced by the next save", () => {
    const st = new FakeStorage(); st.data.set(HISTORY_KEY, "{definitely not json"); const store = new HistoryStore(st);
    expect(store.load()).toEqual([]);
    store.upsert(sess(1));
    expect(store.load().map((s) => s.id)).toEqual(["s1"]);
  });
  test("a storage that fails when reading never throws", () => {
    const st = new FakeStorage(); const store = new HistoryStore(st); store.upsert(sess(1));
    st.failGet = true;
    expect(() => store.load()).not.toThrow();
    expect(store.load().map((s) => s.id)).toEqual(["s1"]);                                   // memory copy
  });
  test("a full browser store drops the oldest chats until the rest fit", () => {
    const st = new FakeStorage(); const store = new HistoryStore(st);
    const list = Array.from({ length: 10 }, (_, i) => sess(i, { messages: [m("user", "q"), m("ai", "a".repeat(1000))] }));
    st.failSet = (v) => v.length > 4_500;                                                     // room for about four chats
    expect(store.save(list)).toBe(true);
    const stored = JSON.parse(st.data.get(HISTORY_KEY)!) as ChatSession[];
    expect(stored.length).toBeGreaterThan(0);
    expect(stored.length).toBeLessThan(10);
    expect(stored[0].id).toBe("s9");                                                          // the newest survive
  });
  test("storage that refuses everything: nothing throws and chats live in memory", () => {
    const st = new FakeStorage(); const store = new HistoryStore(st);
    st.failSet = () => true;
    expect(store.save([sess(1), sess(2)])).toBe(false);
    expect(store.persistent).toBe(false);
    expect(store.upsert(sess(3)).map((s) => s.id)).toEqual(["s3", "s2", "s1"]);
    expect(store.remove("s2").map((s) => s.id)).toEqual(["s3", "s1"]);
    store.clear();
    expect(store.load()).toEqual([]);
  });
  test("no storage at all (private mode, blocked): the same, from the start", () => {
    const throwing: StorageLike = { getItem() { throw new Error("SecurityError"); }, setItem() { throw new Error("SecurityError"); }, removeItem() { throw new Error("SecurityError"); } };
    for (const s of [null, undefined, throwing]) {
      const store = new HistoryStore(s);
      expect(store.persistent).toBe(false);
      store.upsert(sess(1));
      expect(store.load().map((x) => x.id)).toEqual(["s1"]);
      store.clear();
      expect(store.load()).toEqual([]);
    }
  });
  test("defaultStore survives a browser that throws when localStorage is touched", () => {
    const g = globalThis as { window?: unknown };
    const prev = g.window;
    g.window = { get localStorage(): never { throw new Error("SecurityError"); } };
    resetDefaultStore();
    const store = defaultStore();
    expect(store.persistent).toBe(false);
    store.upsert(sess(1));
    expect(store.load()).toHaveLength(1);
    g.window = prev; resetDefaultStore();
  });
});
