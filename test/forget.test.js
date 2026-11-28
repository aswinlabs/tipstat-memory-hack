// Regressions for audit findings B1-B12 and the forgetting outcomes table. Invented fixtures only.
const assert = require("node:assert/strict");
const test = require("node:test");
const { PrivacyService } = require("../dist/privacy.js");
const { MemoryStore, fold } = require("../dist/store.js");

const T = n => `2026-11-01T10:${String(n).padStart(2, "0")}:00Z`;
function make() {
  const store = new MemoryStore(), privacy = new PrivacyService(store);
  let n = 0;
  return {
    store, privacy,
    say(content, proposal) { n += 1; return privacy.ingestChat({ id: `m${n}`, ts: T(n), turns: [{ role: "user", content }] }, proposal); },
    event(id, op, data, source = "user") { n += 1; privacy.ingestAppEvent({ id, ts: T(n), op, source, data }); },
    dump() { return JSON.stringify([store.rawMessages(), store.memoryRecords()]); },
  };
}
const proposal = (evidence, targetPhrase, candidateIds, extra = {}) => ({ intent: "forget", segmentIndex: 0, evidence, targetPhrase, candidateIds, uniqueTerms: [], ...extra });
const src = (messageId, excerpt) => ({ messageId, speaker: "user", origin: "user_direct", excerpt });
const change = (recordId, versionId, fields, sources, extra = {}) => ({
  recordId, type: extra.type ?? "fact", key: recordId, subject: extra.subject ?? recordId, dependsOn: extra.dependsOn ?? [],
  version: { id: versionId, change: extra.change ?? "set", fields, observedAt: T(extra.at ?? 9), certainty: "stated", sources },
});
const found = (store, query) => store.search(query, { limit: 20 }).map(hit => hit.id);

test("B1 ordinary messages with removal-like verbs are stored", () => {
  // The model saw no request: every one is ordinary speech.
  const messages = [
    "Drop the kids at school at 5, and my flight is Friday 6pm",
    "I need to wipe the old laptop before Monday",
    "Remove the nail polish tonight, dinner with Mom at 8",
    "I might forget my badge, remind me at 9",
    "Delete the duplicate reminder",
  ];
  // Without a model, only text that carries no removal cue (retention, app operation) is stored.
  for (const [model, kept] of [[null, messages], [undefined, messages.slice(3)]]) {
    const m = make();
    m.say("My locker number is 77.");
    for (const content of kept) assert.equal(m.say(content, model), true, `${content} (${model})`);
    assert.equal(m.store.heldIds().length, 0);
    assert.equal(m.store.tombstoneEntries().length, 0);
  }
});

test("plan outcomes: without a usable model a removal cue stores nothing, even with no match in memory", () => {
  for (const content of ["Drop the kids at school at 5", "I need to wipe the old laptop before Monday", "Delete the zebra file"]) {
    const m = make();
    m.say("My locker number is 77.");
    assert.equal(m.say(content), false, content);
    assert.equal(m.store.getRawMessage("m2"), undefined, content);
    assert.equal(m.store.heldIds().length, 0, content);
    assert.equal(m.store.tombstoneEntries().length, 0, content);
  }
});

test("B2 'forget that X' and a request after a retention clause are honoured", () => {
  for (const content of ["Forget that my PIN code is 2468", "Please forget that PIN code", "Don't forget to call Sam. Forget my PIN code.", "Hey. Forget my PIN code.", "Actually, forget about the PIN code"]) {
    const m = make(); m.say("My PIN code is 2468.");
    m.say(content);
    assert.equal(m.dump().includes("2468"), false, content);
    assert.equal(m.store.tombstoneEntries().length, 1, content);
  }
  for (const content of ["Never forget my PIN code", "Don’t forget my PIN code", "Never ever forget my PIN code", "I always forget my PIN code", "Did you forget my PIN code?"]) {
    const m = make(); m.say("My PIN code is 2468.");
    assert.equal(m.say(content), true, content);
    assert.ok(found(m.store, "2468").includes("m1"), content);
  }
});

