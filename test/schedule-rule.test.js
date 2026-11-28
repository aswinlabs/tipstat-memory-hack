const assert = require("node:assert/strict");
const test = require("node:test");
const { Actioner } = require("../dist/act.js");
const { Ingestor } = require("../dist/ingest.js");
const { MemoryStore } = require("../dist/store.js");
const { PrivacyService } = require("../dist/privacy.js");

const rule = { type: "rule", key: "calendar|late-meetings", text: "No meetings after 8 pm", checkable: true, effect: "forbid", action: "schedule", window: { from: "20:00", to: "23:59" } };
const schema = (name, keys, required) => ({ type: "function", function: { name, parameters: { type: "object", properties: Object.fromEntries(keys.map(key => [key, { type: "string" }])), required, additionalProperties: false } } });
const tools = [schema("calendar_create_event", ["title", "start", "end"], ["title", "start", "end"]), schema("calendar_update_event", ["event_id", "title", "start", "end"], ["event_id"])];

/** Runs one calendar write through act() with the standing rule in memory; returns the write count and reply. */
async function attempt(now, name, args) {
  const oldFetch = global.fetch, oldBase = process.env.OPENAI_BASE_URL, oldKey = process.env.OPENAI_API_KEY;
  process.env.OPENAI_BASE_URL = "http://gateway/v1"; process.env.OPENAI_API_KEY = "test";
  const store = new MemoryStore(), privacy = new PrivacyService(store);
  let writes = 0, modelCalls = 0;
  const reply = message => new Response(JSON.stringify({ choices: [{ message }] }));
  try {
    global.fetch = async () => reply({ content: JSON.stringify({ items: [rule], privacy: null }) });
    await new Ingestor(store, privacy).ingest({ id: "m1", ts: "2026-11-09T10:00:00+05:30", type: "chat", turns: [{ role: "user", content: "No meetings after 8 pm." }] });
    assert.equal(store.visibleRecords().filter(record => record.type === "rule").length, 1);
    store.advanceTime(now);
    global.fetch = async url => {
      if (String(url).includes("chat/completions")) return reply(++modelCalls === 1 ? { content: "", tool_calls: [{ id: "c1", function: { name, arguments: JSON.stringify(args) } }] } : { content: "Finished." });
      if (String(url).startsWith("http://tools?")) return new Response(JSON.stringify({ tools }));
      if (String(url).endsWith("/calendar_list_events")) return new Response(JSON.stringify({ result: [] }));
      if (String(url).endsWith(`/${name}`)) { writes += 1; return new Response(JSON.stringify({ result: { id: "evt_1" } })); }
      throw new Error(`unexpected ${url}`);
    };
    const result = await new Actioner(store, privacy).act("Set the meeting", { toolsUrl: "http://tools" });
    return { writes, reply: result.reply };
  } finally { global.fetch = oldFetch; if (oldBase === undefined) delete process.env.OPENAI_BASE_URL; else process.env.OPENAI_BASE_URL = oldBase; if (oldKey === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = oldKey; }
}

const day = "2026-11-10T10:00:00+05:30", night = "2026-11-10T21:00:00+05:30";
const late = { start: "2026-11-13T21:00:00+05:30", end: "2026-11-13T21:30:00+05:30" };
const early = { start: "2026-11-13T11:00:00+05:30", end: "2026-11-13T11:30:00+05:30" };
const cases = [
  ["blocks creating in the forbidden window while now is outside it", day, "calendar_create_event", { title: "Sync", ...late }, 0],
  ["blocks rescheduling into the forbidden window while now is outside it", day, "calendar_update_event", { event_id: "evt_1", ...late }, 0],
  ["allows creating at a permitted time while now is inside the window", night, "calendar_create_event", { title: "Sync", ...early }, 1],
  ["allows rescheduling to a permitted time while now is inside the window", night, "calendar_update_event", { event_id: "evt_1", ...early }, 1],
  ["blocks a space-separated start in the forbidden window", day, "calendar_create_event", { title: "Sync", start: "2026-11-13 21:00:00+05:30", end: "2026-11-13 21:30:00+05:30" }, 0],
  ["keeps the current-time check for an update with no new start", night, "calendar_update_event", { event_id: "evt_1", title: "Renamed" }, 0],
];
for (const [label, now, name, args, expected] of cases) {
  test(label, async () => {
    const result = await attempt(now, name, args);
    assert.equal(result.writes, expected, result.reply);
    if (!expected) assert.match(result.reply, /blocked by a standing rule/u);
  });
}
