export type BudgetKind = "message" | "answer" | "act";
export interface Budget { limit: number; calls: number; used: number; deadline: number; }
export interface ChatRequest { messages: { role: "system" | "user"; content: string }[]; maxTokens?: number; }
export interface ChatResult { ok: boolean; text?: string; error?: "budget" | "timeout" | "network" | "invalid"; used: number; }

export function estimateTokens(request: ChatRequest): number {
  return request.messages.reduce((total, message) => total + [...message.content].reduce((n, char) => n + (char.charCodeAt(0) > 127 ? 1 : .25), 0), 0) + 32;
}
export function newBudget(kind: BudgetKind): Budget {
  const limit = kind === "message" ? 10_000 : kind === "answer" ? 4_000 : 60_000;
  const calls = kind === "message" ? 2 : kind === "answer" ? 2 : 12;
  return { limit, calls, used: 0, deadline: Date.now() + (kind === "act" ? 90_000 : 30_000) };
}
export async function chat(budget: Budget, request: ChatRequest): Promise<ChatResult> {
  const used = Math.ceil(estimateTokens(request));
  if (used > 8_000 || used + budget.used > budget.limit || budget.calls <= 0 || Date.now() >= budget.deadline - 4_000) return { ok: false, error: "budget", used: 0 };
  budget.calls -= 1; budget.used += used;
  const base = process.env.OPENAI_BASE_URL, key = process.env.OPENAI_API_KEY;
  if (!base || !key) return { ok: false, error: "network", used };
  const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), Math.max(1, Math.min(18_000, budget.deadline - Date.now() - 4_000)));
  try {
    const response = await fetch(`${base.replace(/\/$/u, "")}/chat/completions`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` }, body: JSON.stringify({ model: "deepseek/deepseek-v4.1-flash", messages: request.messages, temperature: 0, max_tokens: request.maxTokens ?? 2000, reasoning: { effort: "none" } }), signal: controller.signal });
    const json = await response.json() as { choices?: { message?: { content?: unknown } }[] };
    const text = json.choices?.[0]?.message?.content;
    return typeof text === "string" ? { ok: true, text, used } : { ok: false, error: "invalid", used };
  } catch (error) { return { ok: false, error: error instanceof DOMException && error.name === "AbortError" ? "timeout" : "network", used }; } finally { clearTimeout(timeout); }
}
