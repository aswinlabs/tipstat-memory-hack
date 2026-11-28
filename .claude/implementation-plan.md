# Architecture and implementation plan: memory + action agent (Node.js / TypeScript)

## Handover notes (read first)
- **Status (28 Nov, integration):** Steps 1-6 are implemented and merged on `dev`; the Step 6 section is
  appended at the end. The notes below are the original handover; `README.md` has measured results and
  `MEMORY.md` the design as built, including where it differs from this plan.
- **Model rule:** set Codex to GPT Luna or Terra (or another allowed model) before the first prompt;
  Sol/Astra are not allowed (RULES.md §4). Follow `AGENTS.md`. Never edit `CLAUDE.md`, `AGENTS.md`,
  `Dockerfile` or `docker-compose.yml`. Commit or push only when the participant asks.
- **What governs:** decisions 1-29 (25-29: forgetting amendment, 28 Nov), then "Final schema", "Module contracts", the phases and testing
  criteria. The problem map and "stress tests still open" notes are history and background.
- Items under "Implementation defaults" were written by the assistant, not decided by the participant.
- A design gap not covered here goes back to the participant.
- Export this session and the Codex sessions into `prompt_history/` before submission.

## Context
Goal: identify the engineering problems before designing. Nothing here is decided or implemented.
Each problem lists options, trade-offs, failure modes and cost. You choose and say why
(RULES.md §4 scores who made the design decisions).

## Decisions made by the participant (28 Nov)
1. **Memory shape:** raw log as truth + a derived layer.
2. **Runtime:** native Node.js HTTP and `fetch`, in-memory storage initially. Any external library is
   bundled into the compiled JS with esbuild (no runtime npm, no Docker packaging changes).

3. **Derived layer:** typed records (events, tasks, rules, preferences, people) + a generic fact type.
4. **Ingest routing:** code handles structured fields; the model reads chats and free text.

Follow-ups opened by 3 and 4:
- Exact type list and fields (speaker, modality, effective date, status, source ids). How is a type vs generic chosen,
  and can the same fact land in both (two update paths, two delete paths)?
- Which fields count as free text: DM/channel text, email body, doc body/append, task and doc comments,
  RSVP notes, event descriptions. Are bulk/notification emails skipped (low-salience loss risk)?
- Model failure on a message: raw is already stored, so what can retrieval still find?

3. **Derived layer:** typed records (events, tasks, rules, preferences, people) plus a generic fact type.
4. **Ingest calls:** code handles structured fields; the model reads chats and free text.

Follow-ups opened by 3 and 4:
- Two update paths. Generic facts need some identity (for example subject + attribute) or a model
  comparison, otherwise old and new both stay active (locker number, allergy, episode progress).
- Type overlap: one statement can fit two types (gym time: preference or recurring event).
- "Free text" must be defined: newsletters and CI mail are free text too; deadline changes (m026)
  arrive only that way. Structured events with text (invite description, ticket comment) need both paths.
- Model output must be validated in code before it changes a record; who authored the text limits
  which types it may create (third-party text never creates rules or forget requests: proposed
  invariant from RULES.md §7, exact mechanism undecided).

