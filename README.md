# BergeBot

An AI code reviewer that lives inside GitHub pull requests. Install the GitHub App, open a PR, and the bot posts focused inline review comments and one-click code suggestions grounded in your repository's codebase.

Tagline: *BergeBot — a second pair of eyes for every diff.*

**Status:** Phases 0–3 (`M1`–`M12`) are live (webhook verification, queued workers, Supabase `pgvector` codebase RAG, incremental index sync, `.reviewrc.json`, and inline PR reviews). Phase 4 (eval runner + noise filter) is in progress; Phase 5 (`web/` dashboard & production hardening) is next.

---

## How it works

### 1. Pull request review flow (`REVIEW_QUEUE`)

1. A developer opens a PR (`pull_request.opened`).
2. Hono verifies `x-hub-signature-256` on the **raw** body using a timing-safe check, enqueues a deduplicated BullMQ job, and returns `200` fast.
3. The worker checks monthly per-installation quotas, ensures the repo is indexed (queuing an index job on first sight), and loads `.reviewrc.json` from the repo's default branch.
4. Diffs are budgeted (`MAX_FILES`, `MAX_FILE_PATCH_CHARS`, `MAX_PATCH_CHARS`), immutable noise files (`.env*`, `.pem`, `.key`, lockfiles) are always skipped, and sensitive path changes trigger a manual-review warning.
5. `findRelatedCode` embeds diff queries with `gemini-embedding-001` and searches Supabase `pgvector` (`match_chunks` RPC, excluding files already in the PR, failing open on errors).
6. Google Gemini (`ai` + `@ai-sdk/google`) receives the numbered diff, retrieved codebase chunks, and prompt rules, returning JSON validated strictly with `zod`.
7. Results are posted as a single GitHub review with `event: "COMMENT"` — inline comments on diff lines (with ```` ```suggestion ```` blocks where applicable), unplaced findings rolled into the summary, and `@mention`s defanged. **BergeBot never auto-approves or blocks PRs.**
8. Review counts and status are saved to Supabase Postgres.

### 2. Codebase indexing & sync flow (`INDEX_QUEUE`)

- **Full index** runs on `installation.created`, `installation_repositories.added`, or on a repo's first PR. Files are filtered, split into overlapping line windows (`CHUNK_LINES=60`, `CHUNK_OVERLAP_LINES=10`), embedded (`768` dims), and stored in `chunks`.
- **Incremental sync** runs on `push` to the default branch via GitHub's Compare API (`embed-before-delete` so a partial failure never wipes existing vectors), falling back to a full re-index on large/diverged history or partial-index recovery.
- **Deletion cleanup** queues jobs on `installation.deleted` and `installation_repositories.removed` to delete stored chunks and repo metadata cleanly.

```
GitHub Webhook ──▶ Hono (:3000) ──▶ BullMQ (Redis)
                   verify HMAC          │
                   return 200           ├──▶ REVIEW_QUEUE ─▶ diff budget + pgvector RAG ─▶ Gemini + zod ─▶ GitHub COMMENT review
                                        └──▶ INDEX_QUEUE  ─▶ chunk + gemini-embedding-001 ─▶ Supabase (chunks / repos)
```

---

## Tech stack

| Layer | Choice | Why |
|---|---|---|
| Runtime & Language | Bun `1.4+` + TypeScript | Runs TS directly with native `bun test` and strict compiler checks |
| HTTP Server | Hono | Lightweight, typed webhook & health routes on Bun |
| GitHub | `octokit` | Official GitHub App JWT/installation auth, webhooks, Compare & PR Review APIs |
| LLM & Embeddings | Vercel AI SDK (`ai` + `@ai-sdk/google`) | Typed structured output (`gemini-*`) and `gemini-embedding-001` (`768` dims) |
| Validation | `zod` | Validates env config, `.reviewrc.json`, and untrusted LLM JSON output |
| Database & Vectors | Supabase Postgres + `pgvector` (`@supabase/supabase-js`) | Managed Postgres + `match_chunks` RPC with plain SQL migrations (no ORM) |
| Queue | BullMQ + `ioredis` (Redis) | Retries, exponential backoff, rate limiting, and deduplicated job IDs |
| Logging | `pino` (`pino-pretty` in dev) | Structured JSON logs with serialized error truncation |
| Frontend (Phase 5) | Next.js 16 + Tailwind v4 + shadcn/ui | Landing page & RLS dashboard in `web/` |
| Local Webhooks | `smee-client` | Forwards GitHub webhooks to `localhost:3000/webhook` |

### Bun note (Windows / WSL)

In this setup Bun runs on Windows and is invoked from WSL via `~/.local/bin/bun` → `C:\Users\snigd\.bun\bin\bun.exe`. Keep the workspace on the `C:` drive so paths resolve consistently.

---

## Roadmap

| Phase | Goal | Milestones | Status | How you can tell it works |
|---|---|---|---|---|
| **0. Foundations** | Repo, TypeScript, Hono health server + LLM test | — | **Done** | `/health` responds, LLM returns structured JSON |
| **1. Core loop** | Real inline reviews posted on real PRs | **M1–M4** HMAC webhooks, Octokit diffs, Gemini + `zod`, inline `COMMENT` reviews | **Done** | Opening a PR posts inline suggestions + summary |
| **2. Reliability** | Survives traffic, retries, limits, config | **M5–M8** BullMQ + Redis, Supabase (`installations`, `reviews`), `.reviewrc.json`, `pino`, monthly caps, sensitive-path alerts | **Done** | Worker restarts/retries mid-job; logs stay structured |
| **3. Indexing / RAG** | Reviews use cross-file repo context | **M9–M12** 60-line overlapping chunks, `768`-dim `pgvector` (`chunks`, `repos`, `match_chunks`), incremental `push` sync, embed-before-delete, stale/partial tracking, queued uninstall cleanup | **Done** | PR worker logs `Related code selected` and cites repo files |
| **4. Quality & Evals** | Fewer false alarms, measured bug recall | `capture.ts` + `score.ts` built; next: `run.ts` + seeded PR cases, noise filter, M13 AST/hybrid gate if evals show gaps | **In progress** | Eval scorecard compares recall & false positives before/after changes |
| **5. Product** | Public multi-user readiness | BullMQ memory/stream caps, `web/` landing + GitHub-auth RLS dashboard, Gemini paid tier, deploy | **Next** | Anyone installs the App and views reviews in `web/` |

Rules for the build: one milestone at a time, no extra abstractions, no Turborepo, no ORM.

---

## Repo layout

```
BergeBot/
├── server/
│   ├── src/
│   │   ├── index.ts                 Hono entrypoint (:3000)
│   │   ├── worker.ts                BullMQ review + index worker
│   │   ├── env.ts                   Zod-validated env config
│   │   ├── logger.ts                Pino logger + error serializer
│   │   ├── routes/                  /health and /webhook handlers
│   │   ├── github/                  GitHub App webhook wiring, diff filter, patch parser, PR review poster
│   │   ├── queue/                   BullMQ Redis connection, reviewQueue, indexQueue
│   │   ├── review/                  Prompt builder, diff budget, RAG retrieval, Gemini caller, PR handler
│   │   ├── indexing/                Chunker, embedder, incremental planner, repo indexer + tests
│   │   ├── config/                  Default-branch .reviewrc.json loader + cache
│   │   └── db/                      Supabase client + installs, reviews, repos, chunks queries
│   ├── evals/                       Eval capture, scorer, and unit tests (Phase 4)
│   ├── supabase/                    Raw SQL migrations (0001–0006)
│   ├── scripts/                     Local smee webhook proxy helper
│   └── .env.example                 Documented server environment variables
├── web/                             Next.js 16 app (Phase 5 landing + dashboard)
├── docs/                            Architecture & RAG notes
├── .github/CODEOWNERS               Review protection for sensitive server/config paths
├── .reviewrc.json                   BergeBot's own review rules (dogfooding)
└── README.md
```

---

## Local setup

### 1. Prerequisites

- **Bun 1.4+**
- **Redis** running locally on port `6379` (matching `RedisPort=6379` in `server/.env`)
- **Supabase** project with the `vector` extension enabled and migrations in `server/supabase/` (`0001_init.sql` through `0006_repos_stale_partial.sql`) applied in order
- **GitHub App** with a downloaded `.pem` private key and webhook secret
- **Google Gemini API key** from Google AI Studio

### 2. Install dependencies

```bash
cd server
bun install
```

### 3. Environment variables

Copy `server/.env.example` to `server/.env` and save your GitHub App private key as `server/private-key.pem` (both are gitignored — never commit secrets).

Required variables in `server/.env`:

- `GITHUB_APP_ID`, `GITHUB_PRIVATE_KEY_PATH=./private-key.pem`, `GITHUB_WEBHOOK_SECRET`
- `GOOGLE_GENERATIVE_AI_API_KEY`, `GEMINI_MODEL`
- `SUPABASE_URL`, `SUPABASE_SECRET_KEY`
- `WEBHOOK_PROXY_URL` (your `https://smee.io/...` channel URL for local forwarding)

Optional tuning defaults (diff budgets, `REVIEWS_PER_MINUTE`, `CHUNK_LINES`, `RETRIEVAL_ENABLED`, etc.) are documented in `server/.env.example`.

### 4. Run locally

Start these in three terminals inside `server/`:

```bash
# Terminal 1 — HTTP webhook server (:3000)
bun run dev

# Terminal 2 — BullMQ review & indexing worker
bun run worker

# Terminal 3 — Forward GitHub webhooks via smee.io
bun run smee
```

Verify the server is up:

```bash
curl http://localhost:3000/health
```

### 5. Typecheck & unit tests

```bash
cd server
bun run typecheck
bun test
```

### 6. GitHub App settings

- **Webhook URL:** your smee.io URL (local dev) or deployed `/webhook` URL
- **Webhook secret:** same value as `GITHUB_WEBHOOK_SECRET`
- **Repository permissions:** **Pull requests: Read & write**, **Contents: Read-only**, **Metadata: Read-only**
- **Subscribe to events:** **Pull request**, **Push**, **Installation repositories** (plus app installation events)

---

## Per-repo configuration (`.reviewrc.json`)

Repositories can customize review noise filtering via a `.reviewrc.json` file on the default branch (see [`.reviewrc.json`](.reviewrc.json) in this repo):

- `ignorePaths`: glob patterns excluded from review (security-sensitive files like `.env*`, `.pem`, `.key`, and lockfiles remain ignored regardless of repo config)
- `extraSensitivePaths`: extra paths that trigger a manual-review warning banner
- `limitComment`: whether to post a notice when monthly quota is reached

---

## Security rules (non-negotiable)

- Verify `x-hub-signature-256` on the **raw** body for every webhook. Never parse first.
- Compare signatures with a timing-safe function.
- Minimum GitHub permissions. Never log tokens, private keys, or raw secrets.
- Treat PR code, titles, paths, and `@mention`s as untrusted input — prompt injection lives there.
- Give the LLM no tools that can execute commands or touch the network.
- Server uses the Supabase **secret key** (`SUPABASE_SECRET_KEY`); the dashboard uses the anon/publishable key + RLS.
- Each installation's data is isolated, and uninstall/repo-removal webhooks queue cleanup of stored chunks.
- Enforce per-installation caps before public multi-user launch.

---

## Notes and decisions

- **Bun over Node** for development speed and a zero-config TypeScript runner.
- **No ORM.** Raw SQL migrations in `server/supabase/` and typed `supabase-js` calls.
- **No Turborepo.** Two apps (`server`, `web`) do not need a monorepo tool.
- **No auto-approve.** BergeBot only ever posts `COMMENT` reviews.
- **Measure before tuning.** Eval cases (`server/evals/`) come before noise filters and AST/hybrid retrieval upgrades.

## Reference

[AdarshVMore/AI-Code-Reviewer](https://github.com/AdarshVMore/AI-Code-Reviewer) (ReviewPilot, MIT) — Express + Next.js. Studied for `.reviewrc.json`, example review output, and deployment shape. No code is copied. Codebase RAG (Phase 3) and automated review-quality evals (Phase 4) are built from scratch here.

## Docs

- [`docs/RAG Explanations.md`](docs/RAG%20Explanations.md) — walkthrough of chunking, embeddings, and retrieval.
- [`docs/explainer-bn.md`](docs/explainer-bn.md) — the original Bengali walkthrough of the whole system.
