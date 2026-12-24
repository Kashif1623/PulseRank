// POST /api/chat: the PulseRank assistant's optional server-side brain (Vercel Function, Web handler style).
// Set OPENAI_API_KEY or GROQ_API_KEY in the Vercel project settings (server side only, never a VITE_ variable).
// Without a key this answers 503 and the app falls back to its built-in assistant by itself.
import { handleChat } from "./_chatCore";

export async function POST(request: Request): Promise<Response> {
  return handleChat(request, process.env);
}

const notAllowed = (): Response =>
  new Response(JSON.stringify({ ok: false, error: "method_not_allowed" }), { status: 405, headers: { allow: "POST", "content-type": "application/json; charset=utf-8" } });
export const GET = notAllowed;
export const PUT = notAllowed;
export const PATCH = notAllowed;
export const DELETE = notAllowed;
export const OPTIONS = notAllowed;
