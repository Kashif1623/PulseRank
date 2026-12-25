import { afterAll, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { installWagmiMock, wagmiState } from "../helpers/wagmi-mock";

// The real chat in a small real DOM, with the real built-in assistant (no key, no server: every answer is local and needs no network).
const win = new Window({ url: "https://www.pulserank.tech/" });
Object.assign(globalThis, { window: win, document: win.document, navigator: win.navigator, HTMLElement: win.HTMLElement, Node: win.Node, IS_REACT_ACT_ENVIRONMENT: true });
installWagmiMock();
wagmiState.account = { isConnected: false };
const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { PulseChat } = await import("../../src/ai/PulseChat");
const { HISTORY_KEY, resetDefaultStore } = await import("../../src/ai/chatHistory");
type Root = ReturnType<typeof createRoot>;

class Fake { data = new Map<string, string>(); getItem(k: string) { return this.data.get(k) ?? null; } setItem(k: string, v: string) { this.data.set(k, v); } removeItem(k: string) { this.data.delete(k); } }
let fake = new Fake();
const useStorage = (s: Fake | "throws") => {
  Object.defineProperty(win, "localStorage", s === "throws" ? { get() { throw new Error("SecurityError"); }, configurable: true } : { value: s, configurable: true });
  resetDefaultStore();
};

let host: HTMLElement, root: Root;
const messagesOf = (i: number) => (stored()[i].messages as { role: string; text: string }[]);
const stored = () => (JSON.parse(fake.getItem(HISTORY_KEY) ?? "[]") as { id: string; title: string; messages: unknown[] }[]);
const text = () => host.textContent ?? "";
const btn = (match: string) => [...host.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").includes(match)) as HTMLButtonElement | undefined;
const click = async (el: Element | undefined) => { if (!el) throw new Error("button not found"); await act(async () => { el.dispatchEvent(new win.MouseEvent("click", { bubbles: true })); }); };
const flush = (ms = 20) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const until = async (pred: () => boolean) => { for (let i = 0; i < 200; i++) { if (pred()) return; await flush(); } throw new Error(`timed out; page says: ${text().slice(0, 300)}`); };
async function mount() {
  host = win.document.createElement("div") as unknown as HTMLElement; win.document.body.appendChild(host as never);
  root = createRoot(host);
  await act(async () => { root.render(createElement(PulseChat, {})); });
}
async function unmount() { await act(async () => { root.unmount(); }); host.remove(); }
const ask = async (chip: string) => { await click(btn(chip)); await until(() => !btn("Chat history")!.disabled); };
afterAll(() => { resetDefaultStore(); });

describe("chat history in the PulseRank AI chat", () => {
  test("the toolbar is there, and New chat waits for a first question", async () => {
    useStorage(fake); await mount();
    expect(btn("Chat history")).toBeDefined();
    expect(btn("New chat")).toBeDefined();
    expect(btn("New chat")!.disabled).toBe(true);
    expect(text()).toContain("History");
  });

  test("a finished chat is saved with a title from the first question, the time and its messages", async () => {
    await ask("How do heartbeats work?");
    await until(() => stored().length === 1);
    const [s] = stored();
    expect(s.title).toBe("How do heartbeats work?");
    expect(s.messages).toHaveLength(2);                           // the question and the answer (not the welcome line)
    expect(text()).toContain(messagesOf(0)[1].text.slice(0, 40));            // the answer is on screen
  });

  test("New chat starts fresh and keeps the old one", async () => {
    expect(btn("New chat")!.disabled).toBe(false);
    const oldAnswer = messagesOf(0)[1].text.slice(0, 40);
    await click(btn("New chat"));
    expect(text()).toContain("Assalam o Alaikum");
    expect(text()).not.toContain(oldAnswer);                                    // (the welcome screen still offers the question as a chip)
    expect(stored()).toHaveLength(1);
    expect(btn("New chat")!.disabled).toBe(true);
    await ask("Score kaise kaam karta hai?");
    await until(() => stored().length === 2);
    expect(stored().map((x) => x.title)).toContain("Score kaise kaam karta hai?");
  });

  test("History lists the chats newest first with date, time and message count", async () => {
    await click(btn("Chat history"));
    expect(text()).toContain("Saved chats (2)");
    const items = [...host.querySelectorAll("li")];
    expect(items).toHaveLength(2);
    expect(items[0].textContent).toContain("Score kaise kaam karta hai?");
    expect(items[1].textContent).toContain("How do heartbeats work?");
    for (const li of items) { expect(li.textContent).toMatch(/Today \d\d:\d\d/); expect(li.textContent).toContain("2 messages"); }
    expect(text()).toContain("Saved only on this device");
    expect(btn("Back to chat")).toBeDefined();
    expect(host.querySelector('input[aria-label="Message PulseRank AI"]')).toBeNull();      // the list replaces the chat while it is open
  });

  test("one tap on a chat resumes it; looking at it does not move it up the list", async () => {
    await click(btn("Open chat: How do heartbeats work?"));
    const answer = stored().find((x) => x.title === "How do heartbeats work?")!.messages[1] as { text: string };
    expect(text()).toContain(answer.text.slice(0, 40));
    expect(host.querySelector('input[aria-label="Message PulseRank AI"]')).not.toBeNull();
    await flush(60);
    expect(stored()[0].title).toBe("Score kaise kaam karta hai?");                              // order unchanged
    await click(btn("Chat history"));
    expect([...host.querySelectorAll("li")][0].textContent).toContain("Score kaise kaam karta hai?");
  });

  test("each chat has its own delete icon; deleting the open chat returns to a blank one", async () => {
    await click(btn("Delete chat: How do heartbeats work?"));                                      // this is the chat that is open
    await flush();
    expect(stored().map((x) => x.title)).toEqual(["Score kaise kaam karta hai?"]);
    expect(text()).toContain("Saved chats (1)");
    await click(btn("Back to chat"));
    expect(text()).toContain("Assalam o Alaikum");
    expect(btn("New chat")!.disabled).toBe(true);                                // a blank chat
  });

  test("Clear all asks first; Cancel keeps everything, Delete all removes it", async () => {
    await ask("How do heartbeats work?");
    await until(() => stored().length === 2);
    await click(btn("Chat history"));
    await click(btn("Clear all"));
    expect(host.querySelector('[role="alertdialog"]')).not.toBeNull();
    expect(text()).toContain("Delete all 2 saved chats? This cannot be undone.");
    await click(btn("Cancel"));
    expect(host.querySelector('[role="alertdialog"]')).toBeNull();
    expect(stored()).toHaveLength(2);
    await click(btn("Clear all"));
    await click(btn("Delete all"));
    expect(stored()).toHaveLength(0);
    expect(fake.getItem(HISTORY_KEY)).toBeNull();
    expect(text()).toContain("No saved chats yet");
    await unmount();
  });

  test("corrupt saved data never breaks the chat", async () => {
    fake = new Fake(); fake.setItem(HISTORY_KEY, "{definitely not json"); useStorage(fake); await mount();
    await click(btn("Chat history"));
    expect(text()).toContain("No saved chats yet");
    await click(btn("Back to chat"));
    await ask("How do heartbeats work?");
    await until(() => stored().length === 1);
    expect(stored()[0].title).toBe("How do heartbeats work?");
    await unmount();
  });

  test("when the browser refuses storage the chat still works, history lasts for the visit, and it says so", async () => {
    useStorage("throws"); await mount();
    await ask("How do heartbeats work?");
    await click(btn("Chat history"));
    expect(text()).toContain("Saved chats (1)");
    expect(text()).toContain("until this tab is closed");
    await click(btn("Open chat: How do heartbeats work?"));
    expect(host.querySelector('input[aria-label="Message PulseRank AI"]')).not.toBeNull();
    expect(text()).toContain("How do heartbeats work?");
    await unmount();
  });
});