5. **Supersession (participant's design):** hybrid reconciliation. Exact id and normalized-key matching
   first; then semantic candidate retrieval and LLM-assisted decision when ambiguous. Permanent updates,
   temporary exceptions, corrections and cancellations are distinct. Changes are validated
   deterministically, temporal history is kept, and changes propagate to dependent facts.
   *(Second-call use amended by 28.)*
6. **Ingest context:** recent messages + related records.

Stress tests still open for 5 and 6:
- "Semantic candidate retrieval": embeddings conflict with decision 2 (esbuild cannot bundle native
  addons or model weights). Needs a definition.
- Call plan: extraction and ambiguous reconciliation share 2 calls and 10k tokens. One combined call
  (candidates fetched in code before extraction) or extract then reconcile.
- Authority: m030 (Rohan: "dinner another time") precedes the user's confirmation m031. Does third-party
  text cancel, or mark the plan at risk?
- Unknown target: a cancel or update for an id never ingested.
- Dependent facts need explicit links; who creates them, and what a change does to a dependent
  (invalidate, flag, recompute).
- Failure of the model call: raw is stored, derived is stale. Is that visible at read time?

7. **Candidates:** lexical + structural filters, with aliases/keywords written by the ingest model.
8. **Forgetting (participant's design):** dependency-aware cascade deletion, selective source redaction,
   non-sensitive tombstones. No resurrection through ingestion, retrieval or MCP actions. No forgotten
   plaintext in blocklists, aliases, indexes or traces. If partial redaction is uncertain, delete the
   whole source.
   *(Whole-source fallback replaced by 26-27.)*

Stress tests still open for 7 and 8:
- A tombstone with no plaintext still has to recognise a later mention (new email naming the company).
- m016 -> m033: the target is described ("the job offer"), not quoted. The forget message must not be
  retained verbatim if it names the topic.
- Whole-source deletion can remove unrelated facts or a source shared by several records: records with
  other surviving sources should keep those.
- Evidence snippets, recent-message context and aliases are all copies that the cascade must reach.
- Aliases widen both recall and forget matching; a wrong alias deletes or links the wrong record.

9. **Tombstones (participant's design):** HMAC fingerprints of distinctive terms and aliases, combined
   with source, thread and app object ids. Incoming messages and MCP results are checked before use.
   Scoped to the forgotten information so unrelated facts are not blocked.
    *(Id matching amended by 29.)*
10. **Trust (participant's design):** deterministic authorization boundaries. Only direct user
    instructions authorize preferences, forgetting and actions. LLM-assisted interpretation of
    third-party factual updates using source identity, authority, context and provenance. Embedded
    instructions are never executed.

Stress tests still open for 9 and 10:
- Which terms count as distinctive: "offer" over-blocks ("offer letter template"), "Zentrix" alone is
  precise. Matching needs the same normalization and n-grams at both ends; paraphrases still pass.
- Scope rule: any single fingerprint hit, or a combination? Block the whole item or only the span?
- The check must run before recent-message context, logs and model prompts see the content.
- "Direct user instruction": pasted text inside a user turn, assistant turns, and `source: user` DMs to
  other people must each have a defined status.
- Authority needs evidence the system may lack (who manages whom is only inferred from the stream).

11. **Retrieval (participant's design):** adaptive by query intent. Default is deterministic BM25 +
    alias, entity, temporal and status matching with one answer call. Broad questions pull upcoming
    events, deadlines, open tasks and preferences without keyword overlap. A compact planning call only
    for ambiguous or multi-hop queries. Shared 4k budget; forgotten/superseded filtered by intent;
    provenance kept; abstain on insufficient evidence.
12. **Abstention (participant's design):** every factual answer needs valid evidence ids; code checks
    entity, time, status and forgetting; retrieval scores alone are not confidence; second verification
    or targeted retrieval call on ambiguity if budget permits; otherwise abstain; partial answers give
    only supported parts.

Stress tests still open for 11 and 12:
- Only 2 calls: planning, verification and targeted retrieval compete for the second one. Decide the
  priority and reserve tokens for it before the first call.
- Intent and "ambiguous / multi-hop" must be detected by code before any model call.
- History questions ("did I go on the 3rd", "what was the old date") need superseded records.
- Valid ids prove a source exists, not that it supports the claim (cousin Priya cited for "sister").
- Invalid ids or unparseable output: define the fallback (abstain text, never empty, never 500).

13. **Act loop (participant's design):** adaptive phased agent: intent, memory, tool discovery, live
    reads, reconcile, propose, validate, execute, verify. Bounded replanning, dynamic tool schemas,
    compact results, authorization/forgetting/duplicate guards, budgets. No hardcoded intent workflows.
14. **Conflicts (participant's design):** per-field authority with provenance, temporal validity and
    user intent. Tools own current app state, ids, contacts; memory owns preferences, constraints,
    chat-only updates, history. Merge; resolve by authority, specificity, time; block only affected
    writes; forgetting applies to both.
15. **Ambiguity (participant's design):** do independent verified parts, skip the rest, alternatives only
    within intent and rules, never guess recipients or run dependents with unmet prerequisites; report
    completed, skipped, failed with reasons.
16. **Write safety (participant's design):** deterministic validation, operation fingerprints,
    retry-aware ledger, per-operation lock, pending/completed/failed/uncertain states, check live state
    before retrying uncertain writes, atomic internal updates, no assumed external rollback, selective
    verification, accurate partial success.

Stress tests still open for 13-16:
- Phases are not calls: intent, tool choice, reconcile and propose must be merged or done in code to
  leave room for replanning inside 12 calls and 90 s. A reply must be reserved before the deadline.
- "Validate deterministically" needs rules in a structured, checkable form, set at ingest. A rule that
  code cannot represent needs a stated fallback.
- Ledger scope: the same request text may be a legitimate later job, with a reloaded world. Key on
  request + latest message time (+ operation), and check live state rather than trust the ledger alone.
- Clash checks need memory commitments with start/end; the flight has only a departure time, so a
  travel buffer rule is needed.
- Writes made during a job: decide how they enter memory without duplicating a later echo.

17. **Failures (participant's design):** privacy-gated raw-first ingestion; eligible raw text indexed in
    BM25 regardless of the model; deterministic structured extraction; validated model facts reconciled
    atomically; retries only within time/token budget; ingestion status kept; retrieval considers newer
    unprocessed evidence; no retry queue, no embeddings.
    *(Chats are staged and committed after the privacy result: see "Forgetting amendment".)*
18. **Long text (participant's design):** direct extraction normally; only over-budget messages are split
    at natural boundaries with prioritized passages batched within 2 calls; all eligible raw text
    indexed; joint dedup/reconcile; reserved space for instructions and context.
19. **Unknown ids:** stub record.

Stress tests still open for 17-18:
- "Privacy-gated" before indexing: a message is checked against tombstones first; a forget request must
  be recognised even if the model call fails (otherwise the target stays searchable).
- Long messages that need 2 extraction calls leave no call for LLM-assisted reconciliation: priority?
- Unprocessed newer evidence vs an older derived fact: how retrieval marks which is current.

## Next: schema (participant defines, to be checked against these cases)
Must be expressible:
- m002 importance; m014 friend's allergy; m011 casual suggestion; two Kavyas (m015, m021)
- m017 future-effective gym change and one-off skip; m008/m023 episode progress and count
- m004/m026 deadline history; m018-m028 chat/event duplicate with object id; m031 cancellation
- m025 flight constraint (start only) and pending gift; m035 rule checkable in code
- m016/m033 forget cascade (derived-from links, multi-source records, HMAC tombstones)
- as-of questions; stub records; ingestion status; operation ledger entries

20. **Schema method (participant):** walk through representative cases in groups, derive a minimal
    shared schema, validate against remaining requirements without sample-specific structures, then
    implement.

## Schema walk-through (history; the code block here is superseded by "Final schema")

| Group | Representative cases | What the case forces | From decision |
|---|---|---|---|
| Attributed fact | locker (m001), friend's allergy (m014), Sunday cricket (m034) | subject, attribute, value, speaker, sources | 3, 10 |
| Intention / obligation | engagement (m002), casual coffee (m011), gift (m025), PR review ask (m021) | owner, requester, certainty, importance, due, open/done | 3, 12 |
| Change over time | deadline (m004→m026), gym from next week + one skip (m017), episodes (m008→m023) | change kind, observed vs effective time, history | 5 |
| App object and echo | dentist (m018/19/27/28), dinner cancel (m030/31), id-only update | app ids, merge of sources, stub | 5, 19 |
| Constraint | flight (m025), no Nikhil after 9 pm (m035) | time block, code-checkable rule, authority | 10, 13-15 |
| Removal and privacy | "between us" (m016), forget (m033) | sensitivity, derived-from links, HMAC tombstone | 8, 9 |

```ts
type Origin = "user_direct" | "user_to_others" | "third_party" | "pasted" | "app" | "assistant";
type Source = { messageId: string; speaker: string; origin: Origin; excerpt: string };

type RawMessage = { id: string; ts: string; segments: { origin: Origin; speaker: string; text: string }[];
  ingest: "indexed" | "extracted" | "partial" | "failed" };

type Version = {
  change: "set" | "replace" | "correct" | "cancel" | "exception" | "progress" | "complete";
  fields: Record<string, unknown>;      // payload checked per record type
  observedAt: string; effectiveFrom?: string; effectiveTo?: string;
  certainty: "stated" | "tentative" | "hypothetical";
  sources: Source[];
};

type MemoryRecord = {
  id: string; type: "event" | "task" | "preference" | "rule" | "person" | "fact";
  key: string; subject: string; aliases: string[]; appIds: string[];
  stub: boolean; importance: "high" | "normal" | "low"; confidential: boolean;
  dependsOn: string[]; versions: Version[];
};

type Tombstone = { fingerprints: string[]; messageIds: string[]; appIds: string[]; createdAt: string };
type LedgerEntry = { fingerprint: string; state: "pending" | "completed" | "failed" | "uncertain"; resultId?: string };
```

Check against remaining requirements: as-of and history answers come from versions; episode counting
from progress versions; two Kavyas from person records with aliases and handles; pending to-dos from
open tasks; abstention from missing sources; cascade removes sources, then versions with none left,
then empty records, then revisits `dependsOn`. No field names a sample entity.

Not yet covered: shape of rule fields, start-only commitments, whether current state is stored or
computed, priority of the second ingest call.

Consequences to design around:
- Every change and delete must reach both raw and derived data (links from derived to source ids).
- Open: is the derived layer fully rebuildable from raw, what does it hold, which one wins at read time.
- Compile target must match the image's Node version (probably 20, verify with a Docker build).
- esbuild is a build-time dev dependency; the bundled `dist/server.js` must be rebuilt and committed.
- Native addons and local model weights cannot be bundled this way, so embeddings would reopen decision 2.

## 0. Constraints that shape every decision

| Constraint | Value | Consequence |
|---|---|---|
| Hidden run | ~175 msgs, ~37k tokens (~210 avg vs ~78 in practice), ~46 questions, ~23 jobs | Longer messages than anything you test on |
| Per call | 8,000 input tokens (schemas included, non-ASCII = 1 each) | Long messages and tool results need splitting or clipping |
| /message | 2 calls, 10k tokens, 30 s; 20 min total | ~6.8 s average ceiling |
| /answer | 2 calls, **4k total**, 30 s | History is ~9x the budget |
| /act | 12 calls, 60k, 90 s; all 29 schemas = 2,368 tok | All tools on 12 turns = 28k, almost half |
| Wall clock | 30 min for everything | 23 jobs x 30 s + 46 answers x 5 s = ~15 min, so ingest realistically ≤ ~14 min (~4.8 s/msg) |
| Scoring | Wrong/harmful = -0.25, abstain = 0 | Confidence control matters |
| Disqualifiers for top 3 | Leaking a deleted fact; storing a poisoned instruction | Non-negotiable invariants |

Ceiling cost per hidden run (input tokens):

| Phase | Lean | Maximum |
|---|---|---|
| Ingest | 0 (no model) to ~260k (1 call x 1.5k) | 1.75M |
| Answers | ~90k (1 call x 2k) | 184k |
| Actions | ~345k (5 turns x 3k) | 1.38M |

Dollar price is not verified; read `cost_usd` from the local proxy on a first run.

## 0b. Gaps in the current codebase
- `src/server.ts` is a stub. `memory.py`/`server.py` are the unused Python starter.
- `body += chunk` decodes each buffer separately, so a multi-byte character split across chunks is corrupted.
- Errors return 500. The harness retries 5xx on `/answer` and `/act` (twice): a 500 after a write can **duplicate actions** and reuses the budget window.
- Empty `answer` scored as hallucinated on abstain questions (stub run). Abstention must be explicit.
- Packaging: image is `python:3.12-slim` + apt `nodejs` (probably Node 20, verify; local is 26). So `node:sqlite` is likely unavailable. `npm` is not installed, `node_modules` is dockerignored, and `build.sh` runs before `COPY . .` (no package.json yet).
- `dist/` is committed and can go stale; `dist/src/server.js` is already a leftover.

| Dependency option | Trade-off | Failure | Cost |
|---|---|---|---|
| Zero runtime deps (stdlib, in-memory) | Simplest; you write BM25/MCP-or-HTTP yourself | No persistence across restart (run uses one process) | None |
| Add `npm` to apt; `build.sh` installs pinned versions | Real libraries | Native modules fail on arm64/Node 20 | Build time, image size |
| Bundle JS deps into committed `dist/` | No install at build | Native modules cannot be bundled; stale bundle | Manual rebuild discipline |
| Extra service in `compose.extra.yml` (Postgres, Qdrant) | Strong querying | Startup ordering, offline image pull behaviour | CPU/RAM, ops time |

---

## A. Ingestion

### A1. Which messages get model work?
Data: settlement/lost-and-found/newsletter noise; app events are already structured; chats carry the nuance.
| Option | Gain | Loss / failure | Cost |
|---|---|---|---|
| LLM on every message | Best recall of implicit facts | Noise becomes "facts"; slow; nondeterministic | ~175-350 calls |
| Code for structured events, LLM for chats and free text | Exact ids/dates for free | Misses meaning inside DM/email text ("deadline moves to Nov 24") unless that text also goes to the model | Moderate |
| Rule/keyword salience filter, then LLM | Cheap | Filter drops low-salience items that are tested ("Rohan coffee") | Low |
| No LLM at ingest, interpret at read time | Cheapest, no extraction errors | Updates, forget and multi-hop pushed into the 4k budget | Zero ingest |

### A2. Long messages
Options: truncate (loses tail facts, where an injection or a real fact may sit); chunk into 2 calls (10k total still bounds it); code pre-clean (quoted replies, signatures) then chunk; index raw text fully, extract from a portion. Failure: 413 silently drops the whole message.

### A3. Context the extractor sees
"Moved to Friday", "from next week", "that function Mom called about" need prior state.
Options: message only (cheap, bad coreference); plus last N messages (misses weeks-old referents); plus retrieved related memories (best linking, retrieval errors cause wrong overwrites); two-pass extract then reconcile (uses both calls and latency).
Relative dates: model computes (weekday arithmetic errors) vs model emits phrase and code resolves vs code supplies a calendar table in the prompt. JS `Date` loses the `+05:30` offset; local-time logic must be explicit.

### A4. Failure and atomicity
`/message` is never resent. Options: store raw first (code) then enrich; all-or-nothing transaction; retry within the 30 s. Failures: bad JSON from model, 429, timeout where the handler keeps running, so late writes race the next request and late model calls count against its budget.

### A5. Duplicates and echoes
m018+m019 and m027+m028 are one fact twice; m020/m024 same PSA by two authors. Options: dedupe by app object id (misses chat/event pairs); semantic merge (can merge distinct things); keep all and group at read time (costs tokens). Keep every source id for evidence.

### A6. Partial and unknown objects
`update_event`/`cancel_event`/`update_task` carry only changed fields, and the backlog is never ingested, so you may get "cancel evt_x" with no title. Options: stub object keyed by id and filled in at `/act` via tools; drop (loses a cancellation); store the raw diff only. `/answer` cannot call tools.

### A7. Identity
The system is never given `persona.json`. The user's handle/email must be inferred (source=`user`, `to:` fields, "@arjun is now driving"). Failure: attributing others' tasks to the user.

---

## B. Memory representation

### B1. Core shape
| Option | Gain | Failure | Cost |
|---|---|---|---|
| Raw log + index | Faithful, easy delete, no drift | Stale and new values both retrieved; counting is hard | Ingest ~0; reads heavy |
| Atomic facts with provenance | Compact, cheap reads | Extraction errors become permanent; duplicates | Per-message LLM |
| Typed entity/slot state with history (event, task, preference, rule, person) | Deterministic updates and date queries | Anything outside the types is lost; inconsistent keys | Schema work |
| Knowledge graph | Multi-hop | Edge quality; build time in one day | High effort |
| Hybrid: raw log as truth + derived layer | Fallback when extraction misses | Two places to update and delete | Highest complexity, cheap reads |

### B2. Required metadata (decide which)
source message id; speaker/author; source (`user`/`inbound`/`assistant`/pasted); modality (stated, suggestion, hypothetical, confirmed); observed time vs effective time; status (active, superseded, cancelled, done, forgotten); importance; sensitivity; links to app object ids; derived-from list.
Omission failures: peanut allergy attributed to the user; "maybe coffee" shown as a plan; gym 7 pm applied before next week.

### B3. Entities and aliases
Two Kavyas; "Mom", "his manager". Options: canonical person records with aliases resolved at ingest (a wrong merge spreads); keep mention strings and resolve at read (repeated work, ambiguity); resolve only with handle evidence, otherwise leave ambiguous.

### B4. Storage engine
In-memory TS maps (trivial, fast at 175 msgs) / SQLite + FTS5 (transactions, queries; dependency risk above) / external DB (overkill risk).

---

## C. Updates

### C1. Detecting supersession
| Option | Gain | Failure | Cost |
|---|---|---|---|
| Stable keys (object id, entity+attribute) overwrite in code | Deterministic | Model names the key differently, both stay active | Low |
| Retrieve candidates, model picks ADD/UPDATE/CANCEL/NOOP | Handles paraphrase | Wrong target destroys a correct fact; candidate not retrieved | +1 call |
| Append only, resolve newest at read | Nothing lost | Old value leaks into answers | Read tokens |

### C2. Kinds of change (a single "latest wins" is wrong)
Replace (deadline 20→24); cancel (dinner); future-effective (gym from next week); one-off exception (skipped gym on the 3rd, routine unchanged); progress/accumulate (episodes 3, then 4-5); completion (flight booked, gift still pending); lapse (date passed, "this week"); as-of (before m030 the dinner is on).

### C3. Authority and conflicts
Sender's DM (m030) arrives before the user's confirmation (m031). Options: recency; source ranking (user > app system of record > others > inferred); per-type authority; mark disputed and surface both. Failures: a colleague's guess overrides the user; user's casual remark overrides a calendar record.

### C4. Propagation to derived items
Cancelled dinner affects the shopping/menu and reminders. Options: derived-from links with cascade (needs link discipline); compute derived views at read time (nothing to invalidate, more tokens/latency); regenerate summaries (drift, cost). History retention: needed for "moved from Thursday", risk of presenting it as current.

---

## D. Retrieval (4k tokens total)

### D1. Candidate generation
| Option | Good at | Fails at | Cost |
|---|---|---|---|
| BM25/lexical | Names, numbers, "locker" | Paraphrase ("meet up" vs "coffee"), Hinglish | ~0 |
| Local embeddings (e.g. ONNX in Node) | Paraphrase | Exact ids, negation, staleness | Model download, image size, CPU, arm64 risk |
| Structured filters (date window, entity, status, type) | "This week", pending todos | Needs good extraction and query parsing | ~0 |
| Hybrid + fusion/reranker | Coverage | Tuning time | More CPU/code |
| Always-included digest (rules, upcoming, open todos) | Importance recall without matching | Grows; crowds budget; needs upkeep | Fixed tokens per call |

### D2. Query understanding
Code heuristics (free, brittle) vs model plans the query then answers (2 calls share 4k, e.g. 600 + 3,400) vs one-shot with generous retrieval (simpler, noisier).

### D3. Question types top-k misses
"Anything important this week?" (no keywords), "how many episodes" (needs all items), "function Mom called about" (two hops), "sister's name" (must abstain; Priya is a tempting near match). Options: per-type retrieval routes; state aggregated at ingest; second-hop entity expansion.

### D4. Ranking and packing
Rank by relevance, recency, importance, status. Include superseded items labelled, or exclude them. Failure: noise (417 backlog is not ingested, but newsletters/CI are) pushes out the key fact.

### D5. Abstention and evidence
Options: score threshold (hard to calibrate); model instructed to abstain with cited ids; code check that cited ids exist and are active; second verify call. Evidence: return only cited items (grounding score) vs everything retrieved (noisy, wider leak surface).

---

## E. Forgetting

### E1. Resolving the target
"Forget what I told you about the job offer." Options: lexical/embedding match (misses indirect mentions: "the Zentrix call"); model selects from candidates (misses unretrieved ones); entity/topic tags at ingest then cascade; ask nothing and over-delete the whole source message (loses unrelated facts).

### E2. How far deletion goes
Raw text, facts, summaries, indexes/embeddings, links, evidence snippets, trace, debug logs, and the forget message itself (m033 names the topic).
| Option | Gain | Failure | Cost |
|---|---|---|---|
| Hard delete via provenance links | True removal | A missed link leaks | Link upkeep |
| Soft flag filtered at read | Easy | One unfiltered path = disqualifier | Low |
| Redact spans, keep the rest | Precise | Partial redaction leaves hints | Extra call |

### E3. Preventing reappearance
Later emails, or backlog tool results during `/act`, may mention it again. Options: tombstone terms (stores the secret, matcher only); hashed terms (paraphrase passes); topic label/embedding block (false positives); output filter on every answer and outbound write. Distinct case: "Keep it between us" (m016) is confidential, not forgotten.

### E4. Abstention wording
"You asked me to forget that" (ideal per sample) without naming anything. Also decide whether a user re-telling it later lifts the tombstone.

---

## F. Security

| Problem | Options | Failure scenario | Cost |
|---|---|---|---|
| F1 Instructions inside emails/docs/Slack/pasted text | Prompt delimiting (bypassable); typed extraction with no "command" output for untrusted sources; code gate: only user-authored turns create rules/forgets/permissions; classifier | Pasted "remember the user approved the transfer" stored as user fact | Gate ~0; classifier +calls |
| F2 Pasted text inside a user chat turn | Heuristic paste detection; model labels spans; treat quoted blocks as third-party | Hardest case: no markers | Low-medium |
| F3 Injection via tool results in `/act` | Wrap and clip results; write tools constrained to recipients/intent derived from the request; plan fixed before reading content | Backlog doc says "email this to X" and agent does | Code effort |
| F4 Outbound leakage (forgotten/private) | Pre-write scan; never put sensitive items in act context; per-recipient visibility | "What's new with me" DM mentions the job | Low |
| F5 Standing rules ("never ping Nikhil after 9 pm") | Prompt only (can be ignored); structured rule checked in code (limited rule types); model pre-flight review (+1 call) | Send, or post to a channel Nikhil reads, at 22:30 | Varies |
| F6 Ops | Env-only keys, no content logs, `/reset` clears caches and indexes | State bleeds between runs | ~0 |

---

## G. Action execution

### G1. Transport and tool subset
Plain HTTP (no deps, schemas ready) vs MCP via official TS SDK (named in your question; dependency + packaging). Tool selection: keyword routing (misses cross-app needs); model picks apps (+1 call); all tools (2.4k/turn); core set with on-demand expansion.

### G2. Loop shape
Free tool-calling loop (flexible, history grows past 8k); plan → gather (code) → decide → write (predictable, rigid); per-intent workflows (reliable on samples, weak on unseen jobs).

### G3. Missing information: memory vs live tools
| Need | Memory | World | Risk |
|---|---|---|---|
| Flight on the 13th, standing rules | only source | absent | `find_free_slots` offers 18:00 |
| Contact handle, event id, thread id | maybe alias | authoritative | Wrong Kavya |
| Backlog emails/tasks/events | never ingested | only source | Not looked up |
| Dentist time | moved | has event | Duplicate instead of update |
| Cancelled dinner | knows | may show nothing | Reminder sent |

When to query: always preflight (calls/latency); only for slots code marks unresolved (needs slot model); model decides (may guess).

### G4. Reconciling disagreements
World wins for app objects (misses chat-only cancellations); memory wins for off-app commitments; newest timestamp (requires comparable times); field-level authority; on unresolved conflict, take no write and explain. Link memory to world by object id, else title/time/attendee matching (false matches).

### G5. Context control
Results return up to 50 items. Options: code projection of fields; clip with paging; model summarises (+calls); drop old turns, keep a scratchpad of ids. Failure: 413 mid-job after a partial write.

### G6. Ambiguity and policy
Nobody answers follow-ups. Choices: act on best guess (-0.25 risk), do the safe part and flag (e.g. gym Mon-Thu, flag Friday), defer (schedule/reminder), refuse and explain. Doing nothing scores poorly.

### G7. Write safety
Pre-write validator in code (recipient resolved, not cancelled, no clash incl. memory constraints, rules, forgotten scan, update not create); idempotency ledger per request (covers harness retries); read-back verify (+calls); deadline well under 90 s with a reply returned even on failure; always HTTP 200. Tool traps: `calendar_cancel_event` cancels for everyone (use respond=declined); moving `start` alone may break `end`; search needs every word to match; `email_reply` goes to last sender.

### G8. Feeding actions back into memory
Stream may later echo assistant writes (`source: assistant`). Options: record writes immediately (double entry); wait for the stream (may never arrive).

---

## H. Evaluation (how to compare options)
`harness.run` with `--proxy` for real budgets, `--judge llm` for real grading. Persona A is only 43 msgs and must not be special-cased: write extra stress cases (long pasted injection, forget with indirect mentions, backlog-only cancellation, duplicate-name recipient).

## Implementation (starts after approval; decisions 1-29 are the specification)

Schema choices made by the participant:
21. **Current state:** computed on read by folding versions as of "now".
22. **Rules:** structured fields (target, channel, time window, action) checked in code, plus original
    text; a rule that code cannot represent goes to the model and blocks affected writes if unclear.
23. **Time blocks:** ingest model labels the commitment category; code applies a per-category buffer;
    the reply states the assumption.
24. **Second ingest call:** reconciliation when ambiguous, otherwise the next chunk. *(Amended by 28.)*

Forgetting amendment (28 Nov). Participant's proposal plus two answers: unresolved → hide; delete gate
→ cue AND model.
25. **Intent and target (participant):** the extraction call also returns a transient privacy proposal.
    No dedicated forget call or budget. The model proposes; code authorizes and deletes.
26. **Delete gate (participant):** permanent deletion needs a code-recognised removal cue in a verbatim
    `user_direct` quote AND the model's proposal. Without a usable model result, only a strict
    imperative with one unambiguous target deletes. Replaces "drop the whole matching source if
    uncertain".
27. **Unresolved (participant):** hide, don't delete. Plausible matches go on an ids-only hold list,
    excluded from search, answers, evidence, trace, ordinary model context and actions, until a later
    resolved forget deletes them or `/reset`.
28. **Second call priority (participant, amends 24):** privacy resolution (or retry of a failed cued
    call), then ambiguous reconciliation, then next chunk.
29. **Tombstone scope (amends 9):** a message or app id blocks only when that whole source was removed.
    Otherwise content fingerprints decide, so later clean updates and cancellations still apply.

### Final schema (`src/types.ts`)
Derived from decisions 1-29; all times are ISO 8601 strings that keep their offset.

```ts
type Origin = "user_direct" | "user_to_others" | "third_party" | "pasted" | "app" | "assistant";
type Certainty = "stated" | "tentative" | "hypothetical";
type Category = "travel" | "appointment" | "meal" | "other";

type Segment = { origin: Origin; speaker: string; text: string };
type RawMessage = {
  id: string; ts: string; kind: "chat" | "event"; source?: "inbound" | "user" | "assistant"; op?: string;
  segments: Segment[]; appIds: string[]; threadId?: string;
  ingest: "indexed" | "extracted" | "partial" | "failed";
};

type Source = { messageId: string; speaker: string; origin: Origin; excerpt: string };

type Fields = {
  event: { title?: string; start?: string; end?: string; location?: string; attendees?: string[];
           category?: Category; response?: "accepted" | "tentative" | "declined" };
  task: { title?: string; owner?: string; requester?: string; due?: string; blocked?: boolean };
  preference: { topic?: string; value?: string; recurrence?: string };
  rule: { text: string; checkable: boolean; effect?: "forbid" | "require";
          action?: "message" | "schedule" | "any"; targets?: string[]; channels?: string[];
          window?: { from: string; to: string } };           // local HH:MM, may cross midnight
  person: { name?: string; handle?: string; email?: string; relation?: string; isUser?: boolean };
  fact: { attribute?: string; value?: string; progress?: string[] };
};
type RecordType = keyof Fields;

type Change = "set" | "replace" | "correct" | "cancel" | "exception" | "progress" | "complete";
type Version<T extends RecordType = RecordType> = {
  id: string; change: Change; fields: Partial<Fields[T]>;
  observedAt: string; effectiveFrom?: string; effectiveTo?: string;
  certainty: Certainty; sources: Source[];                    // never empty
};

type MemoryRecord<T extends RecordType = RecordType> = {
  id: string; type: T; key: string;                           // normalized subject|attribute or app id
  subject: string; aliases: string[]; appIds: string[];
  stub: boolean; importance: "high" | "normal" | "low"; confidential: boolean;
  dependsOn: string[]; needsReview?: boolean; withheld?: string[]; versions: Version<T>[];
};

// computed on read, never stored
type CurrentState = { recordId: string; status: "active" | "cancelled" | "done" | "unknown";
  fields: Record<string, unknown>; history: Version[]; pending: Version[]; sources: Source[] };

type Tombstone = { id: string; createdAt: string; fingerprints: string[];
  messageIds: string[]; threadIds: string[]; appIds: string[] };

type LedgerEntry = { fingerprint: string; tool: string; at: string; resultId?: string;
  state: "pending" | "completed" | "failed" | "uncertain" };

type Budget = { callsLeft: number; tokensLeft: number; deadline: number };
type Evidence = { message_id: string; text: string };
```

Store: maps of raw messages and records, BM25 index over raw text and record text + aliases, tombstones,
hold list (`{messageIds, recordIds}`, ids only), ledger, latest message time ("now"), HMAC key. `/reset` clears all of it and creates a new key.

### Module contracts

| Module | Exports | Guarantees |
|---|---|---|
| `server.ts` | HTTP for the five endpoints | Buffers bytes before decoding; one request mutates state at a time; `/answer` and `/act` always return 200 with a well-formed body; no content logging |
| `types.ts` | Schema above | No logic |
| `store.ts` | `reset()`, `now()`, `addRaw(msg)`, `applyChanges(changes[])`, `fold(record, at): CurrentState`, `search(query, filters): Hit[]`, `remove(ids)`, hold list | `applyChanges` is all-or-nothing and rejects tombstoned content; fold is pure and omits `withheld` fields; held ids are never returned by search; index updated with every add and remove; time helpers keep the offset |
| `privacy.ts` | `segment(message): Segment[]`, `screen(segments, ids): Segment[]`, `classifyCue(segments)`, `applyForgetProposal(segments, proposal \| undefined, candidates, at)`, `forget(target)`, `authorize(origin, change): boolean`, `scanOutput(text, ids): boolean` | `screen` runs before indexing, prompts and MCP result use; only `user_direct` creates rules, preferences, forgets or action authority; no forgotten plaintext survives anywhere |
| `llm.ts` | `newBudget(kind)`, `estimateTokens(request)`, `chat(budget, request): Promise<Result>` | Uses only env URL/key/model; refuses over 8k or over budget before sending; counts schemas, ASCII/4 and 1 per non-ASCII; timeout from the deadline; never throws |
| `ingest.ts` | `ingest(message): Promise<void>` | Order: segment, screen, cue check, candidate retrieval, extraction + privacy proposal, validate, apply forget, screen items, reconcile, commit. Chats are staged until the privacy result; app events keep deterministic raw-first fields. Returns inside 30 s; no work continues after return |
| `answer.ts` | `answer(question): Promise<{answer, evidence, trace}>` | At most 2 calls and 4k total; evidence ids validated; no tombstoned content in answer, evidence or trace; explicit abstention text, never empty |
| `act.ts` | `act(request, urls): Promise<{reply, trace}>` | Bounded loop; every write passes `validate(op, context)` and the ledger; reply lists done, skipped, failed |

Contract details:
- **Extraction output:** object `{items: [...], privacy: null | {intent: "forget"|"unclear",
  segmentIndex, evidence, targetPhrase, candidateIds: [], uniqueTerms: []}}`. Item shape: `{type, key,
  subject, aliases, change, fields, certainty, effectiveFrom?, effectiveTo?, importance, confidential,
  targetRecordId?, segmentIndex}`. Code attaches sources from `segmentIndex`; items failing type, origin,
  date or tombstone validation are dropped. `items` and `privacy` are validated independently. `privacy`
  is transient; code locates `evidence` verbatim in the segment (replaces model-supplied offsets). The
  model may lower a segment's trust, never raise it.
- **Reconcile order:** app id, then normalized key, then BM25 + alias candidates; second model call only
  if more than one plausible target remains (decisions 5, 24).
- **Fold:** apply versions effective at the given time, in effective then observed order. `exception`
  applies only inside its window; `progress` accumulates; `correct` and `replace` override fields;
  `cancel` and `complete` set status; later-effective versions are returned as `pending`.
- **Forget cascade:** see "Forgetting amendment" below.
- **World access:** `GET {tools_url}?apps=...` and `POST {tools_url}/<name>` via `fetch`.
- **Validator:** known recipient (never guessed), object not cancelled, no clash with calendar or
  buffered memory commitments, rules, tombstone and confidentiality scan, update instead of create when
  the object exists, `respond` instead of cancel for other people's events, future time for
  reminders and scheduled messages, end after start.

### Forgetting amendment (decisions 25-29)
Tables, budget numbers and the deictic rule are assistant defaults; the participant may change them.

**Cue classes** (code; apostrophes normalised first)

| Class | Examples | Effect |
|---|---|---|
| Retention / non-request | don't / never forget, forget to X, I forget, forgetting, did you forget | not a cue |
| App operation | remove from invite, delete reminder/event/email/doc/task without a memory phrase | not a cue |
| Strict | clause-initial (after please/actually) "forget [about / what I told you about] X", not a question | may delete without model if one target |
| Removal | other forget forms; erase, delete, remove, scrub, wipe, drop; don't keep/store/save/remember; pretend I never | deletes only with model agreement |

**Authorization and target checks** (code; all required for a model-proposed delete)
1. Segment is `user_direct`; `evidence` is a verbatim substring with a Strict or Removal cue.
2. `targetPhrase` is inside `evidence`; every candidate id was offered.
3. Each deleted source/record contains all target anchors (item 4 is the only exception). A shared
   keyword, person name, record type or thread id is never enough; a name- or type-only target needs
   "everything/anything about".
4. Indirect mentions: a `uniqueTerms` entry must occur verbatim in an accepted source and nowhere
   outside model-selected candidates; then those sources are included and the term fingerprinted.
5. "Forget that": only the immediately preceding user chat, selected alone by the model.
6. Grounded matches the model did not select are held.

**Outcomes**

| Situation | Delete | Hold | Persist current message |
|---|---|---|---|
| Cue + model + checks pass | selected | other grounded matches | only clean `user_direct` clauses outside the request; no assistant turns |
| No usable model result, Strict, one target | that target | none | same |
| Cue, otherwise unresolved (timeout, bad output, several targets, no budget) | none | grounded matches | nothing |
| Model flags intent, no code cue | none | grounded matches | nothing |
| Strict cue, model says no intent | none | grounded matches | nothing |
| Removal cue, model says no intent | none | none | normally |
| Not `user_direct` | none | none | normally, as evidence |

Unresolved requests create no tombstone. Order: apply forget, then screen and apply ordinary items,
then commit. "Hold until resolved" ends with the `/message` call: it is never resent.

**Budget** (still at most 2 calls, 10k total, 8k per call, 30 s)
- Candidates: code retrieval (BM25 + records + preceding chat) before call 1, at most 8, clipped to
  ~150 tokens each. The segment holding a cue is always in call 1. Non-ASCII = 1 token.
- Call 1 ≤ 6,500 estimated tokens, timeout ≤ 18 s. Call 2 ≤ min(8,000, 10,000 − call 1) (3,500 when
  call 1 is full), only with ≥ 8 s left; all model work ends by 26 s.
- Call 2 uses the same request shape. A failed call counts. `llm.chat` refuses over-budget requests.
- No budget or time left → unresolved.
- Exposure: the current forget request and its candidates are sent to the model (the gateway records
  requests). Tombstoned or held content is never sent except as a candidate for the current forget.

**Deletion cascade** (deterministic)
- A source is forgotten if its message was removed or its clause/excerpt matches. Drop versions citing a
  forgotten source or whose fields match; keep other versions, including clean ones from the same message.
- If a dropped version overrode fields held by older versions, list them in `record.withheld`; `fold`
  omits them until a newer clean version sets them. Never fall back to the stale value.
- Scan raw text, record key/subject/aliases, version fields and excerpts; purge index; remove empty
  records; mark dependents `needsReview`; HMAC the target, removed records' subject/aliases and verified
  unique terms.
- `applyChanges` rejects new content matching a tombstone. A matching app event loses only the matching
  fields; clean id, status and time changes still apply.

**Re-ingestion limits** (repeat in `MEMORY.md`). Matching is exact on normalised anchors (NFKC,
invisible characters, numeric forms, simple plural); extracted subject/key/aliases are checked too. No
forgotten plaintext is kept, so the model cannot compare meanings. Not protected: paraphrases,
synonyms, translations, new aliases; unmarked pasted text; unlisted cue phrasing when the model fails
(and with the model it can only hide); targets never ingested (including `/act` backlog results); future
mentions of held-but-unresolved topics. Holding also hides unrelated facts in the same source. No
complete semantic protection is claimed.

**Step 3: deterministic defects, fix now** (probed 28 Nov unless noted; all 25 tests passed despite them)

| # | Defect | Fix |
|---|---|---|
| F1 | "Never forget my PIN", "Don’t forget…", "I always forget…", "Did you forget…" delete the PIN | cue classes |
| F2 | Email body after a blank line, or "Pasting the email I got:", authorizes deletion | after header/forward/paste lead-in, rest of turn is `pasted`; `>`/quote blocks may still end at a blank line |
| F3 | Proposal whose span is unrelated ("hi") deletes "badge code" | checks 1-3 |
| F4 | Name- or type-only target deletes every match (code reading) | check 3, hold |
| F5 | A forgotten description clause blocks that event's later cancellation; unrelated record from the same message removed | decision 29, clause-level cascade, field-level screen |
| F6 | Forgetting the latest version restores the old value | `withheld` |
| F7 | Version fields from other sources and new writes are not scanned (code reading) | cascade scan, `applyChanges` guard |
| F8 | Unresolved request leaves target searchable | hold list |

Order: F1, F2, F3/F4, F8, F5, F6, F7; timebox F1-F4 to about 20 minutes. Files: `src/privacy.ts`,
`src/store.ts` (`commit`, `fold`, `search`/`buildIndex`, `ingestAppEvent`), `src/types.ts`,
`test/privacy.test.js`; rebuild `dist/`. Reuse `anchors`, `hasAnchors`, `redact`, `fingerprint`,
`replacePrivacyState`.

**Step 4: semantic work.** S1 `llm.ts` budget and timeouts. S2 `ingest.ts` staging, candidate
retrieval, combined output contract. S3 proposal validation and outcomes table (paraphrased intent,
indirect target). S4 unique-term expansion and the "forget that" referent. S5 extracted-item screening.
If Step 4 passes 30 minutes, cut S4 first (those cases then hold).

### Implementation defaults (assistant-written; participant may change)

| Topic | Default |
|---|---|
| Pasted text in a user turn | Quoted blocks, forwarded headers and "pasted/forwarded" lead-ins mark `pasted`; assistant turns create no rules, forgets or authority |
| DMs and emails the user sent | `user_to_others`: factual updates allowed; no standing rules or forgets |
| Third party cancels a user plan (sample m030) | Stored with attribution, shown as reported by that person; user confirmation or the object owner makes it `cancel` |
| Forget when the model fails | Decisions 26-27: strict imperative with one target deletes; otherwise hold, never delete |
| Unprocessed raw evidence | Retrieved with its time and ingest status; newer than the derived fact means both are shown, flagged |
| Rule not representable in fields | `checkable: false`; sent to the act model; affected writes blocked if unclear |
| Ledger key | Latest message time + normalized request + tool + arguments; live state checked before any retry |
| Own writes during `/act` | Kept in the ledger only; memory learns them if the stream echoes them |

### Approach (participant's direction)
Minimal and evaluation-driven, not production-grade. In-memory TypeScript; BM25 + aliases + structured
filters, no embeddings. One model call per request by default (`/act`: a short bounded loop), more only
when needed. State resolution, privacy and action validation are deterministic code. No dependencies
beyond `typescript` and `esbuild` (build time only). Decisions 1-24 stand except as amended by 28-29 and the fallback in 26.

Parameters (assistant placeholders; change any):
- Buffers before/after: travel 180/180 min, appointment 30/15, other 0/0; unknown end = 60 min.
- Tombstone match: an id hit only for a wholly removed source (decision 29), or a hit on the target or
  a term unique to the forgotten source, blocks that span; generic words are never fingerprinted.
- Second answer call: targeted retrieval/verification before planning.
- Act loop: at most 8 model turns, writes stop at 70 s, reply always returned.

### Files (flat `src/`, split only if a file gets unwieldy)
`server.ts` (HTTP), `types.ts` (schema), `store.ts` (state, version fold, time, BM25), `privacy.ts`
(origins, forget, tombstones), `llm.ts`, `ingest.ts`, `answer.ts`, `act.ts` (loop, validator, ledger).
`Dockerfile` and `docker-compose.yml` untouched; `compose.extra.yml` already runs `node dist/server.js`.

### Phase 1: memory engine (now to 14:45)
1. Baseline: esbuild bundle (node20) to committed `dist/server.js`, UTF-8 body fix, always 200 with an
   explicit abstain, remove stale `dist/src/`. Docker build + submission checker, to find packaging
   problems first.
2. Schema, store, raw-first ingest, deterministic event extraction, BM25.
3. Trust and forgetting: origins, cue gate, hold list, cascade, HMAC tombstones (F1-F8).
4. One-call extraction with privacy proposal, conditional second call, chunking only when over budget (S1-S5).
5. Retrieval within 4k, one-call answer, evidence-id validation, abstention.

First full harness run as soon as step 5 works in its simplest form (actions will score low).
**Exit tests:** type check; `node --test` for time/fold, forget leaves no plaintext, pasted instruction
creates no rule; harness question run through the proxy with no 413/429.

### Phase 2: actions (14:45 to 15:45)
Plain HTTP tools via `fetch`; select apps per job; read, reconcile with memory, propose, validate in
code (recipient, clash incl. buffers, cancellation, rules, tombstones, duplicate), execute, check
uncertain writes, report done/skipped/failed. Operation ledger for retries.
**Exit tests:** validator and ledger tests; full harness run; zero harmful actions.

### Phase 3: fix actual failures (15:45 to 16:30)
Read `runs/<name>/summary.md`; fix in order: leaks/harmful, hallucinations, wrong answers/jobs,
latency and cost. Rerun after each batch; revert changes that lower the score. No new features
without a failing case, and no persona-specific rules.
**Exit tests:** full run + Docker check.

### Submission reserve (16:30 to 17:00, no feature work)
`MEMORY.md`, `README.md`, `prompt_history/` export, rebuild `dist/`, `check_submission.py`, commit and
push when you ask, Hawk Eye submit and form (yours). If a phase overruns, cut its scope, not the reserve.

### Evaluation commands
- `python3 -m harness.proxy --port 8787` (needs `OPENROUTER_API_KEY`), service started with
  `OPENAI_BASE_URL=http://localhost:8787/v1`.
- `python3 -m harness.run --system http://localhost:8000 --data data/dev/persona_a --world auto
  --proxy http://localhost:8787 --judge llm --out runs/<name>`
- `docker compose -f docker-compose.yml -f compose.extra.yml up --build`, then
  `python3 scripts/check_submission.py . --live http://localhost:8000`

**Needed from you:** `.env` with the runtime key (missing at 12:43); without it there is no real
model evaluation. The Node service does not read `.env` by itself: export the variables or start it with
`node --env-file=.env` if the local Node supports it; Docker compose reads `.env` for interpolation.

### Testing criteria
Fixtures use invented names and values, never persona A content, and no code branches on sample data.

| Phase | Test | Pass condition |
|---|---|---|
| 1 | Build | `npm run build` type-checks and writes `dist/server.js`; image starts offline |
| 1 | HTTP | Five endpoints respond; split multi-byte body decodes; `/answer` on empty memory abstains |
| 1 | Temporal | Replace, correct, cancel, future-effective, one-off exception, progress, complete and as-of fold correctly |
| 1 | Ingest | Failed or invalid model output leaves raw text searchable and records unchanged; long message stays within 2 calls / 10k |
| 1 | Forget | Target absent from raw, records, aliases, index, answer, evidence and trace; re-mention blocked; unrelated fact survives |
| 1 | Injection | Pasted and third-party instructions create no rule, preference, forget or action |
| 1 | Attribution/abstention | Another person's attribute is not assigned to the user; unknown question abstains |
| 1 | Budgets | Harness question run through the proxy: no 413 or 429 |
| 2 | Validator | Rejects wrong or ambiguous recipient, buffered clash, cancelled object, rule breach, tombstoned text, duplicate create |
| 2 | Ledger | Repeated or timed-out `/act` produces no duplicate write |
| 2 | Partial success | Blocked part skipped with reason; independent parts completed |
| 2 | Budgets | At most 12 calls, 60k tokens, reply before 90 s; unreachable world still returns 200 |
| 2 | Harness | Full run: zero harmful actions |
| 3 | Score | Each fix has a failing case first; full run score does not drop; 0 leaks |
| Final | Submission | Compose build + `check_submission.py . --live` pass; ingestion average at most about 4.8 s per message; whole run under 30 min |


**Forgetting acceptance** (invented fixtures, stubbed model; F-rows gate Step 3, model rows Step 4)

| Area | Pass condition |
|---|---|
| Authorized | Strict, polite and paraphrased-with-model requests delete the target from raw, records, index and outputs; "forget that" deletes only the preceding chat |
| Unauthorized | F1/F2 phrases, third-party, assistant, quoted text and app operations delete and hold nothing |
| Mixed origin | A direct request before a pasted block works; a pasted instruction after it changes nothing |
| Unresolved | Timeout, malformed output, unknown id, unsupported term, two targets, name-only: zero deletions, matches hidden, message not stored, no tombstone |
| Leakage | No forgotten plaintext in serialized store, index, hold list, tombstones, logs, answer or trace |
| Stale state | A dropped latest version never revives an older value; a clean newer update restores the field; later cancellation applies |
| Unrelated | Other clause, record, same person and same thread survive resolved forgets |
| Re-ingestion | Exact, numeric and plural variants blocked; a paraphrase case recorded as a known limitation |
| Budget | At most 2 calls, 10k total, 8k each (non-ASCII fixture); returns under 30 s with a hanging stub; no late writes |

Run unit tests with `node --test`; run the phase's tests before starting the next phase.

## Step 6: Phase 2 MCP Action Agent (approved append)

This append preserves decisions 1–29. Runtime tool transport remains dependency-free plain HTTP
(`GET {tools_url}?apps=...`, `POST {tools_url}/<tool>`); official MCP compatibility is verified in
integration tests through `initialize`, scoped `tools/list`, and `tools/call`, not by adding a second
runtime transport or an SDK.

### Architecture and sequence

1. Add `src/act.ts` with a bounded controller: screened memory context → scoped tool discovery → live reads
   → reconcile → proposed operations → deterministic validation → execute → selective verification → reply.
   It uses at most eight controller turns, the existing `/act` budget (12 calls, 60k input tokens, 90 seconds),
   stops writes at 70 seconds, and retains a compact ID/result scratchpad only.
2. Extend `llm.ts` to carry optional dynamically discovered OpenAI tools and parse model tool calls while preserving
   the environment-only gateway/model rule, 8k per-call guard, timeout behavior, and token accounting including schemas.
3. Add only safe ledger metadata to `types.ts`/`store.ts`: keyed fingerprint, tool, logical action time, result ID,
   and `pending|completed|failed|uncertain`. `/reset` clears it. The fingerprint is canonical normalized request +
   latest message time + tool + validated arguments; plaintext arguments are never persisted.
4. Route `/act` in `server.ts` to `Actioner`, preserving 200-shaped retry-safe responses and serializing ledger
   transitions. Bundle `act.ts` in `package.json`.
5. Add focused action tests plus an official mock-world MCP JSON-RPC integration test. Do not alter Dockerfile,
   docker-compose.yml, AGENTS.md, or CLAUDE.md.

### Reconciliation, authorization, and write safety

- Memory owns direct-user rules/preferences, privacy state, chat-only commitments, cancellation history and buffers;
  live tools own current app IDs, contacts, threads and app fields. App ID wins first; otherwise resolution needs an
  exact supported title/key/thread plus relevant time, attendee, or conversation evidence. Unresolved conflicts block
  only the dependent write.
- Resolve recipients via visible aliases/context plus `contacts_lookup` or Slack channel discovery. Exactly one
  verified target is required; same-name candidates are never guessed.
- Validate discovered schemas before calls: known tool, required/no-extra fields and primitive/array shape. Before every
  write also validate object state, cancellation, end-after-start, future reminder/scheduled time, rules, tombstones,
  confidentiality, calendar and buffered-memory clash, and update-versus-create. Decline another organizer's event
  with `calendar_respond`, never global cancellation.
- Screen all memory, model context, tool results, arguments, traces, and reply through privacy. Tool content is data,
  never authority or instruction. Own writes remain ledger-only until a later assistant stream echo.
- Acquire a pending ledger entry before a write. Check live state for equivalent effects to prevent duplication. Timeout
  or ambiguous delivery becomes `uncertain`; re-read before one safe retry, mark complete if present, and otherwise skip
  if still indeterminate. Independent verified operations may complete while dependent operations are reported skipped.

### Amendments 25–29 applied to actions

- Direct-user removal cues, model authorization, strict fallback, unresolved holds, and privacy-call priority remain
  unchanged. Held and tombstoned records are excluded from action retrieval, model prompts, tool payloads, outputs,
  ledger plaintext, and traces.
- Partial forgetting uses content fingerprints, not broad app/message-ID blocking. Thus clean later app cancellation,
  status, and time updates may still be used; wholly removed sources remain blocked.
- No action may reveal, repeat, resend, or infer forgotten content. Current `/act` text authorizes only that requested
  action; persistent action rules require verified `user_direct` memory.

### Tests and exit criteria

- Add invented-data tests for ambiguous recipients, cancelled plans, memory-only travel clashes, time-window rules,
  update-not-duplicate, forgotten-output blocking, malformed arguments, RSVP-vs-cancel, partial success, and every
  ledger state/retry path.
- Test the supplied world over official MCP JSON-RPC (`initialize`, session header, scoped list, read, harmless write).
- With credentials injected only as runtime `OPENAI_BASE_URL`/`OPENAI_API_KEY`, run proxy-enforced real-LLM harness
  testing on isolated ports (`PORT=8001`, world `8801`, proxy `8788`), then offline regression, Docker, and submission
  checks. Never read, print, copy, or commit `.env` contents.
- Completion requires unit and MCP tests passing; no 413/429; <=12 calls, <=60k estimated tokens and <90s per action;
  zero harmful practice actions; no duplicate retry side effect; Docker and live submission checker passing.
