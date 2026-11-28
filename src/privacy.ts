import { createHmac, randomBytes } from "node:crypto";
import { type ForgetIntentProposal, type MemoryRecord, type Origin, type RawMessage, type ResolvedChange, type Segment, type Tombstone, type Version } from "./types";
import { MemoryStore, clauses, decoded } from "./store";

// ---------- text normalisation (the same at both ends of every match) ----------
const ignored = new Set(["about", "and", "forget", "from", "is", "my", "of", "please", "that", "the", "this", "told", "what", "with", "your"]);
const normal = (s: string) => s.normalize("NFKC").replace(/[­​-‍⁠﻿]/gu, "").toLocaleLowerCase().replace(/[‘’]/gu, "'");
const singular = (word: string) => /^\p{L}{3,}[^s\P{L}]s$/u.test(word) ? word.slice(0, -1) : word;
export const anchors = (s: string) => {
  // Numbers are canonical before tokenising, so "4.5 million", "4,500,000" and "4500000" agree.
  const value = normal(s)
    .replace(/\b(\d[\d,]*(?:\.\d+)?)\s*(?:million|m)\b/gu, (_, n: string) => String(Math.round(Number(n.replace(/,/g, "")) * 1_000_000)))
    .replace(/(?<=\d),(?=\d{2,3}\b)/gu, "");
  return [...new Set((value.match(/[\p{L}\p{M}\p{N}_]+/gu) ?? []).filter(w => (w.length > 1 || /^\d$/u.test(w)) && !ignored.has(w)).map(singular))];
};
// Words that belong to the request itself, never to the thing being forgotten.
const filler = new Set(("forget forgot erase delete remove scrub wipe drop don dont do not keep store save remember pretend never ever you me we us our he she his her their its it that this these those them " +
  "what told say said tell mentioned shared about everything anything all any anywhere can could would will won want need to for in on at please actually hey ok okay also so and or an the my your of from with " +
  "thank thanks anymore now again record memory related earlier before just").split(" ").map(singular));
const content = (s: string) => anchors(s).filter(word => !filler.has(word));
const hasAnchors = (text: string, wanted: string[]) => { const found = new Set(anchors(text)); return wanted.length > 0 && wanted.every(x => found.has(x)); };
const hasAny = (text: string, targets: string[][]) => targets.some(wanted => hasAnchors(text, wanted));

