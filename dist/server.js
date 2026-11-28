"use strict";

// src/server.ts
var import_node_http = require("node:http");

// src/store.ts
var PREFIX = { calendar: "calendar", task: "task", reminder: "reminder", person: "person", slack: "slack", email: "email", doc: "doc" };
var K1 = 1.2;
var B = 0.75;
var clone = (value) => structuredClone(value);
var ms = (value) => {
  const time = Date.parse(value);
  if (Number.isNaN(time)) throw new Error(`invalid ISO timestamp: ${value}`);
  return time;
};
var normalized = (value) => value.normalize("NFKC").trim().toLocaleLowerCase();
var terms = (value) => normalized(value).match(/[\p{L}\p{M}\p{N}_]+/gu) ?? [];
var namespaced = (app, id) => `${PREFIX[app] ?? app}:${id}`;
var unique = (values) => [...new Set(values.filter(Boolean))];
var origin = (value) => ["user_direct", "user_to_others", "third_party", "pasted", "app", "assistant"].includes(value);
var certainty = (value) => ["stated", "tentative", "hypothetical"].includes(value);
function validateFields(type, fields) {
  const allowed = { event: ["title", "start", "end", "location", "attendees", "category", "response", "description", "notes", "organizer"], task: ["title", "owner", "requester", "due", "blocked", "description", "status", "project", "priority"], preference: ["topic", "value", "recurrence"], rule: ["text", "checkable", "effect", "action", "targets", "channels", "window"], person: ["name", "handle", "email", "relation", "isUser"], fact: ["attribute", "value", "progress"] };
  for (const [field, value] of Object.entries(fields)) {
    if (!allowed[type].includes(field)) throw new Error(`unsupported ${type} field: ${field}`);
    if (Array.isArray(value) ? !value.every((item) => typeof item === "string") : typeof value !== "string" && typeof value !== "boolean" && (typeof value !== "object" || value === null)) throw new Error(`invalid ${type}.${field}`);
  }
}
function validateVersion(type, version) {
  if (!version.id || !["set", "replace", "correct", "cancel", "exception", "progress", "complete"].includes(version.change) || !version.sources.length || !certainty(version.certainty)) throw new Error("invalid version");
  ms(version.observedAt);
  if (version.effectiveFrom) ms(version.effectiveFrom);
  if (version.effectiveTo) ms(version.effectiveTo);
  if (version.change === "exception" && (!version.effectiveFrom || !version.effectiveTo || ms(version.effectiveFrom) >= ms(version.effectiveTo))) throw new Error("exception needs an ordered effective window");
  if (version.effectiveFrom && version.effectiveTo && ms(version.effectiveFrom) >= ms(version.effectiveTo)) throw new Error("invalid effective range");
  for (const source of version.sources) if (!source.messageId || !source.speaker || !source.excerpt || !origin(source.origin)) throw new Error("invalid source");
  validateFields(type, version.fields);
}
var effective = (version) => ms(version.effectiveFrom ?? version.observedAt);
var ordered = (versions) => [...versions].sort((a, b) => effective(a) - effective(b) || ms(a.observedAt) - ms(b.observedAt) || a.id.localeCompare(b.id));
function fold(record, at) {
  const now = at instanceof Date ? at.getTime() : ms(at), superseded = new Set(record.versions.flatMap((version) => version.supersedes ?? []));
  const fields = {}, progress = /* @__PURE__ */ new Set(), sources = /* @__PURE__ */ new Map(), history = [], pending = [];
  let status = record.stub ? "unknown" : "active";
  for (const version of ordered(record.versions)) {
    if (superseded.has(version.id) || ms(version.observedAt) > now) continue;
    if (effective(version) > now) {
      pending.push(clone(version));
      continue;
    }
    if (version.change === "exception" && !(ms(version.effectiveFrom) <= now && now < ms(version.effectiveTo))) continue;
    history.push(clone(version));
    for (const source of version.sources) sources.set(`${source.messageId}\0${source.speaker}\0${source.origin}\0${source.excerpt}`, clone(source));
    if (version.change === "cancel") status = "cancelled";
    if (version.change === "complete") status = "done";
    for (const [field, value] of Object.entries(version.fields)) {
      if (field === "progress") for (const item of value) {
        const key = normalized(item);
        if (key && !progress.has(key)) {
          progress.add(key);
          fields.progress ??= [];
          fields.progress.push(item);
        }
      }
      else fields[field] = clone(value);
    }
  }
  return { recordId: record.id, status, fields, history, pending, sources: [...sources.values()] };
}
var MemoryStore = class {
  constructor() {
    this.raws = /* @__PURE__ */ new Map();
    this.records = /* @__PURE__ */ new Map();
    this.index = { docs: /* @__PURE__ */ new Map(), df: /* @__PURE__ */ new Map(), averageLength: 0 };
  }
  reset() {
    this.raws.clear();
    this.records.clear();
    this.index = { docs: /* @__PURE__ */ new Map(), df: /* @__PURE__ */ new Map(), averageLength: 0 };
    this.indexedAt = void 0;
    this.latest = void 0;
  }
  now() {
    return this.latest;
  }
  addRaw(raw) {
    this.commit(/* @__PURE__ */ new Map([[raw.id, raw]]), [], raw.ts);
  }
  applyChanges(changes, at) {
    this.commit(/* @__PURE__ */ new Map(), changes, at);
  }
  getRecord(id) {
    const record = this.records.get(id);
    return record && clone(record);
  }
  getRawMessage(id) {
    const raw = this.raws.get(id);
    return raw && clone(raw);
  }
  ingestAppEvent(messageId, ts, op, data, source = "inbound") {
    const raw = rawFromEvent(messageId, ts, op, data, source), existing = this.raws.get(raw.id);
    if (existing) {
      if (JSON.stringify(existing) === JSON.stringify(raw)) return;
      throw new Error(`conflicting duplicate message: ${messageId}`);
    }
    try {
      this.commit(/* @__PURE__ */ new Map([[raw.id, raw]]), changesFromEvent(messageId, ts, op, data, source), ts);
    } catch {
      this.commit(/* @__PURE__ */ new Map([[raw.id, { ...raw, ingest: "failed" }]]), [], ts);
    }
  }
  search(query, filters = {}) {
    const at = filters.at ?? this.latest;
    if (!at) return [];
    const time = ms(at);
    if (this.indexedAt !== time) this.reindex(time);
    const wanted = terms(query), result = [], count2 = this.index.docs.size || 1;
    for (const document of this.index.docs.values()) {
      if (document.type === "record" && filters.types && (!document.recordType || !filters.types.includes(document.recordType))) continue;
      if (document.type === "record" && !filters.includeStubs && this.records.get(document.id)?.stub) continue;
      let score = 0;
      for (const term of wanted) {
        const frequency = document.terms.get(term) ?? 0;
        if (!frequency) continue;
        const df = this.index.df.get(term) ?? 0, idf = Math.log(1 + (count2 - df + 0.5) / (df + 0.5));
        score += idf * frequency * (K1 + 1) / (frequency + K1 * (1 - B + B * document.length / Math.max(1, this.index.averageLength)));
      }
      if (score) result.push({ type: document.type, id: document.id, score, text: document.text });
    }
    return result.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)).slice(0, filters.limit ?? 10);
  }
  commit(rawAdds, changes, at) {
    const nextRaws = new Map(this.raws), nextRecords = new Map(this.records);
    for (const raw of rawAdds.values()) {
      validateRaw(raw);
      const old = nextRaws.get(raw.id);
      if (old && JSON.stringify(old) !== JSON.stringify(raw)) throw new Error(`conflicting raw id: ${raw.id}`);
      nextRaws.set(raw.id, clone(raw));
    }
    for (const change of changes) {
      validateChange(change);
      const old = nextRecords.get(change.recordId);
      if (old && (old.type !== change.type || old.key !== change.key)) throw new Error("record identity cannot change");
      const duplicate = old?.versions.find((version) => version.id === change.version.id);
      if (duplicate) {
        if (JSON.stringify(duplicate) !== JSON.stringify(change.version)) throw new Error(`conflicting version id: ${change.version.id}`);
        continue;
      }
      const targets = new Set(change.version.supersedes ?? []);
      if (targets.size && change.version.change !== "correct") throw new Error("only corrections supersede versions");
      if (targets.size && [...targets].some((id) => !old?.versions.some((version) => version.id === id))) throw new Error("unknown correction target");
      nextRecords.set(change.recordId, { id: change.recordId, type: change.type, key: change.key, subject: old && change.subjectIsFallback ? old.subject : change.subject, aliases: unique([...old?.aliases ?? [], ...change.aliases ?? []]), appIds: unique([...old?.appIds ?? [], ...change.appIds ?? []]), stub: old ? old.stub && (change.stub ?? false) : change.stub ?? false, importance: change.importance ?? old?.importance ?? "normal", confidential: change.confidential ?? old?.confidential ?? false, dependsOn: unique([...old?.dependsOn ?? [], ...change.dependsOn ?? []]), needsReview: old?.needsReview, versions: [...old?.versions ?? [], clone(change.version)] });
    }
    const latest = maxTime(this.latest, at, ...[...rawAdds.values()].map((raw) => raw.ts), ...changes.map((change) => change.version.observedAt));
    const indexTime = latest === void 0 ? void 0 : ms(latest);
    const index = this.buildIndex(nextRecords, nextRaws, indexTime);
    this.raws = nextRaws;
    this.records = nextRecords;
    this.latest = latest;
    this.index = index;
    this.indexedAt = indexTime;
  }
  reindex(at) {
    this.index = this.buildIndex(this.records, this.raws, at);
    this.indexedAt = at;
  }
  buildIndex(records, raws, at) {
    const docs = /* @__PURE__ */ new Map(), add = (key, type, id, text2, recordType) => {
      const counts = count(text2);
      docs.set(key, { type, id, text: text2, terms: counts, length: [...counts.values()].reduce((sum, value) => sum + value, 0), recordType });
    };
    for (const raw of raws.values()) add(`raw\0${raw.id}`, "raw", raw.id, raw.segments.map((segment) => segment.text).join("\n"));
    if (at !== void 0) for (const record of records.values()) {
      const state = fold(record, new Date(at));
      add(`record\0${record.id}`, "record", record.id, [record.key, record.subject, ...record.aliases, ...Object.values(state.fields).flatMap((value) => Array.isArray(value) ? value : typeof value === "string" ? [value] : [])].join(" "), record.type);
    }
    const df = /* @__PURE__ */ new Map();
    let length = 0;
    for (const document of docs.values()) {
      length += document.length;
      for (const term of document.terms.keys()) df.set(term, (df.get(term) ?? 0) + 1);
    }
    return { docs, df, averageLength: docs.size ? length / docs.size : 0 };
  }
};
function validateRaw(raw) {
  if (!raw.id || !raw.ts || !raw.segments.length || !["chat", "event"].includes(raw.kind)) throw new Error("invalid raw message");
  ms(raw.ts);
  if (!raw.appIds.every((id) => typeof id === "string" && id.includes(":")) || !raw.segments.every((segment) => origin(segment.origin) && Boolean(segment.speaker) && typeof segment.text === "string")) throw new Error("invalid raw content");
}
function validateChange(change) {
  if (!change.recordId || !change.key || !change.subject || !["event", "task", "preference", "rule", "person", "fact"].includes(change.type)) throw new Error("invalid resolved change");
  validateVersion(change.type, change.version);
}
function count(text2) {
  const counts = /* @__PURE__ */ new Map();
  for (const term of terms(text2)) counts.set(term, (counts.get(term) ?? 0) + 1);
  return counts;
}
function maxTime(...values) {
  return values.filter((value) => Boolean(value)).reduce((last, value) => !last || ms(value) > ms(last) ? value : last, void 0);
}
function appFor(op) {
  return op.includes("event") || op.includes("rsvp") ? "calendar" : op.includes("task") ? "task" : op.includes("reminder") ? "reminder" : op.includes("person") ? "person" : op.includes("email") ? "email" : op.includes("doc") ? "doc" : "slack";
}
function externalId(op, data) {
  return op.includes("task") ? text(data.key) : text(data.id) ?? text(data.key) ?? text(data.doc_id);
}
function rawFromEvent(id, ts, op, data, source) {
  const app = appFor(op), appId = namespaced(app, externalId(op, data) ?? id), attribution = attributionFor(op, data, source);
  return { id, ts, kind: "event", source, op, segments: [{ ...attribution, text: decoded(data) }], appIds: [appId], threadId: text(data.thread_id), ingest: "indexed" };
}
function changesFromEvent(messageId, ts, op, data, source) {
  const type = op.includes("event") || op === "rsvp_event" ? "event" : op === "add_task" || op === "update_task" || op.includes("reminder") ? "task" : op === "add_person" ? "person" : void 0, id = externalId(op, data);
  if (!type || !id) return [];
  const appId = namespaced(appFor(op), id), fields = eventFields(type, op, data), change = op === "cancel_event" ? "cancel" : op === "complete_reminder" ? "complete" : op.startsWith("update_") ? "replace" : "set", attribution = attributionFor(op, data, source), subject = type === "person" ? text(data.name) : text(data.title);
  return [{ recordId: appId, type, key: appId, subject: subject ?? id, subjectIsFallback: subject === void 0, aliases: [text(data.name), text(data.handle) ?? text(data.slack), text(data.email)].filter((value) => Boolean(value)), appIds: [appId], stub: partialOperation(op), version: { id: `${messageId}:${op}`, change, fields, observedAt: ts, certainty: "stated", sources: [{ messageId, speaker: attribution.speaker, origin: attribution.origin, excerpt: decoded(data).slice(0, 500) || op }] } }];
}
function eventFields(type, op, data) {
  const allowed = { event: ["title", "start", "end", "location", "attendees", "category", "description", "notes", "organizer"], task: ["title", "owner", "requester", "due", "blocked", "description", "status", "project", "priority"], person: ["name", "handle", "email", "relation", "isUser"], preference: [], rule: [], fact: [] }, fields = {};
  for (const key of allowed[type]) if (data[key] !== void 0 && data[key] !== null) fields[key] = data[key];
  if (type === "task") {
    const assignee = text(data.assignee), reporter = text(data.reporter);
    if (assignee !== void 0) fields.owner = assignee;
    if (reporter !== void 0) fields.requester = reporter;
  }
  if (type === "person") {
    const slack = text(data.slack);
    if (slack !== void 0) fields.handle = slack;
  }
  if (type === "event" && op === "rsvp_event" && typeof data.response === "string") fields.response = data.response;
  if (type === "task" && op.includes("reminder")) {
    const title = text(data.text) ?? text(data.title), due = text(data.due) ?? text(data.at);
    if (fields.title === void 0 && title !== void 0) fields.title = title;
    if (fields.due === void 0 && due !== void 0) fields.due = due;
  }
  return fields;
}
function partialOperation(op) {
  return op === "update_event" || op === "cancel_event" || op === "rsvp_event" || op === "update_task" || op === "add_task_comment" || op === "complete_reminder";
}
function attributionFor(op, data, source) {
  const speaker = text(data.from) ?? text(data.author) ?? text(data.by) ?? text(data.created_by) ?? (source === "user" ? "user" : source === "assistant" ? "assistant" : "unknown");
  if (source === "assistant") return { speaker, origin: "assistant" };
  if (source === "user") return { speaker, origin: "user_to_others" };
  if (["add_message", "add_email", "add_doc_comment", "add_task_comment"].includes(op)) return { speaker, origin: "third_party" };
  return { speaker, origin: "app" };
}
function decoded(value) {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value === null) return "null";
  if (Array.isArray(value)) return value.map(decoded).join(" ");
  return value && typeof value === "object" ? Object.values(value).map(decoded).join(" ") : "";
}
function text(value) {
  return typeof value === "string" ? value : void 0;
}

