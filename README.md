# BergeBot

An AI code reviewer that lives inside GitHub pull requests. Install the GitHub App, open a PR, and the bot posts inline review comments on the lines that matter.

Tagline: *BergeBot — a second pair of eyes for every diff.*

**Status:** Phase 1, Milestone 1 — in progress. The bot does not review code yet.

---

## What it will do

1. A developer opens or updates a pull request.
2. GitHub sends a `pull_request` webhook to our server.
3. The server verifies the signature, queues a job, and returns `200` fast.
4. A worker fetches the diff and skips lockfiles, generated code, binaries and huge files.
5. The worker retrieves related code from the repo index (RAG).
6. The LLM receives the diff, the related code and the repo rules.
7. The JSON answer is validated with zod.
8. A noise filter drops style-only and low-value findings, and comments are capped per PR.
9. Comments are posted as a single GitHub review with event `COMMENT` (never approve, never block).
10. The result is saved to Postgres and shown in a dashboard.

---

## Current architecture

```
Developer opens a PR
        |
        v
     GitHub  -- webhook -->  Hono server
                                  |  verify x-hub-signature-256 on the raw body
                                  |  enqueue job (Phase 2)
                                  v
                             Queue (Redis)                    [Phase 2]
                                  |
                                  v
                               Worker
                        1. fetch diff (skip noise files)       [M2]
                        2. retrieve related code (RAG)         [Phase 3]
                        3. call the LLM                        [M3]
                        4. validate JSON with zod              [M3]
                        5. filter noise, cap comments          [M4]
                                  |
                                  v
                     GitHub review comments (event: COMMENT)   [M4]
                                  |
                                  v
                          Supabase Postgres                    [Phase 2]
```

Separate indexer flow (Phase 3): on app install and on `push`, chunk changed files, embed them, store vectors in `pgvector`, and update only what changed.

Right now only the first box exists:

```
GitHub --> POST /webhook --> verify signature --> log "PR #n opened" --> 200
```

---

## Tech stack

| Layer | Choice | Why |
|---|---|---|
| Language | TypeScript | One language everywhere |
| Runtime | Bun 1.4+ | Runs TypeScript directly, built-in test runner, no build step |
| Web server | Hono | Tiny, typed, runs on Bun natively |
| GitHub | `octokit` | Official SDK; GitHub App auth, webhooks, PR APIs |
| LLM | Vercel AI SDK (decide in M3) | Provider-agnostic, streaming, typed |
| Validation | `zod` | Validate untrusted LLM JSON and webhook payloads |
| Database | Supabase Postgres + `pgvector` | Managed Postgres, vectors, auth |
| DB access | `supabase-js` + SQL migrations | No ORM, plain SQL |
| Vector search | SQL function `match_chunks` via `supabase.rpc()` | Simple and fast enough |
| Queue | BullMQ + Redis (revisit in Phase 2) | Retries, backoff, concurrency |
| Chunking | Line windows first, then `web-tree-sitter` (WASM) | Start dumb, improve later |
| Dashboard | Next.js | Built last (Phase 5) |
| Hosting | Railway/Render/Fly.io + Vercel | Always-on server + static dashboard |
| Local dev | smee.io, Docker Compose, GitHub Actions CI | Real webhooks without a public IP |
| Observability | `pino`, Sentry, Langfuse | Logs, errors, LLM traces |
| Testing | `bun:test` now; vitest later if needed | Native and zero-config at this stage |

### Bun note

Bun is installed **on Windows** and used from WSL through a small launcher (`~/.local/bin/bun` → `C:\Users\snigd\.bun\bin\bun.exe`). There is no separate Linux Bun. Keep the project on the `C:` drive so Windows paths line up.

BullMQ is officially a Node.js library. Bun compatibility is not guaranteed. In Phase 2 we will either run the worker on Node, switch to `pg-boss` (Postgres queue), or test BullMQ on Bun before committing.

---

## Roadmap

