# MEMORY.md

A Node/TypeScript service: **raw log as truth, plus a derived layer of typed records**, all in memory.
The model proposes; deterministic code validates, supersedes, deletes and gates actions.
Design decisions 1-29 are recorded in `.claude/implementation-plan.md` (items marked there as
"implementation defaults" or placeholders, such as travel buffers, were suggested by an assistant).

## 1. What I store, and what I throw away
- Every eligible message is kept as raw segments labelled by origin: `user_direct`, `user_to_others`,
  `third_party`, `pasted`, `app`, `assistant`, with speaker and message id.
- Derived records: `event`, `task`, `preference`, `rule`, `person`, `fact`. Every version cites sources.
- **Chats** go to the model for extraction. **App events** are parsed by code only (no model call).
- Only the user's own direct words can create rules or preferences, or request forgetting. Pasted,
  third-party and assistant text is evidence, never an instruction.
- Not stored: forgotten content, and chats whose forget request cannot be resolved safely.

## 2. How it is stored
`MemoryStore` holds raw messages, records (`key`, `subject`, `aliases`, `appIds`, `importance`,
`dependsOn`, `versions[]`), a BM25 index over raw text and record text, tombstones, a hold list
(ids only) and an action ledger. No embeddings, no database: ~175 messages fit in memory, and it
keeps the container offline with no runtime dependencies. `/reset` clears everything and rotates keys.

## 3. What happens at recall time
`/answer` ranks raw evidence by BM25 on the question, a second hop on names found in the best hits,
and boosts for salient, user-authored and recent items (stronger for broad "what's coming up"
questions). It packs dated evidence plus the folded state of multi-version records into about 2.7k
tokens, leaving room for one targeted second search (4k total). Code keeps only cited evidence ids
that exist, screens the answer for forgotten content, and returns an explicit "I don't know" when the
model abstains, cites nothing or returns unusable output.

## 4. How a fact changes
Versions are appended, never overwritten: `set`, `replace`, `correct`, `cancel`, `exception`,
`progress`, `complete`, with observed and effective times. Current state is computed on read by
folding versions as of the latest message time, so future-effective changes stay pending and one-off
exceptions do not change the routine. Matching is by app object id, then normalised key, then a
candidate record the extraction call selects from BM25 candidates. Unknown app ids become stubs.

## 5. What a delete removes
- The model only proposes a forget; code deletes only on a recognised removal cue in the user's own
  words with a grounded target. Without a usable model result only a strict single-target imperative
  deletes. Anything unresolved is **hidden** (hold list), not deleted.
- Deletion cascades through raw text, record names, versions, excerpts, index and dependents. If a
  forgotten version had overridden a value, the old value is not revived (`withheld`).
- Tombstones are keyed HMAC fingerprints (no plaintext). Incoming messages, model context, tool
  results, outgoing tool arguments and replies are screened against them.
- Limits: matching is lexical. Paraphrases, synonyms, translations, new aliases and never-ingested
  targets (including backlog tool results) are not protected. Holding can also hide unrelated facts.

## 6. The agent
`/act` discovers a subset of tools over plain HTTP (MCP compatibility is covered by an integration
test, not used at runtime), gives the model rules, preferences, matching evidence and upcoming state,
then runs at most 8 turns. Before every write code checks the schema, forgotten content, future
times, time-window rules (against the proposed event time as well as the send time), calendar and remembered-commitment clashes (travel/appointment buffers),
RSVP-instead-of-cancel, Slack handle uniqueness, and a keyed ledger against duplicate writes (a write
with a lost response is never repeated). Writes
stop at 70 s; tool calls time out at 8 s. The reply lists completed, skipped and failed writes.

## 7. Cost
App events: 0 model calls. Chats: 1 call (a second only for a failed forget request or a long
message). Answers: 1 call, at most 2. Actions: at most 8 calls. Measured figures are in README.md.

## 8. Tools I coded with
- OpenAI Codex CLI: `gpt-5.6-terra`, `gpt-6.1-terra`, `gpt-6-luna`.
- **Disclosure:** one early Codex session (09:46, `rollout-2026-11-28T09-46-30-...`) ran on
  `gpt-6.2-sol`, which RULES.md section 4 does not allow. It is included in `prompt_history/`
  and `session_logs/`.
- Claude Code: `claude-sonnet-5-5` (an Opus "advisor" tool appears in request metadata; no
  invocation of it is recorded).
- Transcripts: 11 Claude Code and 16 Codex sessions (personal email addresses redacted).
- Runtime model: `deepseek/deepseek-v4.1-flash` only.

## 9. With another day
1. Model extraction for free text inside app events (DMs, email bodies); today it is BM25 evidence only.
2. `confidential` ("between us") is recorded but not enforced on outgoing messages.
3. Semantic forget matching, and recipient checks for email and calendar invitees (only Slack
   handles are verified in code).
4. A standing rule is enforced in code only if extraction captured it with a time window; otherwise
   it relies on the model. Chat-only travel is often not extracted as an event, so avoiding it also
   relies on the model reading the retrieved evidence. Also: live-calendar clash checks fail open if the
   calendar cannot be read; an uncertain write is reported, not re-read and reconciled; the ledger
   lasts only for the process. Runtime actions use plain HTTP tools; `mcp_url` is accepted but unused.