// ---------- cue classes (plan: forgetting amendment) ----------
type Cue = "strict" | "removal" | "none";
interface CueClause { cue: Exclude<Cue, "none">; text: string; target: string[]; weak: boolean; }
const retention = /\b(?:never|don't|dont|do not)\s+(?:ever\s+)?forget\b|\bforget(?:ting)?\s+to\b|\bforgetting\b|\bdid\s+(?:you|i|we)\s+forget\b|\b(?:i|we)(?:'ll|'d)?\s+(?:(?:might|may|will|would|could|can|always|often|usually|sometimes|never|totally|tend to|keep)\s+)*forget\b/gu;
const memoryPhrase = /\bforget\b|\bwhat\s+i(?:'ve)?\s+(?:said|told|mentioned|shared)\b|\bi\s+(?:said|told you|mentioned|shared)\b|\bmemory\b|\breminder of\b|\b(?:everything|anything)\s+about\b|\bpretend\b|\b(?:don't|dont|do not)\s+(?:keep|store|save|remember)\b/u;
// The app noun must be the object of the verb ("delete the reminder"), not a modifier ("my email password").
const appOperation = /\b(?:remove|delete|cancel|drop|erase|wipe)\b(?:\s+(?!and\b)[\p{L}\p{N}_'-]+){0,4}?\s+(?:invite|calendar|events?|reminders?|emails?|docs?|documents?|tasks?|meetings?)(?=$|\s*[,.!?;]|\s+(?:from|for|on|at|with|about|to|and)\b)/u;
const removalVerb = /\b(?:forget|erase|delete|remove|scrub|wipe|drop)\b|\b(?:don't|dont|do not)\s+(?:keep|store|save|remember)\b|\bpretend\s+(?:that\s+)?i\s+never\b/u;
const strictLead = /^(?:(?:please|actually|hey|ok|okay|also|so|and)\b[,!]?\s+)*forget\b/u;

function classify(clause: string): CueClause | undefined {
  const value = normal(clause).trim().replace(retention, " ").trim();
  if (!removalVerb.test(value)) return undefined;
  const remembers = memoryPhrase.test(value);
  if (!remembers && appOperation.test(value)) return undefined;
  const strict = strictLead.test(value) && !/\?\s*$/u.test(value);
  const target = content(value.replace(/(?:,\s*|\s+and\s+)(?:don't|dont|do not|any|all)\b.*$/u, ""));
  return { cue: strict ? "strict" : "removal", text: clause, target, weak: !remembers && !/\bforget\b/u.test(value) };
}
const cueClauses = (segments: Segment[]) => segments.flatMap(s => s.origin === "user_direct" ? clauses(s.text).flatMap(c => classify(c) ?? []) : []);
// A memory request, as opposed to a removal verb in ordinary speech ("drop the kids off").
const memoryRequest = (c: CueClause) => c.cue === "strict" || !c.weak;
const calendar = new Set("monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september october november december today tomorrow tonight yesterday".split(" ").map(singular));
const isForgetRequest = (segments: Segment[]) => cueClauses(segments).some(memoryRequest);
export function cueOf(segments: Segment[]): Cue { const found = cueClauses(segments); return found.some(c => c.cue === "strict") ? "strict" : found.length ? "removal" : "none"; }

export function authorize(origin: Origin, kind: "preference" | "rule" | "forget" | "action" | "fact"): boolean { return kind === "fact" || origin === "user_direct"; }
export function segmentChat(turns: unknown): Segment[] {
  if (!Array.isArray(turns)) return [];
  return turns.flatMap(turn => {
    if (!turn || typeof turn !== "object") return [];
    const { role, content: body } = turn as Record<string, unknown>;
    if ((role !== "user" && role !== "assistant") || typeof body !== "string") return [];
    if (role === "assistant") return [{ origin: "assistant" as const, speaker: role, text: body }];
    const output: Segment[] = []; let pasted = false;
    for (const line of body.split("\n")) {
      // A forwarding/paste/quote lead taints the remainder of this turn.  A blank
      // line is presentation, not a new authority boundary.
      if (pasteLead(line) || quote(line) || attributed(line)) pasted = true;
      const origin: Origin = pasted ? "pasted" : "user_direct";
      const previous = output[output.length - 1];
      if (previous?.origin === origin) previous.text += `\n${line}`; else output.push({ origin, speaker: "user", text: line });
    }
    return output.filter(s => s.text.trim());
  });
}
const pasteLead = (s: string) => /^\s*(?:fwd?\s*:|forwarded(?:\s+(?:message|email|text))?\s*:|pasting\b|here(?:'s| is)\s+(?:the\s+)?(?:email|message|text)|from\s*:|subject\s*:|-{3,}\s*(?:forwarded|original))/iu.test(s);
const quote = (s: string) => /^\s*(?:>|[“”"'])/u.test(s);
const attributed = (s: string) => /^\s*[^:\n]{1,80}\s+(?:said|wrote|texted|emailed)\s*:/iu.test(s);

/** What the extraction call said about privacy. `undefined`: no usable answer. `null`: it saw no request. */
export type PrivacyResult = ForgetIntentProposal | null | undefined;
export function readProposal(value: unknown): PrivacyResult {
  if (value === null) return null;
  if (!value || typeof value !== "object") return undefined;
  const p = value as Record<string, unknown>, strings = (list: unknown) => Array.isArray(list) && list.every(x => typeof x === "string");
  const valid = (p.intent === "forget" || p.intent === "unclear") && Number.isInteger(p.segmentIndex) && typeof p.evidence === "string" && typeof p.targetPhrase === "string" && strings(p.candidateIds) && strings(p.uniqueTerms);
  return valid ? value as ForgetIntentProposal : undefined;
}

interface Match { rawIds: string[]; recordIds: string[]; }
interface Deletion { targets: string[][]; rawIds: Set<string>; recordIds: Set<string>; wholeIds?: Set<string>; }
/** `segments` is aligned with the input: undefined where nothing from that segment may be persisted or used. */
export interface ChatOutcome { stored: boolean; forgot: boolean; segments: (Segment | undefined)[]; }

export class PrivacyService {
  private key = randomBytes(32);
  private previousChat?: string;
  constructor(private readonly store: MemoryStore) { store.setContentGuard(text => this.matches(text, {})); }
  reset(): void { this.store.reset(); this.previousChat = undefined; this.key = randomBytes(32); }

  ingestChat(message: Record<string, unknown>, proposed?: unknown, offered?: string[]): boolean { return this.commitChat(message, proposed, offered).stored; }

  commitChat(message: Record<string, unknown>, proposed?: unknown, offered?: string[]): ChatOutcome {
    const id = asString(message.id), ts = asString(message.ts) ?? this.store.now() ?? "1970-01-01T00:00:00.000Z";
    if (!id) throw new Error("invalid chat message");
    const segments = segmentChat(message.turns), result = readProposal(proposed);
    const decision = this.decide(segments, result, ts, offered);
    const kept = segments.map((segment, index) => {
      if (decision === "withhold") return undefined;
      if (decision === "deleted") {
        // Only clean direct-user clauses outside the request survive; no assistant turns.
        if (segment.origin !== "user_direct") return undefined;
        const rest = clauses(segment.text).filter(c => !classify(c)).join(" ");
        return rest.trim() ? this.screen([{ ...segment, text: rest }], { messageIds: [id] })[0] : undefined;
      }
      return this.screen([segments[index]], { messageIds: [id] })[0];
    });
    const clean = kept.filter((s): s is Segment => Boolean(s));
    if (clean.length) this.store.addRaw({ id, ts, kind: "chat", segments: clean, appIds: [], ingest: "indexed" }); else this.store.advanceTime(ts);
    this.previousChat = clean.length ? id : undefined;
    return { stored: clean.length > 0, forgot: decision === "deleted", segments: kept };
  }

  /** Ids a possible forget request may act on, including held ones. Only offered for the current request. */
  forgetCandidates(segments: Segment[]): string[] {
    const cues = cueClauses(segments);
    if (!cues.length) return [];
    const ids = cues.filter(c => c.target.length).flatMap(c => { const m = this.find([c.target]); return [...m.rawIds, ...m.recordIds]; });
    // The preceding chat names no target: if held, it leaves the store only for a real memory request.
    const previous = this.previousChat && (cues.some(memoryRequest) || this.store.visibleRaws().some(r => r.id === this.previousChat)) ? [this.previousChat] : [];
    return [...new Set([...ids, ...previous])];
  }

  ingestAppEvent(message: Record<string, unknown>): void {
    const id = asString(message.id), ts = asString(message.ts), op = asString(message.op), data = message.data, source = message.source;
    if (!id || !ts || !op || !data || typeof data !== "object" || Array.isArray(data) || !["inbound", "user", "assistant"].includes(source as string)) throw new Error("invalid event message");
    const clean = this.screenAppData(data as Record<string, unknown>);
    if (!clean) { this.store.advanceTime(ts); return; }
    this.store.ingestAppEvent(id, ts, op, clean, source as "inbound" | "user" | "assistant", raw => this.screenRaw(raw));
  }
  /** What extraction may see of a segment: clauses of a memory request verbatim, everything else screened. */
  forModel(segment: Segment, messageId: string): Segment | undefined {
    const cued = (text: string) => isForgetRequest([{ ...segment, text }]), ids = { messageIds: [messageId] };
    if (!cued(segment.text)) return this.screen([segment], ids)[0];
    if (!this.matches(segment.text, {})) return segment;
    const parts = clauses(segment.text), rest = parts.filter(part => !cued(part)).join("\n");
    const safe = new Set(this.screen([{ ...segment, text: rest }], ids).flatMap(s => clauses(s.text)));
    return { ...segment, text: parts.filter(part => cued(part) || safe.has(part)).join("\n") };
  }
  screenRaw(raw: RawMessage): RawMessage | undefined { const segments = this.screen(raw.segments, { messageIds: [raw.id], threadIds: raw.threadId ? [raw.threadId] : [], appIds: raw.appIds }); return segments.length ? { ...raw, segments } : undefined; }
  screen(segments: Segment[], ids: Partial<Pick<Tombstone, "messageIds" | "threadIds" | "appIds">> = {}): Segment[] {
    const idBlocked = this.store.tombstoneEntries().some(t => ids.messageIds?.some(id => t.messageIds.includes(id)) || ids.appIds?.some(id => t.appIds.includes(id)));
    return idBlocked ? [] : segments.flatMap(s => {
      if (!this.matches(s.text, {})) return [s];
      let parts = clauses(s.text).filter(clause => !this.matches(clause, {}));
      // A match spread over several clauses: drop every clause carrying part of it.
      if (this.matches(parts.join("\n"), {})) { const hit = this.matchedPrints(parts.join("\n")); parts = parts.filter(clause => !anchors(clause).some(word => hit.has(this.fp(word)))); }
      return parts.length ? [{ ...s, text: parts.join("\n") }] : [];
    });
  }
  scanOutput(text: string, ids: Partial<Pick<Tombstone, "messageIds" | "threadIds" | "appIds">> = {}): boolean { return this.matches(text, ids); }
  allowChange(origin: Origin, change: Pick<ResolvedChange, "type">): boolean { return change.type === "rule" || change.type === "preference" ? authorize(origin, change.type) : true; }

  applyForgetProposal(segments: Segment[], proposal: ForgetIntentProposal | undefined, at: string): boolean { return this.decide(segments, readProposal(proposal), at) === "deleted"; }

  // ---------- the outcomes table: the model proposes, code authorizes ----------
  private decide(segments: Segment[], result: PrivacyResult, at: string, offered?: string[]): "persist" | "deleted" | "withhold" {
    const cues = cueClauses(segments), strict = cues.some(c => c.cue === "strict");
    if (result) {
      const segment = segments[result.segmentIndex];
      if (!cues.length) {
        // A flag on pasted or third-party text changes nothing; a flag on the user's own words only hides.
        if (segment && segment.origin !== "user_direct") return "persist";
        return this.unresolved([content(result.targetPhrase)], result.candidateIds, offered, at);
      }
      if (this.authorized(segments, result, at, offered)) return "deleted";
      return this.unresolved([...cues.map(c => c.target), content(result.targetPhrase)], result.candidateIds, offered, at);
    }
    if (!cues.length) return "persist";
    const targets = cues.map(c => c.target).filter(t => t.length);
    if (result === null) return strict ? this.unresolved(targets, [], offered, at) : "persist"; // disagreement
    // No usable model result from here on.
    const distinct = [...new Map(targets.map(t => [[...t].sort().join(" "), t])).values()];
    const strictCue = cues.find(c => c.cue === "strict" && c.target.length);
    if (strictCue && distinct.length === 1) {
      const match = this.find(distinct);
      if (this.sourceIds(match, distinct).size === 1 && !this.needsEverything(strictCue.text, strictCue.target) && !mayBeQuoted(segments, strictCue.text)) {
        if (this.remove({ targets: distinct, rawIds: new Set(match.rawIds), recordIds: new Set(match.recordIds) }, at)) return "deleted";
      }
    }
    // "Forget that" with nothing else to go on: the preceding chat is the plausible match.
    const deictic = !targets.length && cues.some(c => !c.weak) && this.previousChat ? [this.previousChat] : [];
    return this.unresolved(targets, deictic, offered, at);
  }

  private authorized(segments: Segment[], p: ForgetIntentProposal, at: string, offered?: string[]): boolean {
    const segment = segments[p.segmentIndex];
    if (p.intent !== "forget" || !segment || segment.origin !== "user_direct" || !p.evidence.trim() || !p.candidateIds.length) return false;
    // Judge the whole clause around every occurrence of the quote, so it cannot hide a negation.
    const spans: { start: number; end: number; text: string }[] = []; let cursor = 0;
    for (const text of clauses(segment.text)) { const start = segment.text.indexOf(text, cursor); cursor = start + text.length; spans.push({ start, end: cursor, text }); }
    let occurrences = 0;
    for (let from = segment.text.indexOf(p.evidence); from >= 0; from = segment.text.indexOf(p.evidence, from + 1)) {
      occurrences += 1;
      if (!spans.some(s => s.start < from + p.evidence.length && s.end > from && classify(s.text))) return false;
    }
    if (!occurrences || !normal(p.evidence).includes(normal(p.targetPhrase).trim())) return false;
    const raws = new Set(this.store.rawMessages().map(r => r.id)), records = new Set(this.store.memoryRecords().map(r => r.id));
    if (!p.candidateIds.every(id => (raws.has(id) || records.has(id)) && (!offered || offered.includes(id)))) return false;
    const wanted = content(p.targetPhrase);
    if (!wanted.length) { // "forget that": only the immediately preceding chat, selected alone.
      if (p.candidateIds.length !== 1 || p.candidateIds[0] !== this.previousChat) return false;
      const said = this.store.getRawMessage(p.candidateIds[0])?.segments.map(s => s.text).join(" ") ?? "";
      const chat = new Set(p.candidateIds), named = this.verifyTerms(p.uniqueTerms, chat, chat);
      if (!this.remove({ targets: [], rawIds: chat, recordIds: new Set(), wholeIds: chat }, at, named.terms)) return false;
      this.holdOutside(named.shared, chat, content(said));
      return true;
    }
    if (this.needsEverything(p.evidence, wanted, p.targetPhrase)) return false;
    const found = this.find([wanted]), selected = new Set(p.candidateIds);
    const grounded = new Set([...found.rawIds, ...found.recordIds].filter(id => selected.has(id)));
    // Indirect mentions: a distinctive term seen in an accepted source and nowhere outside the selection.
    const named = this.verifyTerms(p.uniqueTerms, grounded, selected), terms = named.terms;
    const targets = [wanted, ...terms], accepted = new Set([...grounded, ...named.ids]);
    if (![...selected].every(id => accepted.has(id))) return false;
    const rawIds = new Set([...accepted].filter(id => raws.has(id))), recordIds = new Set([...accepted].filter(id => records.has(id)));
    // A selected record and the sources that state the same thing are one grounded target.
    for (const id of recordIds) for (const v of this.store.getRecord(id)!.versions) for (const s of v.sources) if (found.rawIds.includes(s.messageId)) rawIds.add(s.messageId);
    if (!this.remove({ targets, rawIds, recordIds }, at, terms)) return false;
    this.holdOutside(named.shared, selected, wanted);
    return true;
  }

  /** Indirect mentions. A term seen only inside the selection is deleted with it; one also seen outside is `shared`. */
  private verifyTerms(proposed: string[], grounded: Set<string>, selected: Set<string>): { terms: string[][]; ids: string[]; shared: string[][] } {
    const people = new Set(this.store.memoryRecords().filter(r => r.type === "person").flatMap(r => anchors([r.subject, ...r.aliases].join(" "))));
    const terms: string[][] = [], ids: string[] = [], shared: string[][] = [];
    const inside = (id: string) => selected.has(id) || (this.store.getRecord(id)?.versions.every(v => v.sources.every(s => selected.has(s.messageId))) ?? false);
    for (const term of proposed) {
      const words = content(term);
      if (!words.length || !/[\p{Lu}\p{N}]/u.test(term) || words.every(w => people.has(w)) || words.every(w => calendar.has(w))) continue;
      const holders = this.find([words]), all = [...holders.rawIds, ...holders.recordIds];
      if (!all.some(id => grounded.has(id))) continue;
      if (all.every(inside)) { terms.push(words); ids.push(...all); } else shared.push(words);
    }
    return { terms, ids, shared };
  }
  /** Plausible but unselected mentions are hidden, never deleted. A short number also needs a shared target word. */
  private holdOutside(shared: string[][], selected: Set<string>, related: string[]): void {
    for (const words of shared) {
      const short = words.every(w => /^\d{1,2}$/u.test(w)), match = this.find([words]);
      const outside = (id: string) => {
        if (selected.has(id)) return false;
        if (!short) return true;
        const record = this.store.getRecord(id), text = record ? [identity(record), ...record.versions.map(versionText)].join(" ") : this.store.getRawMessage(id)!.segments.map(s => s.text).join(" ");
        return anchors(text).some(w => w !== words[0] && related.includes(w));
      };
      this.hold({ rawIds: match.rawIds.filter(outside), recordIds: match.recordIds.filter(outside) }, [words]);
    }
  }

  private unresolved(targets: string[][], selected: string[], offered: string[] | undefined, at: string): "withhold" {
    const match = this.find(targets.filter(t => t.length));
    const known = new Set([...this.store.rawMessages().map(r => r.id), ...this.store.memoryRecords().map(r => r.id)]);
    this.hold(match, targets, selected.filter(id => known.has(id) && (!offered || offered.includes(id))));
    this.store.advanceTime(at); return "withhold";
  }
  private hold(match: Match, targets: string[][], extra: string[] = []): void {
    this.store.hold([...match.rawIds, ...match.recordIds, ...this.sourceIds({ rawIds: [], recordIds: match.recordIds }, targets), ...extra]);
  }
  /** Messages behind a match: the matched messages plus the sources of the matching record versions. */
  private sourceIds(match: Match, targets: string[][]): Set<string> {
    const ids = new Set(match.rawIds);
    for (const id of match.recordIds) {
      const versions = this.store.getRecord(id)!.versions, matching = versions.filter(v => hasAny(versionText(v), targets));
      for (const v of matching.length ? matching : versions) {
        const quoting = v.sources.filter(s => hasAny(s.excerpt, targets));
        for (const s of quoting.length ? quoting : v.sources) ids.add(s.messageId);
      }
    }
    return ids;
  }
  private needsEverything(request: string, wanted: string[], phrase?: string): boolean {
    if (/\b(?:everything|anything|all)\s+(?:about|on|related to)\b/u.test(normal(request))) return false;
    const types = new Set(["event", "task", "reminder", "preference", "rule", "person", "people", "fact", "meeting", "appointment", "email", "message", "note", "plan"]);
    if (wanted.every(w => types.has(w))) return true;
    const known = this.store.memoryRecords().filter(r => r.type === "person").some(r => { const names = new Set(anchors([r.subject, ...r.aliases, ...r.versions.map(v => decoded(v.fields))].join(" "))); return wanted.every(w => names.has(w)); });
    if (known) return true;
    // A bare capitalised phrase that memory uses as the subject of a verb reads as a person's name.
    const words = (phrase ?? request).match(/[\p{L}\p{N}_]+/gu)?.filter(w => wanted.includes(singular(normal(w)))) ?? [];
    if (!words.length || !words.every(w => /^\p{Lu}\p{Ll}+$/u.test(w))) return false;
    const name = words.join("\\s+"), subject = new RegExp(`(?<![\\p{L}])${name}\\s+(?:is|was|has|will|can|[\\p{Ll}]{2,}[^s\\P{L}]s)(?![\\p{L}])`, "u");
    const bare = !new RegExp(`\\b(?:my|the|our|that|this|his|her|their)\\s+${name}`, "iu").test(phrase ?? request);
    return bare && this.store.rawMessages().some(r => r.segments.some(s => subject.test(s.text)));
  }

  private find(targets: string[][]): Match {
    return {
      rawIds: this.store.rawMessages().filter(raw => raw.segments.some(s => hasAny(s.text, targets))).map(raw => raw.id),
      recordIds: this.store.memoryRecords().filter(r => hasAny([identity(r), ...r.aliases, ...r.versions.map(versionText)].join(" "), targets)).map(r => r.id),
    };
  }

  // ---------- deterministic cascade ----------
  private remove(plan: Deletion, at: string, terms: string[][] = []): boolean {
    const { targets } = plan, records = this.store.memoryRecords(), raws = this.store.rawMessages();
    const events = new Set(raws.filter(r => r.kind === "event").map(r => r.id)), gone = new Set<string>(), kept: RawMessage[] = [];
    let changed = false;
    for (const raw of raws) {
      if (!plan.rawIds.has(raw.id)) { kept.push(raw); continue; }
      const segments = plan.wholeIds?.has(raw.id) ? [] : raw.segments.flatMap(s => { const text = redact(s.text, targets); return text ? [{ ...s, text }] : []; });
      if (JSON.stringify(segments) !== JSON.stringify(raw.segments)) changed = true;
      if (segments.length) kept.push({ ...raw, segments }); else gone.add(raw.id);
    }
    const removed = new Set<string>(), affected = new Set<string>(), retained: MemoryRecord[] = [];
    for (const record of records) {
      const selected = plan.recordIds.has(record.id);
      const scoped = (v: Version) => selected || v.sources.some(s => plan.rawIds.has(s.messageId));
      if (record.versions.every(scoped) && hasAny(identity(record), targets)) { removed.add(record.id); changed = true; continue; }
      const versions: Version[] = [], dropped: { version: Version; fields: string[] }[] = [];
      for (const v of record.versions) {
        if (v.sources.some(s => gone.has(s.messageId))) { dropped.push({ version: v, fields: Object.keys(v.fields) }); continue; }
        if (!scoped(v) || !hasAny(versionText(v), targets)) { versions.push(v); continue; }
        if (!v.sources.every(s => events.has(s.messageId))) { dropped.push({ version: v, fields: Object.keys(v.fields) }); continue; }
        // App events are structured: only the matching fields go, so id, status and time changes survive.
        const entries = Object.entries(v.fields as Record<string, unknown>);
        let clean = entries.filter(([, value]) => !hasAny(decoded(value), targets));
        const words = new Set(targets.flat());
        if (hasAny(clean.map(([, value]) => decoded(value)).join(" "), targets)) clean = clean.filter(([, value]) => !anchors(decoded(value)).some(w => words.has(w)));
        const lost = entries.map(([key]) => key).filter(key => !clean.some(([k]) => k === key));
        if (lost.length) dropped.push({ version: v, fields: lost });
        if (clean.length || !entries.length || v.change === "cancel" || v.change === "complete") versions.push({ ...v, fields: Object.fromEntries(clean), sources: v.sources.map(s => ({ ...s, excerpt: redact(s.excerpt, targets) || "[redacted]" })) });
        else changed = true;
      }
      if (dropped.length) changed = true;
      if (selected || dropped.length) affected.add(record.id);
      if (!versions.length) { removed.add(record.id); continue; }
      const withheld = new Set(record.withheld ?? []);
      for (const { version, fields } of dropped) {
        for (const field of fields) if (!versions.some(keep => Object.prototype.hasOwnProperty.call(keep.fields, field) && Date.parse(keep.observedAt) > Date.parse(version.observedAt))) withheld.add(field);
        if ((version.change === "cancel" || version.change === "complete") && !versions.some(keep => keep.id === version.id)) withheld.add("__status");
      }
      retained.push({ ...record, aliases: record.aliases.filter(a => !hasAny(a, targets)), withheld: [...withheld], versions });
    }
    if (!changed) return false;
    let dirty = true; while (dirty) { dirty = false; for (const r of retained) if (!r.needsReview && r.dependsOn.some(id => removed.has(id) || retained.find(other => other.id === id)?.needsReview)) { r.needsReview = true; dirty = true; } }
    const renamed = scrubIdentities(retained, affected, removed, [...targets, ...terms]);
    this.store.replacePrivacyState(kept, retained, at, renamed);
    // Fingerprint the target, verified terms, and names that existed only in removed records.
    const surviving = new Set(anchors([...kept.flatMap(r => r.segments.map(s => s.text)), ...retained.map(r => [identity(r), ...r.aliases, ...r.versions.map(versionText)].join(" "))].join(" ")));
    const own = records.filter(r => removed.has(r.id) && r.type !== "person").flatMap(r => [r.subject, ...r.aliases].map(anchors).filter(g => g.length > 1 && g.every(w => !surviving.has(w))));
    const groups = [...targets.slice(0, 1), ...terms, ...own].filter(g => g.length).map(g => g.map(x => this.fp(x)));
    this.store.addTombstone({ id: `forgot:${at}:${randomBytes(6).toString("hex")}`, createdAt: at, fingerprints: groups.flat(), fingerprintGroups: groups, messageIds: [...gone], threadIds: [], appIds: [] });
    // Anything still grounded was not selected: hide it.
    const residual = this.find(targets);
    this.hold(residual, targets);
    return true;
  }

  private matchedPrints(text: string): Set<string> { const found = new Set(anchors(text).map(x => this.fp(x))); return new Set(this.store.tombstoneEntries().flatMap(t => t.fingerprintGroups.filter(g => g.length && g.every(x => found.has(x))).flat())); }
  private matches(text: string, ids: Partial<Pick<Tombstone, "messageIds" | "threadIds" | "appIds">>): boolean {
    if (this.matchedPrints(text).size) return true;
    return this.store.tombstoneEntries().some(t => ids.messageIds?.some(id => t.messageIds.includes(id)) || ids.appIds?.some(id => t.appIds.includes(id)));
  }
  private fp(value: string): string { return createHmac("sha256", this.key).update(normal(value)).digest("hex"); }
  private screenAppData(data: Record<string, unknown>): Record<string, unknown> | undefined {
    const clean = (value: unknown): unknown => {
      if (typeof value === "string") { const parts = this.screen([{ origin: "app", speaker: "app", text: value }]); return parts.length ? parts[0].text : undefined; }
      if (Array.isArray(value)) return value.map(clean).filter((item): item is NonNullable<typeof item> => item !== undefined);
      if (value && typeof value === "object") { const out: Record<string, unknown> = {}; for (const [key, item] of Object.entries(value as Record<string, unknown>)) { const screened = clean(item); if (screened !== undefined) out[key] = screened; } return out; }
      return value;
    };
    const result = clean(data); return result && typeof result === "object" && !Array.isArray(result) ? result as Record<string, unknown> : undefined;
  }
}
/** Text introduced by "...:" or by talk of pasting may be someone else's: without a model it only hides. */
function mayBeQuoted(segments: Segment[], request: string): boolean {
  return segments.some(s => { const at = s.origin === "user_direct" ? s.text.indexOf(request) : -1; return at > 0 && /:[ \t]*(?:\n|$)|\b(?:past(?:e|ed|ing)|forward(?:ed|ing)?)\b/iu.test(s.text.slice(0, at)); });
}
/** Removes the clauses that carry a target; if it is spread over clauses, every clause carrying part of it. */
function redact(text: string, targets: string[][]): string {
  let parts = clauses(text).filter(c => !hasAny(c, targets));
  for (const wanted of targets) if (hasAnchors(parts.join(" "), wanted)) parts = parts.filter(c => !anchors(c).some(w => wanted.includes(w)));
  return parts.length === clauses(text).length ? text : parts.join("\n");
}
/** Record names learned from a forgotten source: ids, keys, subjects, aliases, version ids and references. */
function scrubIdentities(retained: MemoryRecord[], affected: Set<string>, removed: Set<string>, targets: string[][]): Map<string, string> {
  const words = new Set(targets.flat()), spaced = (s: string) => s.replace(/_/gu, " ");
  const tainted = (s: string) => anchors(spaced(s)).some(w => words.has(w));
  const carries = (parts: string[]) => hasAny(spaced(parts.join(" ")), targets);
  const renamed = new Map<string, string>(), opaque = (type: string) => `${type}:redacted:${randomBytes(6).toString("hex")}`;
  for (const id of removed) if (carries([id])) renamed.set(id, opaque(id.split(":")[0]));
  for (const record of retained) {
    if (!affected.has(record.id) || !carries([record.id, record.key, record.subject, ...record.aliases])) continue;
    record.aliases = record.aliases.filter(a => !tainted(a));
    if (tainted(record.subject)) record.subject = "[redacted]";
    // An app id is the object's own handle: later updates need it.
    if (record.appIds.includes(record.id) || !(tainted(record.id) || tainted(record.key))) continue;
    const old = record.id, next = opaque(record.type), move = (s: string) => s.split(old).join(next);
    renamed.set(old, next); record.id = next; record.key = next;
    record.versions = record.versions.map(v => ({ ...v, id: move(v.id), ...(v.supersedes ? { supersedes: v.supersedes.map(move) } : {}) }));
  }
  for (const record of retained) record.dependsOn = record.dependsOn.map(id => renamed.get(id) ?? id);
  return renamed;
}
const identity = (r: MemoryRecord) => `${r.key} ${r.subject}`;
const versionText = (v: Version) => `${decoded(v.fields)} ${v.sources.map(s => s.excerpt).join(" ")}`;
function asString(value: unknown): string | undefined { return typeof value === "string" ? value : undefined; }