| Phase | Goal | Milestones | Status | How you can tell it works |
|---|---|---|---|---|
| **0. Foundations** | Git, TypeScript, one Hono server that calls an LLM | — | Done | Server responds, LLM call returns text |
| **1. Core loop** | A real review posted on a real PR | **M1** webhook + signature verification | **In progress** | Server logs `PR #n opened` |
| | | **M2** installation auth, fetch diff, filter noise files | Next | Server logs the changed files of a PR |
| | | **M3** LLM call + zod-validated findings | Planned | Terminal prints valid JSON findings |
| | | **M4** post inline comments + summary | Planned | Comments appear on the PR |
| **2. Reliability** | It survives real traffic | BullMQ + Redis, Supabase tables (`installations`, `repos`, `reviews`, `findings`), retries, rate limits, per-installation caps, `.reviewrc.json`, pino logging | Planned | Kill the worker mid-job; the job retries |
| **3. Indexing / RAG** | Reviews understand the whole repo | Initial index, chunking, embeddings, pgvector, incremental updates on `push`, hybrid search + rerank, token-budgeted prompt | Planned | A review cites a function from another file |
| **4. Quality** | Fewer false alarms, more real bugs | Noise filter, replies to follow-ups, `@mention` commands, eval harness (20–30 seeded PRs, measure caught bugs vs false alarms) | Planned | Eval score table before/after a prompt change |
| **5. Product** | Other people can use it | Next.js dashboard, GitHub login, RLS, public app with free tier or BYOK, privacy/terms, deploy, README with diagram + demo GIF | Planned | A stranger installs the app and sees their reviews |

Rules for the build: one milestone at a time, no extra abstractions, no Turborepo, no ORM.

---

## Repo layout

Only folders that exist are marked ✅.

```
bergebot/
├── server/              ✅ Hono server (webhook receiver, later worker)
│   └── src/
│       ├── index.ts          server entrypoint
│       ├── github/           signature verification, Octokit auth, diffs
│       ├── queue/            BullMQ jobs             (Phase 2)
│       ├── review/           prompts, LLM, zod, noise filter
│       ├── indexing/         chunking, embeddings     (Phase 3)
│       └── db/               supabase client          (Phase 2)
├── dashboard/           ⬜ Next.js                     (Phase 5; currently `site/`)
├── evals/               ✅ test PRs + scoring          (Phase 4)
├── docs/                ✅ explainer, notes
├── docker-compose.yml   ✅ Postgres + Redis            (Phase 2)
├── .gitignore           ✅
└── README.md            ✅
```

---

## Local setup (Milestone 1)

### 1. Install packages

```bash
cd server
bun init -y
bun add hono
bun add -d typescript @types/bun
```

### 2. Environment variables

`server/.env` (never committed):

```bash
GITHUB_WEBHOOK_SECRET=<output of: openssl rand -hex 32>
PORT=3000
```

Later phases add `GITHUB_APP_ID`, `GITHUB_PRIVATE_KEY_PATH`, `OPENAI_API_KEY`/`ANTHROPIC_API_KEY`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `REDIS_URL`.

### 3. Run

```bash
bun run dev
curl http://localhost:3000/health
```

### 4. Test with a fake signed webhook (no GitHub needed)

```bash
bun run webhook:test
```

### 5. Test with a real PR

```bash
bunx smee-client -u https://smee.io/<your-channel> -t http://localhost:3000/webhook
```

GitHub App settings:

- Webhook URL: the smee URL
- Webhook secret: same value as `GITHUB_WEBHOOK_SECRET`
- Repository permissions: **Pull requests: Read & write**, **Contents: Read-only**, **Metadata: Read-only**
- Events: **Pull request** (add **Push** in Phase 3)
- Installed on: any account (public app)

---

## Security rules (non-negotiable)

- Verify `x-hub-signature-256` on the **raw** body for every webhook. Never parse first.
- Compare signatures with a timing-safe function.
- Minimum GitHub permissions. Never log tokens, private keys or raw secrets.
- Treat PR code, titles and comments as untrusted input — prompt injection lives there.
- Give the LLM no tools that can execute commands or touch the network.
- Server uses the Supabase **service role key**; the dashboard uses the anon key + RLS.
- Each installation's data is isolated.
- A public bot is a cost risk: per-installation limits or bring-your-own-key before launch.

---

## Notes and decisions

- **Bun over Node** for development speed and a zero-config TypeScript runner.
- **No ORM.** SQL migrations and typed `supabase-js` calls.
- **No Turborepo.** Two apps (`server`, `dashboard`) do not need a monorepo tool.
- **No auto-approve.** The bot only ever comments.
- **Phase discipline.** Folders appear when their phase starts.

## Reference

[AdarshVMore/AI-Code-Reviewer](https://github.com/AdarshVMore/AI-Code-Reviewer) (ReviewPilot, MIT) — Express + Next.js. Studied for `.reviewrc.json`, example review output, and deployment shape. No code is copied. Its own roadmap lists codebase memory and review-quality scoring as future work; those are exactly the parts this project builds (Phase 3 and Phase 4).

## Docs

- [`docs/explainer-bn.md`](docs/explainer-bn.md) — the original Bengali walkthrough of the whole system.
