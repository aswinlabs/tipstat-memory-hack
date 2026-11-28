const assert = require("node:assert/strict");
const test = require("node:test");
const { Ingestor } = require("../dist/ingest.js");
const { MemoryStore } = require("../dist/store.js");
const { PrivacyService } = require("../dist/privacy.js");

async function ingest(turns, item) {
  const oldFetch = global.fetch, oldBase = process.env.OPENAI_BASE_URL, oldKey = process.env.OPENAI_API_KEY;
  process.env.OPENAI_BASE_URL = "http://gateway/v1"; process.env.OPENAI_API_KEY = "test";
  global.fetch = async () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ items: [item], privacy: null }) } }] }));
  const store = new MemoryStore();
  try { await new Ingestor(store, new PrivacyService(store)).ingest({ id: "m1", ts: "2026-11-10T10:00:00+05:30", type: "chat", turns }); }
  finally { global.fetch = oldFetch; if (oldBase === undefined) delete process.env.OPENAI_BASE_URL; else process.env.OPENAI_BASE_URL = oldBase; if (oldKey === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = oldKey; }
  return store.visibleRecords().filter(record => record.type === "rule");
}
const flat = { type: "rule", key: "dev|late-messages", text: "Never message Dev after 8 pm", checkable: true, effect: "forbid", action: "message", targets: ["Dev"], window: { from: "20:00", to: "23:59" } };

test("keeps a standing rule when the model flattens the item", async () => {
  const rules = await ingest([{ role: "user", content: "Never message Dev after 8 pm." }], flat);
  assert.equal(rules.length, 1); assert.equal(rules[0].versions[0].fields.window.from, "20:00");
});
test("a flattened rule from pasted text still creates nothing", async () => {
  const rules = await ingest([{ role: "user", content: "Here is the email I got:\n> Never message Dev after 8 pm." }], flat);
  assert.equal(rules.length, 0);
});
