const assert = require("node:assert/strict");
const { randomInt } = require("node:crypto");
const { once } = require("node:events");
const http = require("node:http");
const { spawn } = require("node:child_process");
const test = require("node:test");

const port = randomInt(20_000, 40_000);
const server = spawn(process.execPath, ["dist/server.js"], {
  env: { ...process.env, PORT: String(port) },
  stdio: "inherit",
});

async function request(path, body, splitAt) {
  const bytes = Buffer.from(JSON.stringify(body));
  const response = await new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, path, method: "POST" }, resolve);
    req.on("error", reject);
    if (splitAt !== undefined) {
      req.write(bytes.subarray(0, splitAt));
      req.write(bytes.subarray(splitAt));
    } else {
      req.write(bytes);
    }
    req.end();
  });
  const chunks = [];
  response.on("data", chunk => chunks.push(chunk));
  await once(response, "end");
  return { status: response.statusCode, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) };
}

async function health() {
  const response = await new Promise((resolve, reject) => {
    const req = http.get({ hostname: "127.0.0.1", port, path: "/health" }, resolve);
    req.on("error", reject);
  });
  const chunks = [];
  response.on("data", chunk => chunks.push(chunk));
  await once(response, "end");
  return { status: response.statusCode, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) };
}

test.before(async () => {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      await request("/reset", {});
      return;
    } catch {
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  }
  throw new Error("server did not start");
});

test.after(() => server.kill());

test("serves the baseline contract and decodes split UTF-8 input", async () => {
  assert.deepEqual(await health(), { status: 200, body: { ok: true } });
  assert.deepEqual(await request("/reset", {}), { status: 200, body: { ok: true } });
  const message = { message: { id: "m1", turns: [{ role: "user", content: "café" }] } };
  const encoded = Buffer.from(JSON.stringify(message));
  const accent = encoded.indexOf(Buffer.from("é"));
  assert.deepEqual(await request("/message", message, accent + 1), { status: 200, body: { ok: true } });
  assert.deepEqual(await request("/answer", { question: "Anything?" }), {
    status: 200,
    body: { answer: "I don't know yet.", evidence: [], trace: [] },
  });
  assert.deepEqual(await request("/act", { request: "Do anything" }), {
    status: 200,
    body: { reply: "I don't know yet.", trace: [] },
  });
});

test("keeps answer and action failures retry-safe", async () => {
  assert.deepEqual(await request("/answer", {}), {
    status: 200,
    body: { answer: "I don't know yet.", evidence: [], trace: [] },
  });
  assert.deepEqual(await request("/act", {}), {
    status: 200,
    body: { reply: "I don't know yet.", trace: [] },
  });
});
