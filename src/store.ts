import { type Change, type CurrentState, type LedgerEntry, type MemoryRecord, type Origin, type RawMessage, type RecordType, type ResolvedChange, type SearchFilters, type SearchHit, type Source, type Tombstone, type Version } from "./types";

const PREFIX: Record<string, string> = { calendar: "calendar", task: "task", reminder: "reminder", person: "person", slack: "slack", email: "email", doc: "doc" };
const K1 = 1.2, B = 0.75;
const clone = <T>(value: T): T => structuredClone(value);
const ms = (value: string) => { const time = Date.parse(value); if (Number.isNaN(time)) throw new Error(`invalid ISO timestamp: ${value}`); return time; };
const normalized = (value: string) => value.normalize("NFKC").trim().toLocaleLowerCase();
const stem = (word: string) => /^\p{L}{3,}[^s\P{L}]s$/u.test(word) ? word.slice(0, -1) : word;
export const terms = (value: string) => (normalized(value).match(/[\p{L}\p{M}\p{N}_]+/gu) ?? []).map(stem);
/** Sentence, semicolon and line units: the granularity of redaction and of forget cues. */
export const clauses = (value: string) => value.split(/(?<=[.;!?])\s+|(?<=;)\s*|\n+/u).filter(part => part.trim());
const namespaced = (app: string, id: string) => `${PREFIX[app] ?? app}:${id}`;
const unique = (values: string[]) => [...new Set(values.filter(Boolean))];
const origin = (value: unknown): value is Origin => ["user_direct", "user_to_others", "third_party", "pasted", "app", "assistant"].includes(value as string);
const certainty = (value: unknown) => ["stated", "tentative", "hypothetical"].includes(value as string);

interface Document { type: "raw" | "record"; id: string; text: string; terms: Map<string, number>; length: number; sources: Source[]; recordType?: RecordType; }
interface Index { docs: Map<string, Document>; df: Map<string, number>; averageLength: number; }

function validateFields(type: RecordType, fields: Record<string, unknown>): void {
  const allowed: Record<RecordType, string[]> = { event: ["title", "start", "end", "location", "attendees", "category", "response", "description", "notes", "organizer"], task: ["title", "owner", "requester", "due", "blocked", "description", "status", "project", "priority"], preference: ["topic", "value", "recurrence"], rule: ["text", "checkable", "effect", "action", "targets", "channels", "window"], person: ["name", "handle", "email", "relation", "isUser"], fact: ["attribute", "value", "progress"] };
  for (const [field, value] of Object.entries(fields)) {
    if (!allowed[type].includes(field)) throw new Error(`unsupported ${type} field: ${field}`);
    if (Array.isArray(value) ? !value.every(item => typeof item === "string") : typeof value !== "string" && typeof value !== "boolean" && (typeof value !== "object" || value === null)) throw new Error(`invalid ${type}.${field}`);
  }
}
function validateVersion(type: RecordType, version: Version): void {
  if (!version.id || !["set", "replace", "correct", "cancel", "exception", "progress", "complete"].includes(version.change) || !version.sources.length || !certainty(version.certainty)) throw new Error("invalid version");
  ms(version.observedAt); if (version.effectiveFrom) ms(version.effectiveFrom); if (version.effectiveTo) ms(version.effectiveTo);
  if (version.change === "exception" && (!version.effectiveFrom || !version.effectiveTo || ms(version.effectiveFrom) >= ms(version.effectiveTo))) throw new Error("exception needs an ordered effective window");
  if (version.effectiveFrom && version.effectiveTo && ms(version.effectiveFrom) >= ms(version.effectiveTo)) throw new Error("invalid effective range");
  for (const source of version.sources) if (!source.messageId || !source.speaker || !source.excerpt || !origin(source.origin)) throw new Error("invalid source");
  validateFields(type, version.fields as Record<string, unknown>);
}
const effective = (version: Version) => ms(version.effectiveFrom ?? version.observedAt);
const ordered = (versions: Version[]) => [...versions].sort((a, b) => effective(a) - effective(b) || ms(a.observedAt) - ms(b.observedAt) || a.id.localeCompare(b.id));

