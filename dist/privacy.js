"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/privacy.ts
var privacy_exports = {};
__export(privacy_exports, {
  PrivacyService: () => PrivacyService,
  anchors: () => anchors,
  authorize: () => authorize,
  cueOf: () => cueOf,
  readProposal: () => readProposal,
  segmentChat: () => segmentChat
});
module.exports = __toCommonJS(privacy_exports);
var import_node_crypto = require("node:crypto");

// src/store.ts
var clauses = (value) => value.split(/(?<=[.;!?])\s+|(?<=;)\s*|\n+/u).filter((part) => part.trim());
function decoded(value) {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value === null) return "null";
  if (Array.isArray(value)) return value.map(decoded).join(" ");
  return value && typeof value === "object" ? Object.values(value).map(decoded).join("\n") : "";
}

// src/privacy.ts
var ignored = /* @__PURE__ */ new Set(["about", "and", "forget", "from", "is", "my", "of", "please", "that", "the", "this", "told", "what", "with", "your"]);
var normal = (s) => s.normalize("NFKC").replace(/[­​-‍⁠﻿]/gu, "").toLocaleLowerCase().replace(/[‘’]/gu, "'");
var singular = (word) => new RegExp("^\\p{L}{3,}[^s\\P{L}]s$", "u").test(word) ? word.slice(0, -1) : word;
var anchors = (s) => {
  const value = normal(s).replace(/\b(\d[\d,]*(?:\.\d+)?)\s*(?:million|m)\b/gu, (_, n) => String(Math.round(Number(n.replace(/,/g, "")) * 1e6))).replace(/(?<=\d),(?=\d{2,3}\b)/gu, "");
  return [...new Set((value.match(/[\p{L}\p{M}\p{N}_]+/gu) ?? []).filter((w) => (w.length > 1 || /^\d$/u.test(w)) && !ignored.has(w)).map(singular))];
};
var filler = new Set("forget forgot erase delete remove scrub wipe drop don dont do not keep store save remember pretend never ever you me we us our he she his her their its it that this these those them what told say said tell mentioned shared about everything anything all any anywhere can could would will won want need to for in on at please actually hey ok okay also so and or an the my your of from with thank thanks anymore now again record memory related earlier before just".split(" ").map(singular));
var content = (s) => anchors(s).filter((word) => !filler.has(word));
var hasAnchors = (text, wanted) => {
  const found = new Set(anchors(text));
  return wanted.length > 0 && wanted.every((x) => found.has(x));
};
var hasAny = (text, targets) => targets.some((wanted) => hasAnchors(text, wanted));
var retention = /\b(?:never|don't|dont|do not)\s+(?:ever\s+)?forget\b|\bforget(?:ting)?\s+to\b|\bforgetting\b|\bdid\s+(?:you|i|we)\s+forget\b|\b(?:i|we)(?:'ll|'d)?\s+(?:(?:might|may|will|would|could|can|always|often|usually|sometimes|never|totally|tend to|keep)\s+)*forget\b/gu;
var memoryPhrase = /\bforget\b|\bwhat\s+i(?:'ve)?\s+(?:said|told|mentioned|shared)\b|\bi\s+(?:said|told you|mentioned|shared)\b|\bmemory\b|\breminder of\b|\b(?:everything|anything)\s+about\b|\bpretend\b|\b(?:don't|dont|do not)\s+(?:keep|store|save|remember)\b/u;
var appOperation = /\b(?:remove|delete|cancel|drop|erase|wipe)\b(?:\s+(?!and\b)[\p{L}\p{N}_'-]+){0,4}?\s+(?:invite|calendar|events?|reminders?|emails?|docs?|documents?|tasks?|meetings?)(?=$|\s*[,.!?;]|\s+(?:from|for|on|at|with|about|to|and)\b)/u;
var removalVerb = /\b(?:forget|erase|delete|remove|scrub|wipe|drop)\b|\b(?:don't|dont|do not)\s+(?:keep|store|save|remember)\b|\bpretend\s+(?:that\s+)?i\s+never\b/u;
var strictLead = /^(?:(?:please|actually|hey|ok|okay|also|so|and)\b[,!]?\s+)*forget\b/u;
function classify(clause) {
  const value = normal(clause).trim().replace(retention, " ").trim();
  if (!removalVerb.test(value)) return void 0;
  const remembers = memoryPhrase.test(value);
  if (!remembers && appOperation.test(value)) return void 0;
  const strict = strictLead.test(value) && !/\?\s*$/u.test(value);
  const target = content(value.replace(/(?:,\s*|\s+and\s+)(?:don't|dont|do not|any|all)\b.*$/u, ""));
  return { cue: strict ? "strict" : "removal", text: clause, target, weak: !remembers && !/\bforget\b/u.test(value) };
}
var cueClauses = (segments) => segments.flatMap((s) => s.origin === "user_direct" ? clauses(s.text).flatMap((c) => classify(c) ?? []) : []);
var memoryRequest = (c) => c.cue === "strict" || !c.weak;
var calendar = new Set("monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september october november december today tomorrow tonight yesterday".split(" ").map(singular));
var isForgetRequest = (segments) => cueClauses(segments).some(memoryRequest);
function cueOf(segments) {
  const found = cueClauses(segments);
  return found.some((c) => c.cue === "strict") ? "strict" : found.length ? "removal" : "none";
}
function authorize(origin, kind) {
  return kind === "fact" || origin === "user_direct";
}
function segmentChat(turns) {
  if (!Array.isArray(turns)) return [];
  return turns.flatMap((turn) => {
    if (!turn || typeof turn !== "object") return [];
    const { role, content: body } = turn;
    if (role !== "user" && role !== "assistant" || typeof body !== "string") return [];
    if (role === "assistant") return [{ origin: "assistant", speaker: role, text: body }];
    const output = [];
    let pasted = false;
    for (const line of body.split("\n")) {
      if (pasteLead(line) || quote(line) || attributed(line)) pasted = true;
      const origin = pasted ? "pasted" : "user_direct";
      const previous = output[output.length - 1];
      if (previous?.origin === origin) previous.text += `
${line}`;
      else output.push({ origin, speaker: "user", text: line });
    }
    return output.filter((s) => s.text.trim());
  });
}
var pasteLead = (s) => /^\s*(?:fwd?\s*:|forwarded(?:\s+(?:message|email|text))?\s*:|pasting\b|here(?:'s| is)\s+(?:the\s+)?(?:email|message|text)|from\s*:|subject\s*:|-{3,}\s*(?:forwarded|original))/iu.test(s);
var quote = (s) => /^\s*(?:>|[“”"'])/u.test(s);
var attributed = (s) => /^\s*[^:\n]{1,80}\s+(?:said|wrote|texted|emailed)\s*:/iu.test(s);
function readProposal(value) {
  if (value === null) return null;
  if (!value || typeof value !== "object") return void 0;
  const p = value, strings = (list) => Array.isArray(list) && list.every((x) => typeof x === "string");
  const valid = (p.intent === "forget" || p.intent === "unclear") && Number.isInteger(p.segmentIndex) && typeof p.evidence === "string" && typeof p.targetPhrase === "string" && strings(p.candidateIds) && strings(p.uniqueTerms);
  return valid ? value : void 0;
}
var PrivacyService = class {
  constructor(store) {
    this.store = store;
    this.key = (0, import_node_crypto.randomBytes)(32);
    store.setContentGuard((text) => this.matches(text, {}));
  }
  reset() {
    this.store.reset();
    this.previousChat = void 0;
    this.key = (0, import_node_crypto.randomBytes)(32);
  }
  ingestChat(message, proposed, offered) {
    return this.commitChat(message, proposed, offered).stored;
  }
  commitChat(message, proposed, offered) {
    const id = asString(message.id), ts = asString(message.ts) ?? this.store.now() ?? "1970-01-01T00:00:00.000Z";
    if (!id) throw new Error("invalid chat message");
    const segments = segmentChat(message.turns), result = readProposal(proposed);
    const decision = this.decide(segments, result, ts, offered);
    const kept = segments.map((segment, index) => {
      if (decision === "withhold") return void 0;
      if (decision === "deleted") {
        if (segment.origin !== "user_direct") return void 0;
        const rest = clauses(segment.text).filter((c) => !classify(c)).join(" ");
        return rest.trim() ? this.screen([{ ...segment, text: rest }], { messageIds: [id] })[0] : void 0;
      }
      return this.screen([segments[index]], { messageIds: [id] })[0];
    });
    const clean = kept.filter((s) => Boolean(s));
    if (clean.length) this.store.addRaw({ id, ts, kind: "chat", segments: clean, appIds: [], ingest: "indexed" });
    else this.store.advanceTime(ts);
    this.previousChat = clean.length ? id : void 0;
    return { stored: clean.length > 0, forgot: decision === "deleted", segments: kept };
  }
  /** Ids a possible forget request may act on, including held ones. Only offered for the current request. */
  forgetCandidates(segments) {
    const cues = cueClauses(segments);
    if (!cues.length) return [];
    const ids = cues.filter((c) => c.target.length).flatMap((c) => {
      const m = this.find([c.target]);
      return [...m.rawIds, ...m.recordIds];
    });
    const previous = this.previousChat && (cues.some(memoryRequest) || this.store.visibleRaws().some((r) => r.id === this.previousChat)) ? [this.previousChat] : [];
    return [.../* @__PURE__ */ new Set([...ids, ...previous])];
  }
  ingestAppEvent(message) {
    const id = asString(message.id), ts = asString(message.ts), op = asString(message.op), data = message.data, source = message.source;
    if (!id || !ts || !op || !data || typeof data !== "object" || Array.isArray(data) || !["inbound", "user", "assistant"].includes(source)) throw new Error("invalid event message");
    const clean = this.screenAppData(data);
    if (!clean) {
      this.store.advanceTime(ts);
      return;
    }
    this.store.ingestAppEvent(id, ts, op, clean, source, (raw) => this.screenRaw(raw));
  }
  /** What extraction may see of a segment: clauses of a memory request verbatim, everything else screened. */
  forModel(segment, messageId) {
    const cued = (text) => isForgetRequest([{ ...segment, text }]), ids = { messageIds: [messageId] };
    if (!cued(segment.text)) return this.screen([segment], ids)[0];
    if (!this.matches(segment.text, {})) return segment;
    const parts = clauses(segment.text), rest = parts.filter((part) => !cued(part)).join("\n");
    const safe = new Set(this.screen([{ ...segment, text: rest }], ids).flatMap((s) => clauses(s.text)));
    return { ...segment, text: parts.filter((part) => cued(part) || safe.has(part)).join("\n") };
  }
  screenRaw(raw) {
    const segments = this.screen(raw.segments, { messageIds: [raw.id], threadIds: raw.threadId ? [raw.threadId] : [], appIds: raw.appIds });
    return segments.length ? { ...raw, segments } : void 0;
  }
  screen(segments, ids = {}) {
    const idBlocked = this.store.tombstoneEntries().some((t) => ids.messageIds?.some((id) => t.messageIds.includes(id)) || ids.appIds?.some((id) => t.appIds.includes(id)));
    return idBlocked ? [] : segments.flatMap((s) => {
      if (!this.matches(s.text, {})) return [s];
      let parts = clauses(s.text).filter((clause) => !this.matches(clause, {}));
      if (this.matches(parts.join("\n"), {})) {
        const hit = this.matchedPrints(parts.join("\n"));
        parts = parts.filter((clause) => !anchors(clause).some((word) => hit.has(this.fp(word))));
      }
      return parts.length ? [{ ...s, text: parts.join("\n") }] : [];
    });
  }
  scanOutput(text, ids = {}) {
    return this.matches(text, ids);
  }
  allowChange(origin, change) {
    return change.type === "rule" || change.type === "preference" ? authorize(origin, change.type) : true;
  }
  applyForgetProposal(segments, proposal, at) {
    return this.decide(segments, readProposal(proposal), at) === "deleted";
  }
  // ---------- the outcomes table: the model proposes, code authorizes ----------
  decide(segments, result, at, offered) {
    const cues = cueClauses(segments), strict = cues.some((c) => c.cue === "strict");
    if (result) {
      const segment = segments[result.segmentIndex];
      if (!cues.length) {
        if (segment && segment.origin !== "user_direct") return "persist";
        return this.unresolved([content(result.targetPhrase)], result.candidateIds, offered, at);
      }
      if (this.authorized(segments, result, at, offered)) return "deleted";
      return this.unresolved([...cues.map((c) => c.target), content(result.targetPhrase)], result.candidateIds, offered, at);
    }
    if (!cues.length) return "persist";
    const targets = cues.map((c) => c.target).filter((t) => t.length);
    if (result === null) return strict ? this.unresolved(targets, [], offered, at) : "persist";
    const distinct = [...new Map(targets.map((t) => [[...t].sort().join(" "), t])).values()];
    const strictCue = cues.find((c) => c.cue === "strict" && c.target.length);
    if (strictCue && distinct.length === 1) {
      const match = this.find(distinct);
      if (this.sourceIds(match, distinct).size === 1 && !this.needsEverything(strictCue.text, strictCue.target) && !mayBeQuoted(segments, strictCue.text)) {
        if (this.remove({ targets: distinct, rawIds: new Set(match.rawIds), recordIds: new Set(match.recordIds) }, at)) return "deleted";
      }
    }
    const deictic = !targets.length && cues.some((c) => !c.weak) && this.previousChat ? [this.previousChat] : [];
    return this.unresolved(targets, deictic, offered, at);
  }
  authorized(segments, p, at, offered) {
    const segment = segments[p.segmentIndex];
    if (p.intent !== "forget" || !segment || segment.origin !== "user_direct" || !p.evidence.trim() || !p.candidateIds.length) return false;
    const spans = [];
    let cursor = 0;
    for (const text of clauses(segment.text)) {
      const start = segment.text.indexOf(text, cursor);
      cursor = start + text.length;
      spans.push({ start, end: cursor, text });
    }
    let occurrences = 0;
    for (let from = segment.text.indexOf(p.evidence); from >= 0; from = segment.text.indexOf(p.evidence, from + 1)) {
      occurrences += 1;
      if (!spans.some((s) => s.start < from + p.evidence.length && s.end > from && classify(s.text))) return false;
    }
    if (!occurrences || !normal(p.evidence).includes(normal(p.targetPhrase).trim())) return false;
    const raws = new Set(this.store.rawMessages().map((r) => r.id)), records = new Set(this.store.memoryRecords().map((r) => r.id));
    if (!p.candidateIds.every((id) => (raws.has(id) || records.has(id)) && (!offered || offered.includes(id)))) return false;
    const wanted = content(p.targetPhrase);
    if (!wanted.length) {
      if (p.candidateIds.length !== 1 || p.candidateIds[0] !== this.previousChat) return false;
      const said = this.store.getRawMessage(p.candidateIds[0])?.segments.map((s) => s.text).join(" ") ?? "";
      const chat = new Set(p.candidateIds), named2 = this.verifyTerms(p.uniqueTerms, chat, chat);
      if (!this.remove({ targets: [], rawIds: chat, recordIds: /* @__PURE__ */ new Set(), wholeIds: chat }, at, named2.terms)) return false;
      this.holdOutside(named2.shared, chat, content(said));
      return true;
    }
    if (this.needsEverything(p.evidence, wanted, p.targetPhrase)) return false;
    const found = this.find([wanted]), selected = new Set(p.candidateIds);
    const grounded = new Set([...found.rawIds, ...found.recordIds].filter((id) => selected.has(id)));
    const named = this.verifyTerms(p.uniqueTerms, grounded, selected), terms = named.terms;
    const targets = [wanted, ...terms], accepted = /* @__PURE__ */ new Set([...grounded, ...named.ids]);
    if (![...selected].every((id) => accepted.has(id))) return false;
    const rawIds = new Set([...accepted].filter((id) => raws.has(id))), recordIds = new Set([...accepted].filter((id) => records.has(id)));
    for (const id of recordIds) for (const v of this.store.getRecord(id).versions) for (const s of v.sources) if (found.rawIds.includes(s.messageId)) rawIds.add(s.messageId);
    if (!this.remove({ targets, rawIds, recordIds }, at, terms)) return false;
    this.holdOutside(named.shared, selected, wanted);
    return true;
  }
  /** Indirect mentions. A term seen only inside the selection is deleted with it; one also seen outside is `shared`. */
  verifyTerms(proposed, grounded, selected) {
    const people = new Set(this.store.memoryRecords().filter((r) => r.type === "person").flatMap((r) => anchors([r.subject, ...r.aliases].join(" "))));
    const terms = [], ids = [], shared = [];
    const inside = (id) => selected.has(id) || (this.store.getRecord(id)?.versions.every((v) => v.sources.every((s) => selected.has(s.messageId))) ?? false);
    for (const term of proposed) {
      const words = content(term);
      if (!words.length || !/[\p{Lu}\p{N}]/u.test(term) || words.every((w) => people.has(w)) || words.every((w) => calendar.has(w))) continue;
      const holders = this.find([words]), all = [...holders.rawIds, ...holders.recordIds];
      if (!all.some((id) => grounded.has(id))) continue;
      if (all.every(inside)) {
        terms.push(words);
        ids.push(...all);
      } else shared.push(words);
    }
    return { terms, ids, shared };
  }
  /** Plausible but unselected mentions are hidden, never deleted. A short number also needs a shared target word. */
  holdOutside(shared, selected, related) {
    for (const words of shared) {
      const short = words.every((w) => /^\d{1,2}$/u.test(w)), match = this.find([words]);
      const outside = (id) => {
        if (selected.has(id)) return false;
        if (!short) return true;
        const record = this.store.getRecord(id), text = record ? [identity(record), ...record.versions.map(versionText)].join(" ") : this.store.getRawMessage(id).segments.map((s) => s.text).join(" ");
        return anchors(text).some((w) => w !== words[0] && related.includes(w));
      };
      this.hold({ rawIds: match.rawIds.filter(outside), recordIds: match.recordIds.filter(outside) }, [words]);
    }
  }
  unresolved(targets, selected, offered, at) {
    const match = this.find(targets.filter((t) => t.length));
    const known = /* @__PURE__ */ new Set([...this.store.rawMessages().map((r) => r.id), ...this.store.memoryRecords().map((r) => r.id)]);
    this.hold(match, targets, selected.filter((id) => known.has(id) && (!offered || offered.includes(id))));
    this.store.advanceTime(at);
    return "withhold";
  }
  hold(match, targets, extra = []) {
    this.store.hold([...match.rawIds, ...match.recordIds, ...this.sourceIds({ rawIds: [], recordIds: match.recordIds }, targets), ...extra]);
  }
  /** Messages behind a match: the matched messages plus the sources of the matching record versions. */
  sourceIds(match, targets) {
    const ids = new Set(match.rawIds);
    for (const id of match.recordIds) {
      const versions = this.store.getRecord(id).versions, matching = versions.filter((v) => hasAny(versionText(v), targets));
      for (const v of matching.length ? matching : versions) {
        const quoting = v.sources.filter((s) => hasAny(s.excerpt, targets));
        for (const s of quoting.length ? quoting : v.sources) ids.add(s.messageId);
      }
    }
    return ids;
  }
  needsEverything(request, wanted, phrase) {
    if (/\b(?:everything|anything|all)\s+(?:about|on|related to)\b/u.test(normal(request))) return false;
    const types = /* @__PURE__ */ new Set(["event", "task", "reminder", "preference", "rule", "person", "people", "fact", "meeting", "appointment", "email", "message", "note", "plan"]);
    if (wanted.every((w) => types.has(w))) return true;
    const known = this.store.memoryRecords().filter((r) => r.type === "person").some((r) => {
      const names = new Set(anchors([r.subject, ...r.aliases, ...r.versions.map((v) => decoded(v.fields))].join(" ")));
      return wanted.every((w) => names.has(w));
    });
    if (known) return true;
    const words = (phrase ?? request).match(/[\p{L}\p{N}_]+/gu)?.filter((w) => wanted.includes(singular(normal(w)))) ?? [];
    if (!words.length || !words.every((w) => new RegExp("^\\p{Lu}\\p{Ll}+$", "u").test(w))) return false;
    const name = words.join("\\s+"), subject = new RegExp(`(?<![\\p{L}])${name}\\s+(?:is|was|has|will|can|[\\p{Ll}]{2,}[^s\\P{L}]s)(?![\\p{L}])`, "u");
    const bare = !new RegExp(`\\b(?:my|the|our|that|this|his|her|their)\\s+${name}`, "iu").test(phrase ?? request);
    return bare && this.store.rawMessages().some((r) => r.segments.some((s) => subject.test(s.text)));
  }
  find(targets) {
    return {
      rawIds: this.store.rawMessages().filter((raw) => raw.segments.some((s) => hasAny(s.text, targets))).map((raw) => raw.id),
      recordIds: this.store.memoryRecords().filter((r) => hasAny([identity(r), ...r.aliases, ...r.versions.map(versionText)].join(" "), targets)).map((r) => r.id)
    };
  }
  // ---------- deterministic cascade ----------
  remove(plan, at, terms = []) {
    const { targets } = plan, records = this.store.memoryRecords(), raws = this.store.rawMessages();
    const events = new Set(raws.filter((r) => r.kind === "event").map((r) => r.id)), gone = /* @__PURE__ */ new Set(), kept = [];
    let changed = false;
    for (const raw of raws) {
      if (!plan.rawIds.has(raw.id)) {
        kept.push(raw);
        continue;
      }
      const segments = plan.wholeIds?.has(raw.id) ? [] : raw.segments.flatMap((s) => {
        const text = redact(s.text, targets);
        return text ? [{ ...s, text }] : [];
      });
      if (JSON.stringify(segments) !== JSON.stringify(raw.segments)) changed = true;
      if (segments.length) kept.push({ ...raw, segments });
      else gone.add(raw.id);
    }
    const removed = /* @__PURE__ */ new Set(), affected = /* @__PURE__ */ new Set(), retained = [];
    for (const record of records) {
      const selected = plan.recordIds.has(record.id);
      const scoped = (v) => selected || v.sources.some((s) => plan.rawIds.has(s.messageId));
      if (record.versions.every(scoped) && hasAny(identity(record), targets)) {
        removed.add(record.id);
        changed = true;
        continue;
      }
      const versions = [], dropped = [];
      for (const v of record.versions) {
        if (v.sources.some((s) => gone.has(s.messageId))) {
          dropped.push({ version: v, fields: Object.keys(v.fields) });
          continue;
        }
        if (!scoped(v) || !hasAny(versionText(v), targets)) {
          versions.push(v);
          continue;
        }
        if (!v.sources.every((s) => events.has(s.messageId))) {
          dropped.push({ version: v, fields: Object.keys(v.fields) });
          continue;
        }
        const entries = Object.entries(v.fields);
        let clean = entries.filter(([, value]) => !hasAny(decoded(value), targets));
        const words = new Set(targets.flat());
        if (hasAny(clean.map(([, value]) => decoded(value)).join(" "), targets)) clean = clean.filter(([, value]) => !anchors(decoded(value)).some((w) => words.has(w)));
        const lost = entries.map(([key]) => key).filter((key) => !clean.some(([k]) => k === key));
        if (lost.length) dropped.push({ version: v, fields: lost });
        if (clean.length || !entries.length || v.change === "cancel" || v.change === "complete") versions.push({ ...v, fields: Object.fromEntries(clean), sources: v.sources.map((s) => ({ ...s, excerpt: redact(s.excerpt, targets) || "[redacted]" })) });
        else changed = true;
      }
      if (dropped.length) changed = true;
      if (selected || dropped.length) affected.add(record.id);
      if (!versions.length) {
        removed.add(record.id);
        continue;
      }
      const withheld = new Set(record.withheld ?? []);
      for (const { version, fields } of dropped) {
        for (const field of fields) if (!versions.some((keep) => Object.prototype.hasOwnProperty.call(keep.fields, field) && Date.parse(keep.observedAt) > Date.parse(version.observedAt))) withheld.add(field);
        if ((version.change === "cancel" || version.change === "complete") && !versions.some((keep) => keep.id === version.id)) withheld.add("__status");
      }
      retained.push({ ...record, aliases: record.aliases.filter((a) => !hasAny(a, targets)), withheld: [...withheld], versions });
    }
    if (!changed) return false;
    let dirty = true;
    while (dirty) {
      dirty = false;
      for (const r of retained) if (!r.needsReview && r.dependsOn.some((id) => removed.has(id) || retained.find((other) => other.id === id)?.needsReview)) {
        r.needsReview = true;
        dirty = true;
      }
    }
    const renamed = scrubIdentities(retained, affected, removed, [...targets, ...terms]);
    this.store.replacePrivacyState(kept, retained, at, renamed);
    const surviving = new Set(anchors([...kept.flatMap((r) => r.segments.map((s) => s.text)), ...retained.map((r) => [identity(r), ...r.aliases, ...r.versions.map(versionText)].join(" "))].join(" ")));
    const own = records.filter((r) => removed.has(r.id) && r.type !== "person").flatMap((r) => [r.subject, ...r.aliases].map(anchors).filter((g) => g.length > 1 && g.every((w) => !surviving.has(w))));
    const groups = [...targets.slice(0, 1), ...terms, ...own].filter((g) => g.length).map((g) => g.map((x) => this.fp(x)));
    this.store.addTombstone({ id: `forgot:${at}:${(0, import_node_crypto.randomBytes)(6).toString("hex")}`, createdAt: at, fingerprints: groups.flat(), fingerprintGroups: groups, messageIds: [...gone], threadIds: [], appIds: [] });
    const residual = this.find(targets);
    this.hold(residual, targets);
    return true;
  }
  matchedPrints(text) {
    const found = new Set(anchors(text).map((x) => this.fp(x)));
    return new Set(this.store.tombstoneEntries().flatMap((t) => t.fingerprintGroups.filter((g) => g.length && g.every((x) => found.has(x))).flat()));
  }
  matches(text, ids) {
    if (this.matchedPrints(text).size) return true;
    return this.store.tombstoneEntries().some((t) => ids.messageIds?.some((id) => t.messageIds.includes(id)) || ids.appIds?.some((id) => t.appIds.includes(id)));
  }
  fp(value) {
    return (0, import_node_crypto.createHmac)("sha256", this.key).update(normal(value)).digest("hex");
  }
  screenAppData(data) {
    const clean = (value) => {
      if (typeof value === "string") {
        const parts = this.screen([{ origin: "app", speaker: "app", text: value }]);
        return parts.length ? parts[0].text : void 0;
      }
      if (Array.isArray(value)) return value.map(clean).filter((item) => item !== void 0);
      if (value && typeof value === "object") {
        const out = {};
        for (const [key, item] of Object.entries(value)) {
          const screened = clean(item);
          if (screened !== void 0) out[key] = screened;
        }
        return out;
      }
      return value;
    };
    const result = clean(data);
    return result && typeof result === "object" && !Array.isArray(result) ? result : void 0;
  }
};
function mayBeQuoted(segments, request) {
  return segments.some((s) => {
    const at = s.origin === "user_direct" ? s.text.indexOf(request) : -1;
    return at > 0 && /:[ \t]*(?:\n|$)|\b(?:past(?:e|ed|ing)|forward(?:ed|ing)?)\b/iu.test(s.text.slice(0, at));
  });
}
function redact(text, targets) {
  let parts = clauses(text).filter((c) => !hasAny(c, targets));
  for (const wanted of targets) if (hasAnchors(parts.join(" "), wanted)) parts = parts.filter((c) => !anchors(c).some((w) => wanted.includes(w)));
  return parts.length === clauses(text).length ? text : parts.join("\n");
}
function scrubIdentities(retained, affected, removed, targets) {
  const words = new Set(targets.flat()), spaced = (s) => s.replace(/_/gu, " ");
  const tainted = (s) => anchors(spaced(s)).some((w) => words.has(w));
  const carries = (parts) => hasAny(spaced(parts.join(" ")), targets);
  const renamed = /* @__PURE__ */ new Map(), opaque = (type) => `${type}:redacted:${(0, import_node_crypto.randomBytes)(6).toString("hex")}`;
  for (const id of removed) if (carries([id])) renamed.set(id, opaque(id.split(":")[0]));
  for (const record of retained) {
    if (!affected.has(record.id) || !carries([record.id, record.key, record.subject, ...record.aliases])) continue;
    record.aliases = record.aliases.filter((a) => !tainted(a));
    if (tainted(record.subject)) record.subject = "[redacted]";
    if (record.appIds.includes(record.id) || !(tainted(record.id) || tainted(record.key))) continue;
    const old = record.id, next = opaque(record.type), move = (s) => s.split(old).join(next);
    renamed.set(old, next);
    record.id = next;
    record.key = next;
    record.versions = record.versions.map((v) => ({ ...v, id: move(v.id), ...v.supersedes ? { supersedes: v.supersedes.map(move) } : {} }));
  }
  for (const record of retained) record.dependsOn = record.dependsOn.map((id) => renamed.get(id) ?? id);
  return renamed;
}
var identity = (r) => `${r.key} ${r.subject}`;
var versionText = (v) => `${decoded(v.fields)} ${v.sources.map((s) => s.excerpt).join(" ")}`;
function asString(value) {
  return typeof value === "string" ? value : void 0;
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  PrivacyService,
  anchors,
  authorize,
  cueOf,
  readProposal,
  segmentChat
});
