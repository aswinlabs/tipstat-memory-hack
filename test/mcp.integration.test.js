const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const test = require("node:test");

const port = 45500 + Math.floor(Math.random() * 1000);
let world;
async function rpc(method, params, id) {
  const response = await fetch(`http://127.0.0.1:${port}/mcp`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id, method, params }) });
  return { body: await response.json(), session: response.headers.get("mcp-session-id") };
}

test.before(async () => {
  world = spawn("python3", ["-m", "world.server", "--port", String(port), "--persona", "data/dev/persona_a", "--date", "2026-11-03"], { cwd: process.cwd(), stdio: "ignore" });
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try { const response = await fetch(`http://127.0.0.1:${port}/health`); if (response.ok) return; } catch {}
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error("mock world did not start");
});
test.after(async () => { world.kill(); await once(world, "exit"); });

test("official MCP initialize, scoped tools/list, read and write contracts work", async () => {
  const init = await rpc("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } }, 1);
  assert.equal(init.body.result.serverInfo.name, "hackathon-world"); assert.ok(init.session);
  const list = await rpc("tools/list", { apps: "contacts,reminders" }, 2);
  assert.deepEqual(list.body.result.tools.map(tool => tool.name).sort(), ["contacts_lookup", "reminders_complete", "reminders_create", "reminders_list"]);
  const read = await rpc("tools/call", { name: "contacts_lookup", arguments: { query: "Kavya" } }, 3);
  assert.equal(read.body.result.isError, false); assert.ok(Array.isArray(read.body.result.structuredContent.items));
  const write = await rpc("tools/call", { name: "reminders_create", arguments: { text: "MCP integration test", due: "2026-11-04T09:00:00+05:30" } }, 4);
  assert.equal(write.body.result.isError, false); assert.equal(write.body.result.structuredContent.text, "MCP integration test");
});
