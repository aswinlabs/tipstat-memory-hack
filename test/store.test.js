const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const { MemoryStore, fold } = require("../dist/store.js");
const source = id => ({ messageId: id, speaker: "calendar", origin: "app", excerpt: id });
const eventChange = (id, version, extra = {}) => ({ recordId: "calendar:e1", type: "event", key: "calendar:e1", subject: "Planning", appIds: ["calendar:e1"], version: { id, change: "set", fields: {}, observedAt: "2026-11-01T10:00:00Z", certainty: "stated", sources: [source(id)], ...version }, ...extra });

test("atomic ingest is idempotent and invalid mixed batches leave raw, records, and BM25 unchanged", () => {
  const store = new MemoryStore();
  store.ingestAppEvent("m1", "2026-11-01T10:00:00Z", "add_event", { id: "e1", title: "Café plan" });
  store.ingestAppEvent("m1", "2026-11-01T10:00:00Z", "add_event", { id: "e1", title: "Café plan" });
  assert.throws(() => store.applyChanges([eventChange("ok", { fields: { title: "Changed" } }), eventChange("bad", { sources: [] })]));
  assert.equal(store.search("café").some(hit => hit.type === "raw" && hit.id === "m1"), true); assert.equal(store.search("changed").length, 0);
  assert.throws(() => store.ingestAppEvent("m1", "2026-11-01T10:00:00Z", "add_event", { id: "e1", title: "different" }));
  assert.equal(store.getRawMessage("m1").segments[0].text.includes("Café"), true);
});

test("fold respects observation time, pending corrections, exceptions, histories, and lifecycle versus RSVP", () => {
  const record = { id: "calendar:e1", type: "event", key: "calendar:e1", subject: "Planning", aliases: [], appIds: ["calendar:e1"], stub: false, importance: "normal", confidential: false, dependsOn: [], versions: [
    { id: "old", change: "set", fields: { title: "Thursday" }, observedAt: "2026-11-01T10:00:00Z", certainty: "stated", sources: [source("old")] },
    { id: "future", change: "replace", fields: { title: "Friday" }, observedAt: "2026-11-01T11:00:00Z", effectiveFrom: "2026-11-03T00:00:00Z", certainty: "stated", sources: [source("future")] },
    { id: "correct", change: "correct", fields: { title: "Saturday" }, observedAt: "2026-11-01T12:00:00Z", effectiveFrom: "2026-11-03T00:00:00Z", certainty: "stated", sources: [source("correct")], supersedes: ["future"] },
    { id: "exception", change: "exception", fields: { location: "Remote" }, observedAt: "2026-11-01T12:00:00Z", effectiveFrom: "2026-11-02T10:00:00Z", effectiveTo: "2026-11-02T11:00:00Z", certainty: "stated", sources: [source("exception")] },
    { id: "rsvp", change: "set", fields: { response: "declined" }, observedAt: "2026-11-01T12:00:00Z", certainty: "stated", sources: [source("rsvp")] },
  ] };
  assert.equal(fold(record, "2026-11-01T10:30:00Z").fields.title, "Thursday");
  assert.equal(fold(record, "2026-11-02T10:30:00Z").fields.location, "Remote");
  assert.equal(fold(record, "2026-11-02T12:00:00Z").fields.location, undefined);
  const future = fold(record, "2026-11-03T01:00:00Z"); assert.equal(future.fields.title, "Saturday"); assert.equal(future.fields.response, "declined"); assert.equal(future.status, "active"); assert.equal(future.pending.length, 0);
  assert.equal(fold(record, "2026-11-01T11:30:00Z").fields.title, "Thursday");
});

test("ordinary updates preserve unrelated pending versions while explicit corrections supersede their target", () => {
  const store = new MemoryStore();
  store.applyChanges([eventChange("first", { fields: { title: "Base" } }), eventChange("future", { change: "replace", fields: { title: "Future" }, effectiveFrom: "2026-11-03T00:00:00Z" })], "2026-11-01T10:00:00Z");
  store.applyChanges([eventChange("ordinary", { fields: { location: "Room A" } })], "2026-11-01T11:00:00Z");
  assert.equal(fold(store.getRecord("calendar:e1"), "2026-11-03T01:00:00Z").fields.title, "Future");
  store.applyChanges([eventChange("correction", { change: "correct", fields: { title: "Corrected" }, effectiveFrom: "2026-11-03T00:00:00Z", supersedes: ["future"] })], "2026-11-01T12:00:00Z");
  assert.equal(fold(store.getRecord("calendar:e1"), "2026-11-03T01:00:00Z").fields.title, "Corrected");
});