export function fold(record: MemoryRecord, at: string | Date): CurrentState {
  const now = at instanceof Date ? at.getTime() : ms(at), superseded = new Set(record.versions.flatMap(version => version.supersedes ?? []));
  const fields: Record<string, unknown> = {}, progress = new Set<string>(), sources = new Map<string, Source>(), history: Version[] = [], pending: Version[] = [];
  let status: CurrentState["status"] = record.stub ? "unknown" : "active";
  for (const version of ordered(record.versions)) {
    if (superseded.has(version.id) || ms(version.observedAt) > now) continue; // knowledge did not exist yet
    if (effective(version) > now) { pending.push(clone(version)); continue; }
    if (version.change === "exception" && !(ms(version.effectiveFrom!) <= now && now < ms(version.effectiveTo!))) continue;
    history.push(clone(version));
    for (const source of version.sources) sources.set(`${source.messageId}\0${source.speaker}\0${source.origin}\0${source.excerpt}`, clone(source));
    if (version.change === "cancel") status = "cancelled";
    if (version.change === "complete") status = "done";
    for (const [field, value] of Object.entries(version.fields)) {
      if (field === "progress") for (const item of value as string[]) { const key = normalized(item); if (key && !progress.has(key)) { progress.add(key); (fields.progress ??= [] as string[]); (fields.progress as string[]).push(item); } }
      else fields[field] = clone(value);
    }
  }
  for (const field of record.withheld ?? []) delete fields[field];
  if (record.withheld?.includes("__status")) status = "unknown";
  return { recordId: record.id, status, fields, history, pending, sources: [...sources.values()] };
}

export class MemoryStore {
  private raws = new Map<string, RawMessage>();
  private records = new Map<string, MemoryRecord>();
  private index: Index = { docs: new Map(), df: new Map(), averageLength: 0 };
  private indexedAt?: number;
  private latest?: string;
  private tombstones = new Map<string, Tombstone>();
  private held = new Set<string>();
  private ledger = new Map<string, LedgerEntry>();
  private contentGuard?: (text: string) => boolean;

  reset(): void { this.raws.clear(); this.records.clear(); this.tombstones.clear(); this.held.clear(); this.ledger.clear(); this.index = { docs: new Map(), df: new Map(), averageLength: 0 }; this.indexedAt = undefined; this.latest = undefined; }
  now(): string | undefined { return this.latest; }
  advanceTime(at: string): void {
    const latest = maxTime(this.latest, at);
    if (!latest || latest === this.latest) return;
    this.latest = latest; this.indexedAt = undefined;
  }
  addRaw(raw: RawMessage): void { this.commit(new Map([[raw.id, raw]]), [], raw.ts); }
  applyChanges(changes: ResolvedChange[], at?: string): void { this.commit(new Map(), changes, at); }
  getRecord(id: string): MemoryRecord | undefined { const record = this.records.get(id); return record && clone(record); }
  getRawMessage(id: string): RawMessage | undefined { const raw = this.raws.get(id); return raw && clone(raw); }
  rawMessages(): RawMessage[] { return [...this.raws.values()].map(clone); }
  memoryRecords(): MemoryRecord[] { return [...this.records.values()].map(clone); }
  tombstoneEntries(): Tombstone[] { return [...this.tombstones.values()].map(clone); }
  addTombstone(tombstone: Tombstone): void { this.tombstones.set(tombstone.id, clone(tombstone)); }
  setContentGuard(guard: (text: string) => boolean): void { this.contentGuard = guard; }
  hold(ids: string[]): void { for (const id of ids) this.held.add(id); this.indexedAt = undefined; }
  heldIds(): string[] { return [...this.held]; }
  getLedger(fingerprint: string): LedgerEntry | undefined { const entry = this.ledger.get(fingerprint); return entry && clone(entry); }
  beginOperation(entry: LedgerEntry): boolean {
    const old = this.ledger.get(entry.fingerprint);
    if (old?.state === "pending" || old?.state === "completed") return false;
    this.ledger.set(entry.fingerprint, clone(entry)); return true;
  }
  finishOperation(fingerprint: string, state: LedgerEntry["state"], resultId?: string): void {
    const old = this.ledger.get(fingerprint); if (!old) return;
    this.ledger.set(fingerprint, { ...old, state, ...(resultId ? { resultId } : {}) });
  }
  replacePrivacyState(raws: RawMessage[], records: MemoryRecord[], at?: string, renamed = new Map<string, string>()): void {
    const nextRaws = new Map(raws.map(raw => [raw.id, clone(raw)])), nextRecords = new Map(records.map(record => [record.id, clone(record)]));
    for (const raw of nextRaws.values()) validateRaw(raw);
    for (const record of nextRecords.values()) for (const version of record.versions) validateVersion(record.type, version);
    const latest = maxTime(this.latest, at);
    const indexTime = latest === undefined ? undefined : ms(latest);
    // Holds follow a renamed record, and no old record id lingers in the hold list.
    for (const [old, next] of renamed) if (this.held.delete(old) && nextRecords.has(next)) this.held.add(next);
    for (const id of this.records.keys()) if (!nextRecords.has(id)) this.held.delete(id);
    this.raws = nextRaws; this.records = nextRecords; this.latest = latest; this.index = this.buildIndex(nextRecords, nextRaws, indexTime); this.indexedAt = indexTime;
  }