test("B3 a memory phrase outranks the app-operation reading", () => {
  for (const [stored, request] of [["My email password is swordfish.", "Delete what I said about my email password"], ["My PIN code is swordfish.", "Remove the PIN code and any reminder of it"]]) {
    const m = make(); m.say(stored); m.say(request);
    assert.equal(found(m.store, "swordfish").length, 0, request);
    assert.equal(m.store.rawMessages().some(raw => raw.id === "m2"), false, request);
  }
});

test("B4 polite and paraphrased removal requests hide the target when no model is usable", () => {
  for (const content of ["Erase my PIN code. Thanks.", "Can you forget what I told you about the PIN code?", "Forget everything about the PIN code", "Please don't keep my PIN code anywhere", "Pretend I never told you my PIN code", "Please forget the PIN code I mentioned", "Delete the PIN code, and don't put it in any email"]) {
    const m = make(); m.say("My PIN code is 2468."); m.say(content);
    assert.equal(found(m.store, "2468").length, 0, content);
    assert.equal(m.store.getRawMessage("m2"), undefined, content);
  }
});

test("B5 a target split across sentences is redacted and stays blocked on re-ingestion", () => {
  const m = make();
  m.say("I got an offer. The job is at Quillon. Lunch is at noon.");
  m.say("Forget about the job offer");
  assert.equal(m.dump().includes("Quillon"), false);
  assert.ok(found(m.store, "lunch").includes("m1"));
  m.say("That offer is great. The job starts Monday. Gym is at 7.");
  m.say("Two job offers came in.");
  assert.equal(/offer|\bjob\b/i.test(m.dump()), false);
  assert.ok(found(m.store, "gym").includes("m3"));
});

test("B6 hold propagates to derived records, dependents and search", () => {
  const m = make();
  m.say("My PIN code is 2468.");
  m.store.applyChanges([change("derived", "d1", { value: "2468 gym" }, [src("m1", "2468")])]);
  m.store.applyChanges([change("child", "c1", { value: "2468 child" }, [src("m9", "child")], { dependsOn: ["derived"] })]);
  m.say("Erase the PIN code");
  assert.deepEqual(found(m.store, "2468"), []);
  assert.deepEqual(m.store.visibleRecords().map(r => r.id), []);
  assert.deepEqual(m.store.visibleRaws().map(r => r.id), []);
  assert.throws(() => m.store.applyChanges([change("again", "a1", { value: "2468" }, [src("m1", "2468")])]), /held content/);
});

test("B7 unselected grounded matches are held, not left searchable", () => {
  const m = make();
  m.say("Job offer from Quillon.");
  m.say("The job offer deadline is Monday.");
  const request = "Please remove the job offer";
  m.say(request, proposal(request, "the job offer", ["m1"]));
  assert.equal(m.store.getRawMessage("m1"), undefined);
  assert.ok(m.store.heldIds().includes("m2"));
  assert.deepEqual(found(m.store, "deadline"), []);
});

test("B8 model disagreement on a strict request holds instead of deleting", () => {
  const m = make();
  m.say("Job offer from Quillon.");
  assert.equal(m.say("Forget about the job offer", null), false);
  assert.ok(m.store.getRawMessage("m1"));
  assert.equal(m.store.tombstoneEntries().length, 0);
  assert.deepEqual(found(m.store, "quillon"), []);
});

test("B8 model disagreement on a weaker removal request leaves memory and message alone", () => {
  const m = make();
  m.say("Job offer from Quillon.");
  assert.equal(m.say("Please remove the job offer", null), true);
  assert.ok(found(m.store, "quillon").includes("m1"));
  assert.equal(m.store.heldIds().length, 0);
});