test("structured fields, stubs, decoded Unicode and logical-time BM25 stay correct", () => {
  const store = new MemoryStore();
  store.ingestAppEvent("m1", "2026-11-01T10:00:00+05:30", "rsvp_event", { id: "e1", response: "accepted", note: "decoded ✅" });
  store.ingestAppEvent("m2", "2026-11-01T10:01:00+05:30", "update_event", { id: "unknown", title: "Moved", start: "2026-11-04T10:00:00+05:30", attendees: ["a@example.test"] });
  assert.equal(store.now(), "2026-11-01T10:01:00+05:30");
  const rsvp = fold(store.getRecord("calendar:e1"), store.now()); assert.equal(rsvp.fields.response, "accepted"); assert.equal(rsvp.status, "unknown"); assert.equal(store.getRecord("calendar:unknown").stub, true);
  assert.equal(store.search("decoded", { includeStubs: true }).some(hit => hit.type === "raw" && hit.id === "m1"), true); assert.equal(store.search("moved", { includeStubs: true }).some(hit => hit.type === "raw" && hit.id === "m2"), true);
  store.applyChanges([eventChange("activate", { change: "replace", fields: { title: "Retrospective" }, effectiveFrom: "2026-11-02T00:00:00+05:30" })], "2026-11-01T12:00:00+05:30");
  assert.equal(store.search("retrospective", { at: "2026-11-01T13:00:00+05:30" }).length, 0); assert.equal(store.search("retrospective", { at: "2026-11-02T01:00:00+05:30" })[0].id, "calendar:e1");
});

test("known records survive partial event operations and a replayed calendar update", () => {
  const store = new MemoryStore();
  const events = fs.readFileSync("data/dev/persona_a/world/world_events.jsonl", "utf8").trim().split("\n").map(JSON.parse);
  for (const event of events.filter(event => event.id === "m019" || event.id === "m028")) store.ingestAppEvent(event.id, event.ts, event.op, event.data, event.source);
  const record = store.getRecord("calendar:evt_dentist");
  assert.equal(record.stub, false);
  assert.equal(record.subject, "Dentist - Dr. Shah");
  assert.equal(fold(record, "2026-11-04T00:00:00+05:30").fields.start, "2026-11-06T18:00:00+05:30");
  store.ingestAppEvent("rsvp", "2026-11-04T01:00:00+05:30", "rsvp_event", { id: "evt_dentist", response: "declined" });
  assert.equal(store.getRecord("calendar:evt_dentist").stub, false);
  assert.equal(store.getRecord("calendar:evt_dentist").subject, "Dentist - Dr. Shah");
});

test("nullable fields, failed extraction, typed app details and provenance preserve safe raw evidence", () => {
  const store = new MemoryStore();
  store.ingestAppEvent("person", "2026-11-01T10:00:00Z", "add_person", { id: "p1", name: "Asha Iyer", slack: "@asha", email: "asha@example.test", title: null });
  assert.equal(store.getRecord("person:p1").subject, "Asha Iyer");
  assert.equal(fold(store.getRecord("person:p1"), store.now()).fields.handle, "@asha");
  store.ingestAppEvent("task", "2026-11-01T10:01:00Z", "add_task", { key: "T-1", title: "Fix parser", due: null, assignee: "@asha", reporter: "@sam", description: "Keep numeric 42", status: "in_progress", project: "Core", priority: "P1" }, "user");
  const task = fold(store.getRecord("task:T-1"), store.now());
  assert.equal(task.fields.owner, "@asha"); assert.equal(task.fields.requester, "@sam"); assert.equal(task.fields.description, "Keep numeric 42"); assert.equal(task.sources[0].origin, "user_to_others");
  store.ingestAppEvent("bad", "2026-11-01T10:02:00Z", "add_event", { id: "broken", title: "Broken", attendees: [7], retries: 3, enabled: false });
  const raw = store.getRawMessage("bad");
  assert.equal(raw.ingest, "failed"); assert.equal(raw.segments[0].origin, "app"); assert.equal(raw.segments[0].speaker, "unknown");
  assert.equal(store.getRecord("calendar:broken"), undefined);
  assert.equal(store.search("3").some(hit => hit.type === "raw" && hit.id === "bad"), true);
  assert.equal(store.search("false").some(hit => hit.type === "raw" && hit.id === "bad"), true);
  store.ingestAppEvent("mail", "2026-11-01T10:03:00Z", "add_email", { id: "mail-1", from: "sender@example.test", to: ["me@example.test"], subject: "Hello", body: "Body" });
  assert.equal(store.getRawMessage("mail").segments[0].origin, "third_party");
  assert.equal(store.getRawMessage("mail").segments[0].speaker, "sender@example.test");
});

