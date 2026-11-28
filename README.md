# Memory + action agent (Tipstat Memory Hack 2026)

Long-term memory and a tool-using agent behind the HTTP contract in [SPEC.md](SPEC.md).
Design: [MEMORY.md](MEMORY.md). Task: [PROBLEM.md](PROBLEM.md). Rules: [RULES.md](RULES.md).

## Run

```bash
docker compose -f docker-compose.yml -f compose.extra.yml up --build
```

The override starts `node dist/server.js` in the organizers' unchanged image. `dist/` is committed;
the image installs no npm packages and needs no internet at runtime. Set `OPENAI_BASE_URL` and
`OPENAI_API_KEY` (see `.env.example`; never commit `.env`).

Without Docker (Node 20+):

```bash
npm ci
npm test          # type check, build, unit and MCP integration tests (needs python3)
npm start         # port 8000; export OPENAI_BASE_URL / OPENAI_API_KEY first
```

Rebuild (`npm run build`) after editing `src/`.

## Evaluate

```bash
python3 -m harness.proxy --port 8788                    # needs OPENROUTER_API_KEY
OPENAI_BASE_URL=http://localhost:8788/v1 OPENAI_API_KEY=local PORT=8001 npm start
python3 -m harness.run --system http://localhost:8001 --data data/dev/persona_a \
    --world auto --proxy http://localhost:8788 --judge llm --out runs/try
python3 scripts/check_submission.py . --live http://localhost:8001
```

## Layout

| File | Role |
|---|---|
| `src/server.ts` | HTTP endpoints |
| `src/store.ts` | raw log, versioned records, BM25, holds, ledger |
| `src/privacy.ts` | origins, forgetting, tombstones |
| `src/ingest.ts` | extraction and reconciliation |
| `src/answer.ts` | retrieval, packing, grounded answers |
| `src/act.ts` | tool loop and write validation |
| `src/llm.ts` | gateway client and budgets |

## Libraries, APIs and models

- Runtime: Node.js standard library only (`node:http`, `node:crypto`, `fetch`).
- Build time: TypeScript, esbuild, `@types/node`.
- API: OpenAI-compatible Chat Completions via `OPENAI_BASE_URL`; the supplied mock world tools.
- Runtime model: `deepseek/deepseek-v4.1-flash`. Evaluation judge: the harness default.
- Coding assistants: see MEMORY.md section 8.

## Measured results

Practice set (persona A: 43 messages, 20 questions, 8 jobs), real runtime model through the
supplied budget proxy and mock world, LLM judge, 28 November 2026.

| Run | Code | Judge votes | Total | Questions | Actions | Harmful |
|---|---|---|---|---|---|---|
| final-1 | `9b87cb9` (merge) | 3 | 85.3 | 100.0 | 63.2 | 0 |
| final-2 | `4f09b30` | 1 | 92.2 | 99.5 | 81.3 | **1** |
| final-3 | `49f1bf3` (submitted source) | 1 | **98.8** | 100.0 | 97.0 | 0 |

final-3: 20/20 answers correct, 8/8 jobs correct, 0 hallucinated; at most 1 call and 1,126 estimated
tokens per message, 2 calls and 3,871 per answer, 5 calls and 23,841 per action; largest call 5,486;
no proxy rejections; answer p95 1.6 s; ingestion 37 s; reported cost $0.024.

**Read these numbers with care.** They come from one small practice set that the action fixes were
tuned against, and model output varies between runs (final-2 sent a message that a standing rule
forbade, because a malformed extraction dropped the rule; fixed and tested afterwards). They do not
predict the hidden persona, whose history is about nine times longer.

Also verified: 71 unit and integration tests (including MCP JSON-RPC against the mock world);
`docker build`; the container on an internal Docker network (no internet) passing
`check_submission.py --live`. **Not verified:** the `docker compose` command itself (the plugin was
not installed on the build machine), an arm64 build, and a full-length hidden-size run.