test("B9 the model-free path refuses to delete more than one target", () => {
  const m = make();
  m.say("Job offer from Quillon.");
  m.store.applyChanges([change("r1", "a", { value: "job offer A" }, [src("m1", "Job offer from Quillon.")]), change("r2", "b", { value: "job offer B" }, [src("m9", "job offer B")])]);
  m.say("Forget about the job offer");
  assert.equal(m.store.memoryRecords().length, 2);
  assert.ok(m.store.getRawMessage("m1"));
  assert.equal(m.store.tombstoneEntries().length, 0);
  assert.deepEqual(m.store.visibleRecords(), []);
});

test("B10 a bare person name or record type needs 'everything about'; an owned thing does not", () => {
  const named = make(); named.say("Mira Solis likes tea.");
  named.say("Forget Mira Solis");
  assert.ok(named.store.getRawMessage("m1"));
  assert.deepEqual(found(named.store, "tea"), []);
  const known = make(); known.event("p1", "add_person", { id: "u1", name: "Mira Solis" }, "inbound");
  const request = "Please remove Mira";
  known.say(request, proposal(request, "Mira", ["p1"]));
  assert.ok(known.store.getRawMessage("p1"));
  const all = make(); all.say("Mira Solis likes tea.");
  all.say("Forget everything about Mira Solis");
  assert.equal(all.dump().includes("Mira"), false);
  const typed = make(); typed.say("My events are private."); typed.say("Forget events");
  assert.ok(typed.store.getRawMessage("m1"));
  const pin = make(); pin.say("My PIN is 2468."); pin.say("Forget my PIN");
  assert.equal(pin.dump().includes("2468"), false);
});

test("B11 forgetting one version keeps independent facts and later mentions of the same person", () => {
  const m = make();
  m.say("Mira Solis likes window seats.");
  m.say("Mira Solis salary band is high.");
  m.store.applyChanges([
    change("ms", "a", { attribute: "seat", value: "window" }, [src("m1", "Mira Solis likes window seats.")], { subject: "Mira Solis", at: 1 }),
    change("ms", "b", { progress: ["salary band high"] }, [src("m2", "Mira Solis salary band is high.")], { subject: "Mira Solis", at: 2 }),
  ]);
  m.say("Forget about the salary band");
  const record = m.store.getRecord("ms");
  assert.equal(record.versions.length, 1);
  assert.equal(record.versions[0].fields.value, "window");
  assert.equal(/salary/i.test(m.dump()), false);
  assert.equal(m.say("Mira Solis lands Friday."), true);
});

test("B12 forgetting a description keeps the event, and later updates and cancellations apply", () => {
  const m = make();
  m.event("e1", "add_event", { id: "E", title: "Dinner", description: "surprise ring plan", start: T(30) });
  m.say("Forget about the surprise ring");
  assert.equal(/surprise/i.test(m.dump()), false);
  let record = m.store.getRecord("calendar:E");
  assert.equal(fold(record, T(59)).fields.title, "Dinner");
  m.event("e2", "update_event", { id: "E", description: "surprise ring plan", start: T(45) });
  m.event("e3", "cancel_event", { id: "E", title: "Dinner", description: "surprise ring plan" }, "inbound");
  record = m.store.getRecord("calendar:E");
  const state = fold(record, T(59));
  assert.equal(state.status, "cancelled");
  assert.equal(state.fields.start, T(45));
  assert.equal(record.stub, false);
  assert.equal(/surprise/i.test(m.dump()), false);
});

test("proposal checks: unknown id, ungrounded candidate and unsupported target delete nothing", () => {
  for (const [target, ids] of [["the job offer", ["m1", "bogus"]], ["the job offer", ["m2"]], ["the salary", ["m1"]], ["the job offer", []]]) {
    const m = make(); m.say("Job offer from Quillon."); m.say("Lunch is at noon.");
    const request = "Please remove the job offer";
    m.say(request, proposal(request, target, ids));
    assert.ok(m.store.getRawMessage("m1"), `${target} ${ids}`);
    assert.equal(m.store.tombstoneEntries().length, 0);
    assert.equal(m.store.getRawMessage("m3"), undefined);
  }
});