test("optional app fields, comments, reminders and attribution do not invent owners or speakers", () => {
  const store = new MemoryStore();
  store.ingestAppEvent("task", "2026-11-01T10:00:00Z", "add_task", { key: "T-1", title: "Known", assignee: "@owner", reporter: "@reporter" });
  store.ingestAppEvent("status", "2026-11-01T10:01:00Z", "update_task", { key: "T-1", status: "done", assignee: null });
  const task = fold(store.getRecord("task:T-1"), store.now());
  assert.equal(store.getRecord("task:T-1").stub, false);
  assert.equal(task.fields.owner, "@owner"); assert.equal(task.fields.requester, "@reporter"); assert.equal(task.fields.status, "done");
  store.ingestAppEvent("missing", "2026-11-01T10:02:00Z", "update_task", { key: "T-2", status: "open", assignee: null });
  const missing = fold(store.getRecord("task:T-2"), store.now());
  assert.equal(Object.hasOwn(missing.fields, "owner"), false); assert.equal(Object.hasOwn(missing.fields, "requester"), false);
  store.ingestAppEvent("person", "2026-11-01T10:03:00Z", "add_person", { id: "p1", name: "No Slack", slack: null });
  assert.equal(Object.hasOwn(fold(store.getRecord("person:p1"), store.now()).fields, "handle"), false);
  store.ingestAppEvent("comment", "2026-11-01T10:04:00Z", "add_task_comment", { key: "T-1", author: "@commenter", text: "Looks good" });
  assert.equal(store.getRawMessage("comment").segments[0].speaker, "@commenter"); assert.equal(store.getRawMessage("comment").segments[0].origin, "third_party");
  assert.equal(store.getRecord("task:T-1").versions.length, 2);
  store.ingestAppEvent("reminder", "2026-11-01T10:05:00Z", "add_reminder", { id: "r1", text: "Submit report", due: "2026-11-02T09:00:00Z" });
  store.ingestAppEvent("complete", "2026-11-01T10:06:00Z", "complete_reminder", { id: "r1" });
  assert.equal(fold(store.getRecord("reminder:r1"), store.now()).status, "done");
  store.ingestAppEvent("assignee", "2026-11-01T10:07:00Z", "update_task", { key: "T-1", assignee: "@not-author", reporter: "@also-not-author" });
  const provenance = fold(store.getRecord("task:T-1"), store.now()).sources.at(-1);
  assert.equal(provenance.speaker, "unknown"); assert.equal(provenance.origin, "app");
});

test("all backlog tasks accept status-only updates", () => {
  const store = new MemoryStore();
  const tasks = JSON.parse(fs.readFileSync("data/dev/persona_a/world/initial.json", "utf8")).tasks;
  assert.equal(tasks.length, 45);
  for (const [index, task] of tasks.entries()) store.ingestAppEvent(`status-${index}`, `2026-11-01T${String(index % 24).padStart(2, "0")}:00:00Z`, "update_task", { key: task.key, status: task.status });
  assert.equal(tasks.filter(task => fold(store.getRecord(`task:${task.key}`), store.now()).fields.status === task.status).length, 45);
});
