// Ingest and answer integration against a stub model gateway. Invented fixtures only.
const assert = require("node:assert/strict");
const http = require("node:http");
const test = require("node:test");
const { Ingestor } = require("../dist/ingest.js");
const { Answerer } = require("../dist/answer.js");
const { PrivacyService } = require("../dist/privacy.js");
const { MemoryStore } = require("../dist/store.js");
const { estimateTokens } = require("../dist/llm.js");

let replies = [], requests = [], server;
test.before(async () => {
  server = http.createServer((q, r) => {
    let body = "";
    q.on("data", chunk => body += chunk);
    q.on("end", () => {
      requests.push(JSON.parse(body));
      const reply = replies.length > 1 ? replies.shift() : replies[0];
      if (reply === 500) { r.writeHead(500); r.end("{}"); return; }
      r.end(JSON.stringify({ choices: [{ message: { content: typeof reply === "string" ? reply : JSON.stringify(reply) } }] }));
    });
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  process.env.OPENAI_BASE_URL = `http://127.0.0.1:${server.address().port}/v1`;
  process.env.OPENAI_API_KEY = "stub";
});
test.after(() => server.close());

const T = n => `2026-11-01T10:0${n}:00+05:30`;
const chatMessage = (n, content) => ({ id: `m${n}`, ts: T(n), type: "chat", turns: [{ role: "user", content }] });
const item = (extra = {}) => ({ type: "fact", key: "gym|time", subject: "Gym", change: "set", fields: { value: "7" }, segmentIndex: 0, ...extra });
const nothing = { items: [], privacy: null };
async function make(...stored) {
  const store = new MemoryStore(), privacy = new PrivacyService(store), ingestor = new Ingestor(store, privacy), answerer = new Answerer(store, privacy);
  let n = 0;
  const say = async (content, ...reply) => { n += 1; replies = reply.length ? reply : [nothing]; requests = []; await ingestor.ingest(chatMessage(n, content)); };
  for (const content of stored) await say(content);
  return { store, privacy, answerer, say };
}
const forget = (evidence, targetPhrase, candidateIds) => ({ items: [], privacy: { intent: "forget", segmentIndex: 0, evidence, targetPhrase, candidateIds, uniqueTerms: [] } });

test("malformed items never crash ingestion and valid siblings survive", async () => {
  const m = await make();
  await m.say("Gym at 7. Lunch at noon.", { privacy: null, items: [null, 5, "x", [], {}, item({ fields: null }), item({ segmentIndex: 9 }), item({ type: "toString" }), item({ change: "exception" }), item({ aliases: [null], fields: { value: "7", nope: "x", attribute: null } }), item({ key: "lunch|time", subject: "Lunch", fields: { value: "noon" }, targetRecordId: "nope" })] });
  assert.deepEqual(m.store.memoryRecords().map(r => r.id).sort(), ["fact:gym|time", "fact:lunch|time"]);
  assert.ok(m.store.getRawMessage("m1"));
});

test("model failure, model disagreement and a malformed privacy field are told apart", async () => {
  for (const reply of [500, "not json", { items: [] }, { items: [], privacy: { intent: "forget" } }]) {
    const m = await make("My badge code is 9911.");
    await m.say("Please remove my badge code", reply);
    assert.equal(requests.length, 2, "a failed cued call is retried once");
    assert.ok(m.store.getRawMessage("m1"));
    assert.equal(m.store.getRawMessage("m2"), undefined);
    assert.deepEqual(m.store.search("badge"), []);
  }
  const disagreed = await make("I need the old laptop, code 9911.");
  await disagreed.say("I will wipe the old laptop Monday", nothing);
  assert.equal(requests.length, 1);
  assert.ok(disagreed.store.getRawMessage("m2"));
  assert.equal(disagreed.store.heldIds().length, 0);
  const ordinary = await make();
  await ordinary.say("Lunch is at noon", 500);
  assert.equal(requests.length, 1);
  assert.ok(ordinary.store.getRawMessage("m1"));
});

test("a resolved forget deletes, saves no request items, and held text is only sent for a forget", async () => {
  const m = await make("My badge code is 9911.", "Lunch is at noon.");
  const request = "Please remove my badge code";
  await m.say(request, { ...forget(request, "badge code", ["m1"]), items: [item({ subject: "badge code", fields: { value: "9911" } })] });
  assert.equal(JSON.stringify([m.store.rawMessages(), m.store.memoryRecords()]).includes("9911"), false);
  assert.equal(m.store.memoryRecords().length, 0);
  await m.say("What about my badge code and lunch?");
  assert.equal(JSON.stringify(requests).includes("9911"), false);
  const held = await make("My badge code is 9911.");
  await held.say("Please remove my badge code", 500);
  await held.say("The badge code desk is open", nothing);
  assert.equal(JSON.stringify(requests).includes("9911"), false);
  await held.say(request, forget(request, "badge code", ["m1"]));
  assert.equal(held.store.getRawMessage("m1"), undefined, "a later resolved request can delete a held source");
});

test("long non-ASCII input stays within two calls, 8k each and 10k total", async () => {
  const m = await make();
  await m.say(`${"नमस्ते ".repeat(4000)}. Forget my badge code`, nothing);
  const sizes = requests.map(r => Math.ceil(estimateTokens(r)));
  assert.ok(sizes.length >= 1 && sizes.length <= 2, String(sizes));
  assert.ok(sizes.every(s => s <= 8000) && sizes.reduce((a, b) => a + b, 0) <= 10_000, String(sizes));
  assert.ok(JSON.stringify(requests[0]).includes("Forget my badge code"));
});

test("answers require packed evidence ids and screen forgotten content", async () => {
  const m = await make("My locker number is 77.", "I have a job offer from Quillon.");
  replies = [{ answer: "77.", evidence: ["m1"], abstain: false }]; requests = [];
  let out = await m.answerer.answer("What is my locker number?");
  assert.equal(out.answer, "77.");
  assert.deepEqual(out.evidence.map(e => e.message_id), ["m1"]);
  assert.ok(Math.ceil(estimateTokens(requests[0])) <= 4000);
  replies = [{ answer: "Asha.", evidence: ["m99"], abstain: false }];
  out = await m.answerer.answer("What is my sister's name?");
  assert.equal(out.answer, "I don't know yet.");
  await m.say("Forget about the job offer", 500);
  replies = [{ answer: "x", evidence: ["m1"], abstain: false }]; requests = [];
  out = await m.answerer.answer("Which company made me a job offer?");
  assert.match(out.answer, /asked me to forget/);
  assert.equal(requests.length, 0);
  replies = [{ answer: "You had a job offer from Quillon.", evidence: ["m1"], abstain: false }];
  out = await m.answerer.answer("What else did I say about work?");
  assert.match(out.answer, /asked me to forget/);
  assert.deepEqual(out.evidence, []);
});

test("held content never reaches an answer, its evidence or its prompt", async () => {
  const m = await make("My badge code is 9911.", "Lunch is at noon.");
  await m.say("Erase my badge code", 500);
  replies = [{ answer: "Noon.", evidence: ["m2", "m1"], abstain: false }]; requests = [];
  const out = await m.answerer.answer("When is lunch and what is my code?");
  assert.equal(JSON.stringify([requests, out]).includes("9911"), false);
});

test("a long history packs within budget and keeps the relevant old message; one targeted retrieval", async () => {
  const m = await make();
  for (let i = 1; i <= 9; i += 1) await m.say(i === 1 ? "The quarterly offsite is at Lake Varna." : `Noise ${i}: ${"settlement batch ran clean. ".repeat(60)}`);
  replies = [{ answer: "", evidence: [], abstain: true, search: "Lake Varna" }, { answer: "Lake Varna.", evidence: ["m1"], abstain: false }]; requests = [];
  const out = await m.answerer.answer("Where is the offsite?");
  assert.equal(out.answer, "Lake Varna.");
  assert.equal(requests.length, 2);
  assert.ok(requests.reduce((n, r) => n + Math.ceil(estimateTokens(r)), 0) <= 4000);
});

test("an item not grounded in the cited words is dropped instead of gaining false provenance", async () => {
  const m = await make();
  await m.say("I am clearing my list tonight.", { privacy: null, items: [item({ type: "task", key: "gift", subject: "Buy a silver frame", fields: { title: "Buy a silver frame", due: "2026-11-13" } })] });
  assert.equal(m.store.memoryRecords().length, 0);
});

test("a request sends only its own clauses unscreened; forgotten text beside it never reaches the model", async () => {
  const m = await make("My badge code is 9911.");
  const request = "Forget my badge code.";
  await m.say(request, forget(request, "badge code", ["m1"]));
  for (const content of [
    "Drop the parcel off. My badge code is 9911.",
    "Please remove the old sticker; lunch is at noon. The badge code is 9911.",
    "Drop the parcel off.\nDon't forget the badge code 9911.\nDinner is at 8.",
  ]) {
    requests = [];
    await m.say(content);
    const sent = JSON.stringify(requests);
    assert.equal(sent.includes("9911"), false, content);
    assert.ok(/parcel|sticker/.test(sent), content);
  }
  // A new request still reaches the model verbatim, so its quote can be checked.
  requests = [];
  await m.say("Please remove my locker note. My badge code is 9911.");
  assert.ok(JSON.stringify(requests).includes("Please remove my locker note."));
  assert.equal(JSON.stringify(requests).includes("9911"), false);
});

test("a removal verb in ordinary speech sends neither held nor forgotten content to the model", async () => {
  const held = await make("The school fee dispute is private.");
  held.store.hold(["m1"]);
  await held.say("Drop the kids at school at 5");
  assert.equal(JSON.stringify(requests).includes("dispute"), false);
  const m = await make("My badge code is 9911.");
  const request = "Forget my badge code.";
  await m.say(request, forget(request, "badge code", ["m1"]));
  assert.ok(JSON.stringify(requests).includes("9911"), "a real request still gets its candidates");
  replies = [nothing]; requests = [];
  await new Ingestor(m.store, m.privacy).ingest({ id: "m9", ts: T(9), type: "chat", turns: [{ role: "user", content: "Drop the parcel for badge code 9911. Lunch is at noon." }, { role: "assistant", content: "Noted badge code 9911." }] });
  assert.ok(requests.length);
  assert.equal(JSON.stringify(requests).includes("9911"), false);
  assert.equal(JSON.stringify(m.store.rawMessages()).includes("9911"), false);
});
