// The assistant the chat box uses. Live wallet scans and the owner's fixed yield wording always stay local; other
// questions go to the server-side model when one is configured, and fall back to the built-in engine otherwise.
import { detectLang } from "./language";
import { isYieldQuestion } from "./knowledge";
import { runAssistant, wantsDiagnosis, type AssistantContext, type AssistantReply, type ThinkStep } from "./engine";
import { askRemote } from "./remote";
import { getViewContext } from "./viewContext";

export interface SmartDeps {
  ask?: typeof askRemote;
  local?: typeof runAssistant;
  viewContext?: () => Record<string, unknown> | null;
}

export async function runSmartAssistant(
  question: string,
  ctx: AssistantContext,
  onUpdate: (steps: ThinkStep[]) => void,
  deps: SmartDeps = {},
): Promise<AssistantReply> {
  const local = deps.local ?? runAssistant;
  if (wantsDiagnosis(question) || isYieldQuestion(question)) return local(question, ctx, onUpdate);

  const started = performance.now();
  let remote: { answer: string } | null = null;
  try {
    remote = await (deps.ask ?? askRemote)(question, (deps.viewContext ?? getViewContext)(), detectLang(question));
  } catch {
    remote = null;
  }
  if (!remote) return local(question, ctx, onUpdate);       // no key, no route, timeout, error: the usual assistant, nothing shown

  const ms = Math.round(performance.now() - started);
  const steps: ThinkStep[] = [{ label: "Answered by the PulseRank AI service", status: "ok", ms }];
  onUpdate(steps);
  return { text: remote.answer, actions: [], suggestions: [], steps, totalMs: ms, usedChain: false };
}