// src/server.ts
var memory = new MemoryStore();
var server = (0, import_node_http.createServer)((request, response) => {
  const send = (status, body) => {
    response.writeHead(status, { "Content-Type": "application/json" });
    response.end(JSON.stringify(body));
  };
  const abstention = "I don't know yet.";
  if (request.method === "GET" && request.url === "/health") {
    send(200, { ok: true });
    return;
  }
  if (request.method !== "POST") {
    send(404, { error: "not found" });
    return;
  }
  const chunks = [];
  request.on("data", (chunk) => {
    chunks.push(chunk);
  });
  request.on("end", () => {
    try {
      const input = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      switch (request.url) {
        case "/reset":
          memory.reset();
          send(200, { ok: true });
          break;
        case "/message":
          if (!("message" in input)) throw new Error("missing message");
          send(200, { ok: true });
          break;
        case "/answer":
          if (!("question" in input)) throw new Error("missing question");
          send(200, { answer: abstention, evidence: [], trace: [] });
          break;
        case "/act":
          if (!("request" in input)) throw new Error("missing request");
          send(200, { reply: abstention, trace: [] });
          break;
        default:
          send(404, { error: "not found" });
      }
    } catch {
      if (request.url === "/answer") {
        send(200, { answer: abstention, evidence: [], trace: [] });
      } else if (request.url === "/act") {
        send(200, { reply: abstention, trace: [] });
      } else {
        send(400, { error: "invalid request" });
      }
    }
  });
});
server.listen(Number(process.env.PORT || 8e3), "0.0.0.0");