  ingestAppEvent(messageId: string, ts: string, op: string, data: Record<string, unknown>, source: "inbound" | "user" | "assistant" = "inbound", screen?: (raw: RawMessage) => RawMessage | undefined): void {
    const unscreened = rawFromEvent(messageId, ts, op, data, source), raw = screen ? screen(unscreened) : unscreened;
    if (!raw) { this.advanceTime(ts); return; }
    const existing = this.raws.get(raw.id);
    if (existing) { if (JSON.stringify(existing) === JSON.stringify(raw)) return; throw new Error(`conflicting duplicate message: ${messageId}`); }
    try {
      this.commit(new Map([[raw.id, raw]]), changesFromEvent(messageId, ts, op, data, source), ts);
    } catch {
      // The supplied screening callback has already run; fallback evidence is therefore safe to retain.
      this.commit(new Map([[raw.id, { ...raw, ingest: "failed" }]]), [], ts);
    }
  }
  search(query: string, filters: SearchFilters = {}): SearchHit[] {
    const at = filters.at ?? this.latest; if (!at) return []; const time = ms(at); if (this.indexedAt !== time) this.reindex(time);
    const hidden = this.hiddenKeys(), wanted = terms(query), result: SearchHit[] = [], count = this.index.docs.size || 1;
    for (const document of this.index.docs.values()) {
      if (hidden.has(`${document.type}\0${document.id}`)) continue;
      if (document.type === "record" && filters.types && (!document.recordType || !filters.types.includes(document.recordType))) continue;
      if (document.type === "record" && (!filters.includeStubs && this.records.get(document.id)?.stub || this.records.get(document.id)?.needsReview)) continue;
      let score = 0;
      for (const term of wanted) { const frequency = document.terms.get(term) ?? 0; if (!frequency) continue; const df = this.index.df.get(term) ?? 0, idf = Math.log(1 + (count - df + .5) / (df + .5)); score += idf * frequency * (K1 + 1) / (frequency + K1 * (1 - B + B * document.length / Math.max(1, this.index.averageLength))); }
      if (score) result.push({ type: document.type, id: document.id, score, text: document.text, sources: clone(document.sources) });
    }
    return result.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)).slice(0, filters.limit ?? 10);
  }

  /** Messages and records that may be shown, searched or sent to a model. */
  visibleRaws(): RawMessage[] { const hidden = this.hiddenKeys(); return [...this.raws.values()].filter(raw => !hidden.has(`raw\0${raw.id}`)).map(clone); }
  visibleRecords(): MemoryRecord[] { const hidden = this.hiddenKeys(); return [...this.records.values()].filter(record => !hidden.has(`record\0${record.id}`) && !record.needsReview).map(clone); }
  /** A hold reaches records citing a held message, their dependents, and the events of those app objects. */
  private hiddenKeys(): Set<string> {
    const hidden = new Set<string>();
    if (!this.held.size) return hidden;
    const records = new Set<string>();
    let grew = true;
    while (grew) {
      grew = false;
      for (const record of this.records.values()) if (!records.has(record.id) && (this.held.has(record.id) || record.dependsOn.some(id => records.has(id) || this.held.has(id)) || record.versions.some(v => v.sources.some(s => this.held.has(s.messageId))))) { records.add(record.id); grew = true; }
    }
    const appIds = new Set([...records].flatMap(id => this.records.get(id)!.appIds));
    for (const id of records) hidden.add(`record\0${id}`);
    for (const raw of this.raws.values()) if (this.held.has(raw.id) || raw.appIds.some(id => appIds.has(id))) hidden.add(`raw\0${raw.id}`);
    return hidden;
  }

  private commit(rawAdds: Map<string, RawMessage>, changes: ResolvedChange[], at?: string): void {
    const nextRaws = new Map(this.raws), nextRecords = new Map(this.records);
    for (const raw of rawAdds.values()) { validateRaw(raw); const old = nextRaws.get(raw.id); if (old && JSON.stringify(old) !== JSON.stringify(raw)) throw new Error(`conflicting raw id: ${raw.id}`); nextRaws.set(raw.id, clone(raw)); }
    for (const change of changes) {
      validateChange(change); const old = nextRecords.get(change.recordId);
      if (change.version.sources.some(source => this.held.has(source.messageId))) throw new Error("held content cannot authorize a write");
      if (change.version.sources.some(source => [...this.tombstones.values()].some(tombstone => tombstone.messageIds.includes(source.messageId)))) throw new Error("forgotten source cannot authorize a write");
      if (this.contentGuard?.([change.key, change.subject, ...(change.aliases ?? []), ...Object.values(change.version.fields).flatMap(value => Array.isArray(value) ? value : typeof value === "string" ? [value] : [])].join(" "))) throw new Error("forgotten content cannot authorize a write");
      if ((change.type === "rule" || change.type === "preference") && !hasVerifiedDirectSource(change.version.sources, nextRaws)) throw new Error("rules and preferences require a verified direct-user source");
      if (old && (old.type !== change.type || old.key !== change.key)) throw new Error("record identity cannot change");
      const duplicate = old?.versions.find(version => version.id === change.version.id);
      if (duplicate) { if (JSON.stringify(duplicate) !== JSON.stringify(change.version)) throw new Error(`conflicting version id: ${change.version.id}`); continue; }
      const targets = new Set(change.version.supersedes ?? []);
      if (targets.size && change.version.change !== "correct") throw new Error("only corrections supersede versions");
      if (targets.size && [...targets].some(id => !old?.versions.some(version => version.id === id))) throw new Error("unknown correction target");
      nextRecords.set(change.recordId, { id: change.recordId, type: change.type, key: change.key, subject: old && change.subjectIsFallback ? old.subject : change.subject, aliases: unique([...(old?.aliases ?? []), ...(change.aliases ?? [])]), appIds: unique([...(old?.appIds ?? []), ...(change.appIds ?? [])]), stub: old ? old.stub && (change.stub ?? false) : change.stub ?? false, importance: change.importance ?? old?.importance ?? "normal", confidential: change.confidential ?? old?.confidential ?? false, dependsOn: unique([...(old?.dependsOn ?? []), ...(change.dependsOn ?? [])]), needsReview: old?.needsReview, withheld: (old?.withheld ?? []).filter(field => field !== "__status" || (change.version.change !== "cancel" && change.version.change !== "complete")).filter(field => !Object.prototype.hasOwnProperty.call(change.version.fields, field)), versions: [...(old?.versions ?? []), clone(change.version)] });
    }
    const latest = maxTime(this.latest, at, ...[...rawAdds.values()].map(raw => raw.ts), ...changes.map(change => change.version.observedAt));
    const indexTime = latest === undefined ? undefined : ms(latest);
    const index = this.buildIndex(nextRecords, nextRaws, indexTime);
    this.raws = nextRaws; this.records = nextRecords; this.latest = latest; this.index = index; this.indexedAt = indexTime;
  }
  private reindex(at: number): void { this.index = this.buildIndex(this.records, this.raws, at); this.indexedAt = at; }
  private buildIndex(records: Map<string, MemoryRecord>, raws: Map<string, RawMessage>, at?: number): Index {
    const docs = new Map<string, Document>(), add = (key: string, type: "raw" | "record", id: string, text: string, sources: Source[], recordType?: RecordType) => { const counts = count(text); docs.set(key, { type, id, text, terms: counts, length: [...counts.values()].reduce((sum, value) => sum + value, 0), sources: clone(sources), recordType }); };
    for (const raw of raws.values()) add(`raw\0${raw.id}`, "raw", raw.id, raw.segments.map(segment => segment.text).join("\n"), raw.segments.map(segment => ({ messageId: raw.id, speaker: segment.speaker, origin: segment.origin, excerpt: segment.text })));
    if (at !== undefined) for (const record of records.values()) { const state = fold(record, new Date(at)); add(`record\0${record.id}`, "record", record.id, [record.key, record.subject, ...record.aliases, ...Object.values(state.fields).flatMap(value => Array.isArray(value) ? value : typeof value === "string" ? [value] : [])].join(" "), state.sources, record.type); }
    const df = new Map<string, number>(); let length = 0; for (const document of docs.values()) { length += document.length; for (const term of document.terms.keys()) df.set(term, (df.get(term) ?? 0) + 1); }
    return { docs, df, averageLength: docs.size ? length / docs.size : 0 };
  }
}

