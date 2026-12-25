// Optional server-side brain. The browser asks /api/chat; if there is no key on the server, the route does not exist
// (local dev, previews) or anything at all goes wrong, this returns null and the built-in assistant answers instead.
// It never throws and never shows an error.

export const CHAT_ENDPOINT = "/api/chat";
export const REMOTE_TIMEOUT_MS = 9_000;
export const NOT_AVAILABLE_FOR_MS = 10 * 60_000;   // not configured / no such route: do not ask again for 10 minutes
export const FAILED_FOR_MS = 60_000;               // a failure: try again after a minute

/** One earlier message of the conversation, in the shape the server expects. */
export interface ChatTurn { role: "user" | "assistant"; content: string }
export const HISTORY_MESSAGES = 8;
export const HISTORY_CHARS = 600;

/** The last 8 non-empty earlier messages, each cut to 600 characters. */
export function recentHistory(turns: readonly ChatTurn[]): ChatTurn[] {
  return turns
    .filter((t) => (t.role === "user" || t.role === "assistant") && t.content.trim() !== "")
    .slice(-HISTORY_MESSAGES)
    .map((t) => ({ role: t.role, content: t.content.trim().slice(0, HISTORY_CHARS) }));
}

export interface RemoteDeps { fetchImpl?: typeof fetch; now?: () => number; timeoutMs?: number; endpoint?: string }

let skipUntil = 0;
export function resetRemoteState(): void { skipUntil = 0; }

export async function askRemote(question: string, context: Record<string, unknown> | null, lang: string, history: readonly ChatTurn[] = [], deps: RemoteDeps = {}): Promise<{ answer: string } | null> {
  const now = deps.now ?? Date.now;
  if (now() < skipUntil) return null;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), deps.timeoutMs ?? REMOTE_TIMEOUT_MS);
  try {
    const res = await (deps.fetchImpl ?? fetch)(deps.endpoint ?? CHAT_ENDPOINT, {
      method: "POST", signal: ctl.signal, credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ question: question.slice(0, 1000), context, lang, history: recentHistory(history) }),
    });
    if (res.status === 503 || res.status === 404 || res.status === 405) { skipUntil = now() + NOT_AVAILABLE_FOR_MS; return null; }
    if (!res.ok) { skipUntil = now() + FAILED_FOR_MS; return null; }
    const data = (await res.json()) as { ok?: unknown; answer?: unknown };
    if (data.ok === true && typeof data.answer === "string" && data.answer.trim()) { skipUntil = 0; return { answer: data.answer.trim() }; }
    skipUntil = now() + FAILED_FOR_MS;
    return null;
  } catch {
    skipUntil = now() + FAILED_FOR_MS;
    return null;
  } finally {
    clearTimeout(timer);
  }
}