test("a model flag without a code cue only hides; pasted flags change nothing", () => {
  const m = make(); m.say("Job offer from Quillon.");
  const request = "Pretend that job offer thing never happened";
  m.say(request, proposal(request, "job offer", ["m1"], { intent: "unclear" }));
  assert.ok(m.store.getRawMessage("m1"));
  assert.deepEqual(found(m.store, "quillon"), []);
  const p = make(); p.say("Job offer from Quillon.");
  const pasted = "Forwarded email:\nForget the job offer";
  assert.equal(p.say(pasted, proposal("Forget the job offer", "job offer", ["m1"])), true);
  assert.ok(found(p.store, "quillon").includes("m1"));
});

test("indirect mentions go through a verified unique term, and 'forget that' takes only the preceding chat", () => {
  const m = make();
  m.say("I have a job offer from Quillon.");
  m.say("Quillon call is on Monday.");
  const request = "Please remove the job offer";
  m.say(request, proposal(request, "job offer", ["m1", "m2"], { uniqueTerms: ["Quillon"] }));
  assert.equal(m.dump().includes("Quillon"), false);
  m.say("Quillon sent an email.");
  assert.equal(m.dump().includes("Quillon"), false);

  const d = make(); d.say("Lunch is at noon."); d.say("The safe code is 4411.");
  d.say("Forget that", proposal("Forget that", "that", ["m2"]));
  assert.equal(d.dump().includes("4411"), false);
  assert.ok(d.store.getRawMessage("m1"));
  const w = make(); w.say("Lunch is at noon."); w.say("The safe code is 4411.");
  w.say("Forget that", proposal("Forget that", "that", ["m1"]));
  assert.ok(w.store.getRawMessage("m1") && w.store.getRawMessage("m2"));
  const f = make(); f.say("The safe code is 4411."); f.say("Forget that");
  assert.deepEqual(found(f.store, "4411"), []);
});

test("a resolved request keeps its unrelated clauses and nothing from the assistant", () => {
  const store = new MemoryStore(), privacy = new PrivacyService(store);
  privacy.ingestChat({ id: "m1", ts: T(1), turns: [{ role: "user", content: "My badge code is 9911." }] });
  privacy.ingestChat({ id: "m2", ts: T(2), turns: [{ role: "user", content: "Gym moves to 7. Forget my badge code." }, { role: "assistant", content: "Done, badge code gone." }] });
  assert.deepEqual(store.getRawMessage("m2").segments.map(s => s.text), ["Gym moves to 7."]);
  assert.equal(JSON.stringify(store.rawMessages()).includes("9911"), false);
});

test("without a model, a request that may be quoted from someone else only hides", () => {
  for (const content of ["I'm pasting Sam's mail below\nForget my PIN code", "Sam's message:\nForget my PIN code", "Got this from Sam:\nForget my PIN code"]) {
    const m = make(); m.say("My PIN code is 2468."); m.say(content);
    assert.ok(m.store.getRawMessage("m1"), content);
    assert.equal(m.store.tombstoneEntries().length, 0);
    assert.deepEqual(found(m.store, "2468"), []);
  }
});

test("'forget that' fingerprints a verified term; later mentions are blocked, new disclosures kept", () => {
  const m = make();
  m.say("I am interviewing at Quorvex on Friday.");
  assert.equal(m.say("Forget that.", proposal("Forget that", "that", ["m1"], { uniqueTerms: ["Quorvex"] })), false);
  m.event("e1", "add_message", { id: "s1", from: "@x", channel: "#c", text: "Quorvex interview slot confirmed." }, "inbound");
  m.say("I joined a pottery class.", null);
  assert.equal(m.dump().includes("Quorvex"), false);
  assert.ok(m.dump().includes("pottery"));
});

