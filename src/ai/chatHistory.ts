// Chat history for the PulseRank AI chat. It lives only in this browser (localStorage): no login, no server.
// Everything here is defensive: stored data can be missing, corrupt, edited by hand, or too big, and the browser may refuse storage
// altogether (private mode, blocked cookies). None of that may ever break the chat.

export const HISTORY_KEY = "pulserank_chat_sessions_v1";
export const MAX_SESSIONS = 20;
export const MAX_STORED_MESSAGES = 60;     // per saved chat: the newest 60 are kept
export const MAX_TEXT_CHARS = 4_000;       // per message
export const TITLE_CHARS = 40;

export interface StoredMessage { role: "user" | "ai"; text: string }
export interface ChatSession { id: string; title: string; updatedAt: number; messages: StoredMessage[] }
export interface StorageLike { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void }

const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const clean = (s: string, max: number): string => s.replace(CONTROL, " ").slice(0, max);

/** A short title from the first thing the person asked. */
export function titleFromMessages(messages: readonly StoredMessage[]): string {
  const first = messages.find((m) => m.role === "user" && m.text.trim() !== "");
  const t = (first?.text ?? "").replace(CONTROL, " ").replace(/\s+/g, " ").trim();
  if (!t) return "New chat";
  return t.length > TITLE_CHARS ? `${t.slice(0, TITLE_CHARS - 1).trimEnd()}…` : t;
}

export function newSessionId(now: number = Date.now(), rand: () => number = Math.random): string {
  return `c${now.toString(36)}${Math.floor(rand() * 36 ** 4).toString(36).padStart(4, "0")}`;
}

/** Accepts anything that was read back from storage and returns a safe session, or null. */
export function cleanSession(v: unknown): ChatSession | null {
  if (typeof v !== "object" || v === null) return null;
  const o = v as Record<string, unknown>;
  if (typeof o["id"] !== "string" || o["id"].length === 0 || o["id"].length > 64) return null;
  if (!Array.isArray(o["messages"])) return null;
  const messages: StoredMessage[] = [];
  for (const m of o["messages"]) {
    if (typeof m !== "object" || m === null) continue;
    const r = m as Record<string, unknown>;
    if ((r["role"] !== "user" && r["role"] !== "ai") || typeof r["text"] !== "string") continue;
    const text = clean(r["text"], MAX_TEXT_CHARS);
    if (text.trim() === "") continue;
    messages.push({ role: r["role"], text });
  }
  const kept = messages.slice(-MAX_STORED_MESSAGES);
  if (!kept.some((m) => m.role === "user")) return null;
  const updatedAt = typeof o["updatedAt"] === "number" && Number.isFinite(o["updatedAt"]) && o["updatedAt"] > 0 ? o["updatedAt"] : 0;
  const stored = typeof o["title"] === "string" ? clean(o["title"], TITLE_CHARS + 2).replace(/\s+/g, " ").trim() : "";
  return { id: o["id"].replace(CONTROL, ""), title: stored || titleFromMessages(kept), updatedAt, messages: kept };
}

/** Newest first, at most 20, bad entries dropped, the same id never twice. */
export function normaliseSessions(list: readonly ChatSession[]): ChatSession[] {
  const seen = new Set<string>();
  return [...list]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .filter((s) => (seen.has(s.id) ? false : (seen.add(s.id), true)))
    .slice(0, MAX_SESSIONS);
}

export function parseSessions(raw: string | null): ChatSession[] {
  if (!raw || raw.length > 5_000_000) return [];
  try {
    const v: unknown = JSON.parse(raw);
    if (!Array.isArray(v)) return [];
    return normaliseSessions(v.flatMap((x) => { const s = cleanSession(x); return s ? [s] : []; }));
  } catch { return []; }
}

/** The saved form of a live conversation. The welcome line and unfinished replies are not saved; no question means nothing to save. */
export function sessionFromMessages(id: string, msgs: ReadonlyArray<{ role: "user" | "ai"; text: string; running?: boolean }>, now: number): ChatSession | null {
  const done = msgs.filter((m) => !m.running && m.text.trim() !== "").map((m): StoredMessage => ({ role: m.role, text: clean(m.text, MAX_TEXT_CHARS) }));
  if (!done.some((m) => m.role === "user")) return null;
  return { id, title: titleFromMessages(done), updatedAt: now, messages: done.slice(-MAX_STORED_MESSAGES) };
}

export function upsertSession(list: readonly ChatSession[], s: ChatSession): ChatSession[] {
  return normaliseSessions([s, ...list.filter((x) => x.id !== s.id)]);
}

/** "Today 14:05", "Yesterday 09:30" or "Dec 23, 18:20" (24-hour clock; `timeZone` is only for tests). */
export function formatWhen(ts: number, now: number, timeZone?: string): string {
  if (!ts) return "Earlier";
  const hm = new Date(ts).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone });
  const day = (t: number) => new Date(t).toLocaleDateString("en-CA", { timeZone });
  if (day(ts) === day(now)) return `Today ${hm}`;
  if (day(ts) === day(now - 86_400_000)) return `Yesterday ${hm}`;
  const md = new Date(ts).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone });
  return `${md}, ${hm}`;
}

/** Reads and writes the saved chats. If the browser will not store anything, it keeps them in memory for this visit instead. */
export class HistoryStore {
  private memory: ChatSession[] = [];
  private storage: StorageLike | null;
  persistent: boolean;

  constructor(storage: StorageLike | null | undefined) {
    this.storage = HistoryStore.usable(storage);
    this.persistent = this.storage !== null;
  }

  private static usable(s: StorageLike | null | undefined): StorageLike | null {
    if (!s) return null;
    try { s.setItem("__pulserank_probe__", "1"); s.removeItem("__pulserank_probe__"); return s; } catch { return null; }
  }

  load(): ChatSession[] {
    if (!this.storage) return [...this.memory];
    try { return parseSessions(this.storage.getItem(HISTORY_KEY)); } catch { return [...this.memory]; }
  }

  /** Returns true when the chats were really written. A full browser store drops the oldest chats until it fits. */
  save(list: readonly ChatSession[]): boolean {
    let next = normaliseSessions(list);
    this.memory = next;
    if (!this.storage) return false;
    for (;;) {
      try { this.storage.setItem(HISTORY_KEY, JSON.stringify(next)); return true; } catch {
        if (next.length === 0) { this.persistent = false; this.storage = null; return false; }
        next = next.slice(0, -1);
      }
    }
  }

  upsert(s: ChatSession): ChatSession[] { const next = upsertSession(this.load(), s); this.save(next); return next; }
  remove(id: string): ChatSession[] { const next = this.load().filter((x) => x.id !== id); this.save(next); return next; }
  clear(): void {
    this.memory = [];
    try { this.storage?.removeItem(HISTORY_KEY); } catch { /* nothing to do */ }
  }
}

let shared: HistoryStore | null = null;
/** The store the app uses: the browser's localStorage when it works, otherwise memory. */
export function defaultStore(): HistoryStore {
  if (shared) return shared;
  let ls: StorageLike | null = null;
  try { ls = typeof window !== "undefined" ? window.localStorage : null; } catch { ls = null; }
  shared = new HistoryStore(ls);
  return shared;
}

/** For tests: forget the shared store so the next call looks at the browser storage again. */
export function resetDefaultStore(): void { shared = null; }