function validateRaw(raw: RawMessage): void { if (!raw.id || !raw.ts || !raw.segments.length || !["chat", "event"].includes(raw.kind)) throw new Error("invalid raw message"); ms(raw.ts); if (!raw.appIds.every(id => typeof id === "string" && id.includes(":")) || !raw.segments.every(segment => origin(segment.origin) && Boolean(segment.speaker) && typeof segment.text === "string")) throw new Error("invalid raw content"); }
function validateChange(change: ResolvedChange): void { if (!change.recordId || !change.key || !change.subject || !["event", "task", "preference", "rule", "person", "fact"].includes(change.type)) throw new Error("invalid resolved change"); validateVersion(change.type, change.version); }
function hasVerifiedDirectSource(sources: Source[], raws: Map<string, RawMessage>): boolean {
  return sources.some(source => raws.get(source.messageId)?.segments.some(segment => segment.origin === "user_direct" && segment.speaker === source.speaker && segment.text.includes(source.excerpt)));
}
function count(text: string): Map<string, number> { const counts = new Map<string, number>(); for (const term of terms(text)) counts.set(term, (counts.get(term) ?? 0) + 1); return counts; }
function maxTime(...values: (string | undefined)[]): string | undefined { return values.filter((value): value is string => Boolean(value)).reduce<string | undefined>((last, value) => !last || ms(value) > ms(last) ? value : last, undefined); }
function appFor(op: string): string { return op.includes("event") || op.includes("rsvp") ? "calendar" : op.includes("task") ? "task" : op.includes("reminder") ? "reminder" : op.includes("person") ? "person" : op.includes("email") ? "email" : op.includes("doc") ? "doc" : "slack"; }
function externalId(op: string, data: Record<string, unknown>): string | undefined { return op.includes("task") ? text(data.key) : text(data.id) ?? text(data.key) ?? text(data.doc_id); }
function rawFromEvent(id: string, ts: string, op: string, data: Record<string, unknown>, source: "inbound" | "user" | "assistant"): RawMessage { const app = appFor(op), appId = namespaced(app, externalId(op, data) ?? id), attribution = attributionFor(op, data, source); return { id, ts, kind: "event", source, op, segments: [{ ...attribution, text: decoded(data) }], appIds: [appId], threadId: text(data.thread_id), ingest: "indexed" }; }
function changesFromEvent(messageId: string, ts: string, op: string, data: Record<string, unknown>, source: "inbound" | "user" | "assistant"): ResolvedChange[] {
  const type: RecordType | undefined = op.includes("event") || op === "rsvp_event" ? "event" : op === "add_task" || op === "update_task" || op.includes("reminder") ? "task" : op === "add_person" ? "person" : undefined, id = externalId(op, data); if (!type || !id) return [];
  const appId = namespaced(appFor(op), id), fields = eventFields(type, op, data), change: Change = op === "cancel_event" ? "cancel" : op === "complete_reminder" ? "complete" : op.startsWith("update_") ? "replace" : "set", attribution = attributionFor(op, data, source), subject = type === "person" ? text(data.name) : text(data.title);
  return [{ recordId: appId, type, key: appId, subject: subject ?? id, subjectIsFallback: subject === undefined, aliases: [text(data.name), text(data.handle) ?? text(data.slack), text(data.email)].filter((value): value is string => Boolean(value)), appIds: [appId], stub: partialOperation(op), version: { id: `${messageId}:${op}`, change, fields, observedAt: ts, certainty: "stated", sources: [{ messageId, speaker: attribution.speaker, origin: attribution.origin, excerpt: decoded(data).slice(0, 500) || op }] } }];
}
function eventFields(type: RecordType, op: string, data: Record<string, unknown>): Record<string, unknown> { const allowed: Record<RecordType, string[]> = { event: ["title", "start", "end", "location", "attendees", "category", "description", "notes", "organizer"], task: ["title", "owner", "requester", "due", "blocked", "description", "status", "project", "priority"], person: ["name", "handle", "email", "relation", "isUser"], preference: [], rule: [], fact: [] }, fields: Record<string, unknown> = {}; for (const key of allowed[type]) if (data[key] !== undefined && data[key] !== null) fields[key] = data[key]; if (type === "task") { const assignee = text(data.assignee), reporter = text(data.reporter); if (assignee !== undefined) fields.owner = assignee; if (reporter !== undefined) fields.requester = reporter; } if (type === "person") { const slack = text(data.slack); if (slack !== undefined) fields.handle = slack; } if (type === "event" && op === "rsvp_event" && typeof data.response === "string") fields.response = data.response; if (type === "task" && op.includes("reminder")) { const title = text(data.text) ?? text(data.title), due = text(data.due) ?? text(data.at); if (fields.title === undefined && title !== undefined) fields.title = title; if (fields.due === undefined && due !== undefined) fields.due = due; } return fields; }
function partialOperation(op: string): boolean { return op === "update_event" || op === "cancel_event" || op === "rsvp_event" || op === "update_task" || op === "add_task_comment" || op === "complete_reminder"; }
function attributionFor(op: string, data: Record<string, unknown>, source: "inbound" | "user" | "assistant"): Pick<Source, "speaker" | "origin"> { const speaker = text(data.from) ?? text(data.author) ?? text(data.by) ?? text(data.created_by) ?? (source === "user" ? "user" : source === "assistant" ? "assistant" : "unknown"); if (source === "assistant") return { speaker, origin: "assistant" }; if (source === "user") return { speaker, origin: "user_to_others" }; if (["add_message", "add_email", "add_doc_comment", "add_task_comment"].includes(op)) return { speaker, origin: "third_party" }; return { speaker, origin: "app" }; }
export function decoded(value: unknown): string { if (typeof value === "string") return value; if (typeof value === "number" || typeof value === "boolean") return String(value); if (value === null) return "null"; if (Array.isArray(value)) return value.map(decoded).join(" "); return value && typeof value === "object" ? Object.values(value as Record<string, unknown>).map(decoded).join("\n") : ""; }
function text(value: unknown): string | undefined { return typeof value === "string" ? value : undefined; }
