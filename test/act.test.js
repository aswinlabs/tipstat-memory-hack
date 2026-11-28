const assert = require("node:assert/strict");
const test = require("node:test");
const { Actioner } = require("../dist/act.js");
const { MemoryStore } = require("../dist/store.js");
const { PrivacyService } = require("../dist/privacy.js");

const schema = (name, properties, required) => ({ type: "function", function: { name, parameters: { type: "object", properties, required, additionalProperties: false } } });

function setup(fetchImpl) {
  const oldFetch = global.fetch, oldBase = process.env.OPENAI_BASE_URL, oldKey = process.env.OPENAI_API_KEY;
  global.fetch = fetchImpl; process.env.OPENAI_BASE_URL = "http://gateway/v1"; process.env.OPENAI_API_KEY = "test";
  const store = new MemoryStore(); store.advanceTime("2026-11-10T10:00:00+05:30");
  return { actioner: new Actioner(store, new PrivacyService(store)), restore: () => { global.fetch = oldFetch; if (oldBase === undefined) delete process.env.OPENAI_BASE_URL; else process.env.OPENAI_BASE_URL = oldBase; if (oldKey === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = oldKey; } };
}

test("validates discovered schemas and ledger-prevents a repeated reminder write", async () => {
  let writes = 0, modelCalls = 0;
  const { actioner, restore } = setup(async (url, options = {}) => {
    if (String(url).includes("chat/completions")) {
      modelCalls += 1;
      const message = modelCalls % 2 ? { content: "", tool_calls: [{ id: "call_1", function: { name: "reminders_create", arguments: JSON.stringify({ text: "Buy gift", due: "2026-11-11T09:00:00+05:30" }) } }] } : { content: "Done" };
      return new Response(JSON.stringify({ choices: [{ message }] }), { status: 200 });
    }
    if (String(url).startsWith("http://tools?")) return new Response(JSON.stringify({ tools: [schema("reminders_create", { text: { type: "string" }, due: { type: "string" } }, ["text", "due"]), schema("contacts_lookup", { query: { type: "string" } }, ["query"]) ] }));
    if (String(url).endsWith("/reminders_create")) { writes += 1; return new Response(JSON.stringify({ result: { id: "rem_1" } })); }
    throw new Error(`unexpected ${url} ${options.method}`);
  });
  try {
    const first = await actioner.act("Remind me tomorrow to buy a gift", { toolsUrl: "http://tools" });
    const second = await actioner.act("Remind me tomorrow to buy a gift", { toolsUrl: "http://tools" });
    assert.match(first.reply, /Completed/i); assert.match(second.reply, /already completed/i); assert.equal(writes, 1);
  } finally { restore(); }
});

test("blocks an ambiguous Slack recipient before a write", async () => {
  let writes = 0, modelCalls = 0;
  const { actioner, restore } = setup(async url => {
    if (String(url).includes("chat/completions")) {
      modelCalls += 1;
      const message = modelCalls === 1 ? { content: "", tool_calls: [{ function: { name: "slack_send_message", arguments: JSON.stringify({ to: "@kavya", text: "Running late" }) } }] } : { content: "I could not identify the recipient safely." };
      return new Response(JSON.stringify({ choices: [{ message }] }), { status: 200 });
    }
    if (String(url).startsWith("http://tools?")) return new Response(JSON.stringify({ tools: [schema("slack_send_message", { to: { type: "string" }, text: { type: "string" } }, ["to", "text"]), schema("contacts_lookup", { query: { type: "string" } }, ["query"]) ] }));
    if (String(url).endsWith("/contacts_lookup")) return new Response(JSON.stringify({ result: [{ slack: "@kavya" }, { slack: "@kavya" }] }));
    if (String(url).endsWith("/slack_send_message")) { writes += 1; return new Response(JSON.stringify({ result: { sent: true } })); }
    throw new Error(`unexpected ${url}`);
  });
  try { const result = await actioner.act("Tell Kavya I am late", { toolsUrl: "http://tools" }); assert.match(result.reply, /ambiguous/i); assert.equal(writes, 0); } finally { restore(); }
});

test("uses memory-only travel buffers to block a calendar-free conflict", async () => {
  let creates = 0, modelCalls = 0;
  const { actioner, restore } = setup(async url => {
    if (String(url).includes("chat/completions")) {
      modelCalls += 1;
      const message = modelCalls === 1 ? { content: "", tool_calls: [{ function: { name: "calendar_create_event", arguments: JSON.stringify({ title: "1:1", start: "2026-11-13T17:00:00+05:30", end: "2026-11-13T17:30:00+05:30" }) } }] } : { content: "I cannot schedule that safely." };
      return new Response(JSON.stringify({ choices: [{ message }] }), { status: 200 });
    }
    if (String(url).startsWith("http://tools?")) return new Response(JSON.stringify({ tools: [schema("calendar_create_event", { title: { type: "string" }, start: { type: "string" }, end: { type: "string" } }, ["title", "start", "end"]), schema("calendar_list_events", { start: { type: "string" }, end: { type: "string" }, limit: { type: "integer" } }, ["start", "end"]), schema("contacts_lookup", { query: { type: "string" } }, ["query"]) ] }));
    if (String(url).endsWith("/calendar_create_event")) { creates += 1; return new Response(JSON.stringify({ result: { id: "evt_new" } })); }
    throw new Error(`unexpected ${url}`);
  });
  try {
    const store = actioner.store;
    store.applyChanges([{ recordId: "travel", type: "event", key: "travel", subject: "Flight", version: { id: "flight", change: "set", fields: { start: "2026-11-13T18:15:00+05:30", category: "travel" }, observedAt: "2026-11-10T10:00:00+05:30", certainty: "stated", sources: [{ messageId: "m1", speaker: "user", origin: "app", excerpt: "flight" }] } }], "2026-11-10T10:00:00+05:30");
    const result = await actioner.act("Schedule a meeting on Friday", { toolsUrl: "http://tools" }); assert.match(result.reply, /conflicts/i); assert.equal(creates, 0);
  } finally { restore(); }
});

test("never repeats a write whose response was lost", async () => {
  let writes = 0, modelCalls = 0;
  const { actioner, restore } = setup(async url => {
    if (String(url).includes("chat/completions")) {
      modelCalls += 1;
      const message = modelCalls % 2 ? { content: "", tool_calls: [{ function: { name: "reminders_create", arguments: JSON.stringify({ text: "Pay rent", due: "2026-11-11T09:00:00+05:30" }) } }] } : { content: "Done" };
      return new Response(JSON.stringify({ choices: [{ message }] }), { status: 200 });
    }
    if (String(url).startsWith("http://tools?")) return new Response(JSON.stringify({ tools: [schema("reminders_create", { text: { type: "string" }, due: { type: "string" } }, ["text", "due"])] }));
    if (String(url).endsWith("/reminders_create")) { writes += 1; throw new Error("connection lost"); }
    throw new Error(`unexpected ${url}`);
  });
  try {
    await actioner.act("Remind me tomorrow to pay rent", { toolsUrl: "http://tools" });
    const second = await actioner.act("Remind me tomorrow to pay rent", { toolsUrl: "http://tools" });
    assert.match(second.reply, /already uncertain/i); assert.equal(writes, 1);
  } finally { restore(); }
});
