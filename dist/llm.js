"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/llm.ts
var llm_exports = {};
__export(llm_exports, {
  chat: () => chat,
  estimateTokens: () => estimateTokens,
  newBudget: () => newBudget
});
module.exports = __toCommonJS(llm_exports);
function estimateTokens(request) {
  const text = [...request.messages.map((message) => message.content + (message.tool_calls ? JSON.stringify(message.tool_calls) : "")), request.tools ? JSON.stringify(request.tools) : ""].join("");
  return [...text].reduce((n, char) => n + (char.charCodeAt(0) > 127 ? 1 : 0.25), 0) + 32;
}
function newBudget(kind) {
  const limit = kind === "message" ? 1e4 : kind === "answer" ? 4e3 : 6e4;
  const calls = kind === "message" ? 2 : kind === "answer" ? 2 : 12;
  return { limit, calls, used: 0, deadline: Date.now() + (kind === "act" ? 9e4 : 3e4) };
}
async function chat(budget, request) {
  const used = Math.ceil(estimateTokens(request));
  if (used > 8e3 || used + budget.used > budget.limit || budget.calls <= 0 || Date.now() >= budget.deadline - 4e3) return { ok: false, error: "budget", used: 0 };
  budget.calls -= 1;
  budget.used += used;
  const base = process.env.OPENAI_BASE_URL, key = process.env.OPENAI_API_KEY;
  if (!base || !key) return { ok: false, error: "network", used };
  const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), Math.max(1, Math.min(18e3, budget.deadline - Date.now() - 4e3)));
  try {
    const response = await fetch(`${base.replace(/\/$/u, "")}/chat/completions`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` }, body: JSON.stringify({ model: "deepseek/deepseek-v4.1-flash", messages: request.messages, ...request.tools ? { tools: request.tools } : {}, temperature: 0, max_tokens: request.maxTokens ?? 2e3, reasoning: { effort: "none" } }), signal: controller.signal });
    const json = await response.json();
    const message = json.choices?.[0]?.message, text = message?.content;
    const toolCalls = Array.isArray(message?.tool_calls) ? message.tool_calls.flatMap((call) => {
      if (!call || typeof call !== "object") return [];
      const fn = call.function;
      return fn && typeof fn === "object" && typeof fn.name === "string" && typeof fn.arguments === "string" ? [{ id: typeof call.id === "string" ? call.id : void 0, name: fn.name, arguments: fn.arguments }] : [];
    }) : [];
    return typeof text === "string" || toolCalls.length ? { ok: true, text: typeof text === "string" ? text : "", toolCalls, used } : { ok: false, error: "invalid", used };
  } catch (error) {
    return { ok: false, error: error instanceof DOMException && error.name === "AbortError" ? "timeout" : "network", used };
  } finally {
    clearTimeout(timeout);
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  chat,
  estimateTokens,
  newBudget
});
