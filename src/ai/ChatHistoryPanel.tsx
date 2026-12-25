import { useState } from "react";
import { Trash2 } from "lucide-react";
import { formatWhen, type ChatSession } from "./chatHistory";

const T = { accent: "#0284c7", ink: "#0f172a", muted: "#475569", subtle: "#94a3b8", border: "rgba(14,165,233,0.20)", danger: "#b91c1c" };

interface Props {
  sessions: ChatSession[];
  /** False when the browser would not let us save: chats then last only until this tab is closed. */
  persistent: boolean;
  onOpen: (s: ChatSession) => void;
  onDelete: (id: string) => void;
  onClearAll: () => void;
}

/** The list of saved chats: open one with a tap, delete one with its bin, or clear everything after a simple confirmation. */
export function ChatHistoryPanel({ sessions, persistent, onOpen, onDelete, onClearAll }: Props) {
  const [confirming, setConfirming] = useState(false);
  const [now] = useState(() => Date.now());

  return (
    <div className="flex flex-col" style={{ minHeight: 120 }}>
      <div className="flex items-center justify-between gap-2 mb-2">
        <p className="text-xs font-semibold" style={{ color: T.ink }}>Saved chats ({sessions.length})</p>
        {sessions.length > 0 && !confirming && (
          <button onClick={() => setConfirming(true)} className="text-[11px] font-semibold px-2 min-h-8 rounded-lg" style={{ color: T.danger }}>
            Clear all
          </button>
        )}
      </div>

      {confirming && (
        <div role="alertdialog" aria-label="Confirm clear all chats" className="rounded-xl p-2.5 mb-2 text-xs"
          style={{ background: "rgba(254,226,226,0.7)", border: "1px solid rgba(239,68,68,0.3)", color: T.ink }}>
          <p className="mb-2">Delete all {sessions.length} saved {sessions.length === 1 ? "chat" : "chats"}? This cannot be undone.</p>
          <div className="flex gap-2">
            <button onClick={() => { setConfirming(false); onClearAll(); }} className="text-xs font-semibold px-3 min-h-9 rounded-lg text-white" style={{ background: T.danger }}>Delete all</button>
            <button onClick={() => setConfirming(false)} className="text-xs font-semibold px-3 min-h-9 rounded-lg" style={{ border: `1px solid ${T.border}`, color: T.muted }}>Cancel</button>
          </div>
        </div>
      )}

      {sessions.length === 0 ? (
        <p className="text-xs py-6 text-center" style={{ color: T.subtle }}>No saved chats yet. Your conversations will appear here.</p>
      ) : (
        <ul className="space-y-1.5 overflow-y-auto pr-1" style={{ maxHeight: "min(300px, 38vh)" }}>
          {sessions.map((s) => (
            <li key={s.id} className="flex items-stretch gap-1">
              <button onClick={() => onOpen(s)} aria-label={`Open chat: ${s.title}`}
                className="flex-1 min-w-0 text-left rounded-xl px-3 py-2" style={{ background: "rgba(255,255,255,0.85)", border: `1px solid ${T.border}` }}>
                <span dir="auto" className="block text-xs font-semibold truncate" style={{ color: T.ink }}>{s.title}</span>
                <span className="block text-[11px] whitespace-nowrap" style={{ color: T.subtle }}>
                  {formatWhen(s.updatedAt, now)} · {s.messages.length} {s.messages.length === 1 ? "message" : "messages"}
                </span>
              </button>
              <button onClick={() => onDelete(s.id)} aria-label={`Delete chat: ${s.title}`}
                className="shrink-0 w-10 flex items-center justify-center rounded-xl" style={{ border: `1px solid ${T.border}`, color: T.muted, background: "rgba(255,255,255,0.85)" }}>
                <Trash2 size={14} />
              </button>
            </li>
          ))}
        </ul>
      )}

      <p className="text-[11px] mt-2" style={{ color: T.subtle }}>
        {persistent ? "Saved only on this device, in this browser." : "This browser would not let us save, so chats last only until this tab is closed."}
      </p>
    </div>
  );
}
