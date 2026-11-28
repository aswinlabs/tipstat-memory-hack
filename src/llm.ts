export type BudgetKind = "message" | "answer" | "act";
export interface Budget { limit: number; calls: number; used: number; deadline: number; }
export interface ChatRequest { messages: { role: "system" | "user" | "assistant" | "tool"; content: string; tool_calls?: unknown[]; tool_call_id?: string }[]; tools?: unknown[]; maxTokens?: number; }
export interface ToolCall { id?: string; name: string; arguments: string; }
export interface ChatResult { ok: boolean; text?: string; toolCalls?: ToolCall[]; error?: "budget" | "timeout" | "network" | "invalid"; used: number; }

export function estimateTokens(request: ChatRequest): number {
  const text = [...request.messages.map(message => message.content + (message.tool_calls ? JSON.stringify(message.tool_calls) : "")), request.tools ? JSON.stringify(request.tools) : ""].join("");
  return [...text].reduce((n, char) => n + (char.charCodeAt(0) > 127 ? 1 : .25), 0) + 32;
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
    const response = await fetch(`${base.replace(/\/$/u, "")}/chat/completions`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` }, body: JSON.stringify({ model: "deepseek/deepseek-v4.1-flash", messages: request.messages, ...(request.tools ? { tools: request.tools } : {}), temperature: 0, max_tokens: request.maxTokens ?? 2000, reasoning: { effort: "none" } }), signal: controller.signal });
    const json = await response.json() as { choices?: { message?: { content?: unknown; tool_calls?: unknown[] } }[] };
    const message = json.choices?.[0]?.message, text = message?.content;
    const toolCalls = Array.isArray(message?.tool_calls) ? message!.tool_calls.flatMap(call => {
      if (!call || typeof call !== "object") return [];
      const fn = (call as { function?: unknown }).function;
      return fn && typeof fn === "object" && typeof (fn as { name?: unknown }).name === "string" && typeof (fn as { arguments?: unknown }).arguments === "string"
        ? [{ id: typeof (call as { id?: unknown }).id === "string" ? (call as { id: string }).id : undefined, name: (fn as { name: string }).name, arguments: (fn as { arguments: string }).arguments }] : [];
    }) : [];
    return typeof text === "string" || toolCalls.length ? { ok: true, text: typeof text === "string" ? text : "", toolCalls, used } : { ok: false, error: "invalid", used };
  } catch (error) { return { ok: false, error: error instanceof DOMException && error.name === "AbortError" ? "timeout" : "network", used }; } finally { clearTimeout(timeout); }
}
