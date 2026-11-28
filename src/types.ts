export type Origin = "user_direct" | "user_to_others" | "third_party" | "pasted" | "app" | "assistant";
export type Certainty = "stated" | "tentative" | "hypothetical";
export type Category = "travel" | "appointment" | "meal" | "other";
export type Change = "set" | "replace" | "correct" | "cancel" | "exception" | "progress" | "complete";

export interface Segment { origin: Origin; speaker: string; text: string; }
export interface RawMessage { id: string; ts: string; kind: "chat" | "event"; source?: "inbound" | "user" | "assistant"; op?: string; segments: Segment[]; appIds: string[]; threadId?: string; ingest: "indexed" | "extracted" | "partial" | "failed"; }
export interface Source { messageId: string; speaker: string; origin: Origin; excerpt: string; }
export interface Fields {
  event: { title?: string; start?: string; end?: string; location?: string; attendees?: string[]; category?: Category; response?: "accepted" | "tentative" | "declined"; description?: string; notes?: string; organizer?: string };
  task: { title?: string; owner?: string; requester?: string; due?: string; blocked?: boolean; description?: string; status?: string; project?: string; priority?: string };
  preference: { topic?: string; value?: string; recurrence?: string };
  rule: { text: string; checkable: boolean; effect?: "forbid" | "require"; action?: "message" | "schedule" | "any"; targets?: string[]; channels?: string[]; window?: { from: string; to: string } };
  person: { name?: string; handle?: string; email?: string; relation?: string; isUser?: boolean };
  fact: { attribute?: string; value?: string; progress?: string[] };
}
export type RecordType = keyof Fields;
export interface Version<T extends RecordType = RecordType> { id: string; change: Change; fields: Partial<Fields[T]>; observedAt: string; effectiveFrom?: string; effectiveTo?: string; certainty: Certainty; sources: Source[]; supersedes?: string[]; }
export interface MemoryRecord<T extends RecordType = RecordType> { id: string; type: T; key: string; subject: string; aliases: string[]; appIds: string[]; stub: boolean; importance: "high" | "normal" | "low"; confidential: boolean; dependsOn: string[]; needsReview?: boolean; withheld?: string[]; versions: Version<T>[]; }
export interface CurrentState { recordId: string; status: "active" | "cancelled" | "done" | "unknown"; fields: Record<string, unknown>; history: Version[]; pending: Version[]; sources: Source[]; }
export interface ResolvedChange<T extends RecordType = RecordType> { recordId: string; type: T; key: string; subject: string; subjectIsFallback?: boolean; aliases?: string[]; appIds?: string[]; stub?: boolean; importance?: "high" | "normal" | "low"; confidential?: boolean; dependsOn?: string[]; version: Version<T>; }
export interface SearchFilters { at?: string; types?: RecordType[]; includeStubs?: boolean; limit?: number; }
export interface SearchHit { type: "raw" | "record"; id: string; score: number; text: string; sources: Source[]; }
export interface Tombstone { id: string; createdAt: string; fingerprints: string[]; fingerprintGroups: string[][]; messageIds: string[]; threadIds: string[]; appIds: string[]; }
export interface LedgerEntry { fingerprint: string; tool: string; at: string; resultId?: string; state: "pending" | "completed" | "failed" | "uncertain"; }
// Produced by the existing extraction call in Step 4. It is deliberately
// transient: privacy validates it against the original direct-user span before
// it can affect storage.
export interface ForgetIntentProposal {
  intent: "forget" | "unclear";
  segmentIndex: number;
  evidence: string;
  targetPhrase: string;
  candidateIds: string[];
  uniqueTerms: string[];
}
export interface Evidence { message_id: string; text: string; }