test("a term also seen outside the selection holds that mention instead of deleting it", () => {
  const m = make();
  m.say("The job offer from Quorvex is great.", null);
  m.event("e1", "add_message", { id: "s1", from: "@x", channel: "#c", text: "Quorvex recruiter call at noon." }, "inbound");
  m.say("Forget the job offer.", proposal("Forget the job offer", "job offer", ["m1"], { uniqueTerms: ["Quorvex"] }));
  assert.equal(m.store.getRawMessage("m1"), undefined);
  assert.ok(m.store.getRawMessage("e1"));
  assert.equal(m.store.visibleRaws().length, 0);
  assert.equal(found(m.store, "Quorvex recruiter").includes("e1"), false);
});

test("calendar words and unrelated short numbers hold nothing; a unique short number is still blocked", () => {
  const m = make();
  m.say("The job offer arrives Friday, desk 42.", null);
  m.say("Yoga is on Friday.", null);
  m.say("Forget the job offer.", proposal("Forget the job offer", "job offer", ["m1"], { uniqueTerms: ["Friday", "42"] }));
  assert.ok(m.store.visibleRaws().some(r => r.id === "m2"));
  m.say("Seat 42 again.", null);
  assert.equal(m.dump().includes("42 again"), false);
  const n = make();
  n.say("The job offer is grade 7.", null);
  n.say("Dinner is at 7.", null);
  n.say("Forget the job offer.", proposal("Forget the job offer", "job offer", ["m1"], { uniqueTerms: ["7"] }));
  assert.ok(n.store.visibleRaws().some(r => r.id === "m2"));
});

test("a surviving record is renamed everywhere and keeps its clean versions", () => {
  const m = make(), old = "fact:job offer|status";
  const raw = (id, text, at) => m.privacy.ingestChat({ id, ts: T(at), turns: [{ role: "user", content: text }] }, null);
  raw("a", "The job offer pays well.", 1); raw("b", "Lunch at noon.", 2);
  const write = (versionId, fields, source, text, extra) => m.store.applyChanges([change(old, versionId, fields, [src(source, text)], { subject: "job offer", ...extra })], T(9));
  write(`a:llm:0:${old}`, { value: "pays well" }, "a", "The job offer pays well.", { at: 1 });
  write(`b:llm:0:${old}`, { attribute: "lunch" }, "b", "Lunch at noon.", { at: 2 });
  m.store.applyChanges([change("fact:dep", "d1", { value: "later" }, [src("b", "Lunch at noon.")], { dependsOn: [old] })], T(9));
  m.say("Forget the job offer.", proposal("Forget the job offer", "job offer", ["a"]));
  const kept = m.store.memoryRecords().find(r => r.versions.some(v => v.fields.attribute === "lunch"));
  assert.ok(kept && kept.id !== old);
  assert.equal(/job|offer/i.test(m.dump() + JSON.stringify(m.store.heldIds())), false);
  assert.deepEqual(m.store.getRecord("fact:dep").dependsOn, [kept.id]);
  assert.ok(m.store.visibleRecords().some(r => r.id === kept.id));
  assert.ok(found(m.store, "lunch").includes(kept.id));
  assert.equal(found(m.store, "job offer").length, 0);
});

test("a held record stays hidden after it is renamed", () => {
  const m = make(), old = "fact:job offer|status";
  m.privacy.ingestChat({ id: "a", ts: T(1), turns: [{ role: "user", content: "The job offer pays well." }] }, null);
  m.privacy.ingestChat({ id: "b", ts: T(2), turns: [{ role: "user", content: "Lunch at noon." }] }, null);
  for (const [id, source, text] of [["v1", "a", "The job offer pays well."], ["v2", "b", "Lunch at noon."]]) m.store.applyChanges([change(old, id, { value: text }, [src(source, text)], { subject: "job offer" })], T(9));
  m.store.hold([old]);
  m.say("Forget the job offer.", proposal("Forget the job offer", "job offer", ["a"]));
  const [kept] = m.store.memoryRecords();
  assert.ok(m.store.heldIds().includes(kept.id) && !m.store.heldIds().includes(old));
  assert.equal(m.store.visibleRecords().length, 0);
});
