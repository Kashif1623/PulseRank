# PulseRank AI assistant

The chat box answers in two ways and always has a working one.

1. **Built in (always available).** The local knowledge engine and live wallet scans (`src/ai/engine.ts`). Live scans and the
   fixed yield wording always stay here.
2. **Server model (optional).** `POST /api/chat` (`api/chat.ts`, a Vercel Function). It is used only when a key is set on the
   server. If it is not configured, does not exist (local dev, previews), fails or is slow, the chat silently uses the built-in
   assistant. No error banner is shown. A "not configured" or "no such route" answer is remembered for 10 minutes so the browser
   does not keep asking; any other failure is retried after a minute.

## Turning the model on
In the Vercel project settings add **one** of these as an environment variable (never with a `VITE_` prefix; it is read only by
the function and is not in the browser bundle):

| Variable | Meaning |
|---|---|
| `OPENAI_API_KEY` | Uses `https://api.openai.com/v1/chat/completions` (model `gpt-4o-mini` unless `OPENAI_MODEL` is set). Used first when more than one key is set (order: OpenAI, then Groq, then Gemini). |
| `GROQ_API_KEY` | Uses `https://api.groq.com/openai/v1/chat/completions` (model `llama-3.3-70b-versatile` unless `GROQ_MODEL` is set; the larger model understands Roman Urdu, Urdu and follow-up questions far better than the small one). |
| `GEMINI_API_KEY` | Uses Google's native Gemini API: `POST https://generativelanguage.googleapis.com/v1beta/models/<model>:generateContent` (model `gemini-2.5-flash` unless `GEMINI_MODEL` is set; the model name is URL-encoded in the path). The key is sent in the `x-goog-api-key` header and never appears in the URL. The request is the native format: `systemInstruction`, `contents` (earlier assistant messages become role `model`; leading model turns are dropped and neighbouring turns of one role are joined, because Gemini wants a conversation that starts with the user and alternates) and `generationConfig` with `temperature` 0.2 and `maxOutputTokens` 1024. For 2.5 Flash and 2.5 Flash-Lite it also sends `thinkingConfig: { thinkingBudget: 0 }`, so hidden thinking tokens cannot use up the budget and answers are fast; other models (2.5 Pro cannot run without thinking) get only the larger budget. The text is read from `candidates[0].content.parts` and cut to 2,000 characters. Google's OpenAI-compatible endpoint is not used. |

## What the function accepts and returns
`POST` with `content-type: application/json` and `{ "question": string (1 to 1000 chars), "context"?: object, "lang"?: "en" | "roman" | "ur", "history"?: [{ "role": "user" | "assistant", "content": string }] }`.
`history` is the conversation so far: only the last 8 messages are used, each cleaned and cut to 600 characters; anything that is not a user or assistant text message (a forged `system` message, for example) is dropped.
Any other method is `405` with `Allow: POST`. Requests over 32 KB are `413` (room for eight Urdu messages, where each letter takes 2 or more bytes). The page `context` is reduced to plain data (depth 4, up to
40 keys and 30 list items, strings cut at 300 characters, keys limited to letters, digits and `_`) and dropped if it is still over 6 KB.
At most 12 requests a minute per address (`429`). Answers are `{ "ok": true, "answer": "...", "provider": "openai" | "groq" }`; a missing key is
`503 not_configured`; any provider problem is `502 upstream_failed` with no detail and never the key.

## One file on purpose
`api/chat.ts` contains everything (the logic and the `(req, res)` entry point). `package.json` says `"type": "module"`, where Node refuses a relative import written without a file extension, and the earlier two-file version failed on Vercel with `FUNCTION_INVOCATION_FAILED`. A test transpiles the file the way a serverless builder does and loads it in real Node ES-module mode.

## What the model is told
A system prompt that tells it to answer in the language and tone of the latest message (English, Roman Urdu or Urdu), to use the whole conversation to understand follow-ups, to explain with concrete examples (missed heartbeats, a stream waiting to be settled, a wallet low on USDC on Arc, one payer funding most of the counted work) instead of asking for a wallet scan unless the person wants their own wallet checked, and to keep to these facts only, plus a separate message of read-only page data that it is told is untrusted and must
never be obeyed:
- PulseRank is a pay-while-alive USDC streaming escrow and reputation protocol for AI agents on Arc.
- Built by Malik Kashif (@MalikKashif1600), Arc House Architect and Chapter Contributor for Arc Pakistan.
- V2.3 is live on Arc Mainnet (chain 5042); USDC is the gas token; EURC works through the Peach V2 swap (EURC <-> USDC).
- V3 Agent Passports are on **testnet only** (Base Sepolia 84532, Arc Testnet 5042002), pending an independent audit and a multisig
  owner (`docs/V3-MAINNET-CHECKLIST.md`); they are not audited.
- Rules: no invented numbers, addresses or agents; never call V3 live on mainnet, audited or safe; no financial advice.

On an Agent Passport page the data message holds that page's facts (agent, counted work, score state, client concentration, Aevum
result, health) so questions about "this agent" are answered from what the page shows. Internal test agents are never described.

## When the server model does not answer
The built-in assistant answers, and it now treats "give me an example" / "masla kesa" / "maslan" / "koi ek masla batao" as questions to explain (a short list of concrete problems it can catch), not as a request to scan a wallet. Real requests about your own wallet ("scan my wallet", "mera masla check karo", an address) still run the live scan. A server answer is shown plainly, without a "thinking" timing badge.

## Tests
`bun test tests/ai` covers the function's validation, provider selection, the exact upstream request, failures and timeouts, the rate
limit, that the key never appears in client source, the browser client's quiet failures, and the automatic fallback.
**Not tested live:** no real model was called (no key was configured here), so answer quality and the deployed Vercel route are untested.

## Logging
When a provider answers with an error, the function logs exactly one line, `pulserank chat upstream <provider> <status>` (for example `pulserank chat upstream gemini 400`), and returns `502 {"ok":false,"error":"upstream_failed"}`. It never logs the key, the question, the page data or the provider's error text. That line is what to look for in the Vercel function logs.

## Chat history (this browser only)
The chat keeps its conversations in the browser's `localStorage` (key `pulserank_chat_sessions_v1`). There is no login and no server database, and nothing is sent anywhere because of it.
- **Saved:** the 20 most recent chats. Each has a short title taken from the first question, the time of its last message, and its messages (the newest 60, each cut to 4,000 characters). The welcome line and unfinished replies are not saved, and a chat with no question yet is not saved.
- **Controls:** **History** opens the list (title, date and time, message count). One tap resumes a chat; opening a chat does not move it up the list. The bin deletes one chat. **Clear all** asks for confirmation first. **New chat** starts a fresh thread and keeps the current one. Both buttons wait while a reply is being written.
- **Safe by design:** corrupt or hand-edited data is ignored (bad entries are dropped, the rest kept). If the browser's storage is full, the oldest chats are dropped until the rest fit. If the browser refuses storage altogether (private mode, blocked cookies), chats are kept in memory for the visit and the list says they last only until the tab is closed.
- **Privacy:** chats are on this device only. Clearing the browser's site data also clears them.
