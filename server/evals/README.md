# Evals (`server/evals/`)

Evals are automated benchmarks that measure two things every time we change prompts, retrieval, or noise filters:

1. **Bug Recall** — how many real bugs BergeBot catches.
2. **Clean-PR False Positives** — how often BergeBot complains on PRs that have zero real bugs.

---

## Folder structure

```
server/evals/
├── capture.ts                  Fetches a real GitHub PR and writes input.json + starter expected.json
├── score.ts                    Grades a Review against expected.json (scoreReview, summarizeScores)
├── score.test.ts               Unit tests for the grading logic (bun test evals/score.test.ts)
├── README.md                   This guide
└── cases/                      Frozen PR snapshots (ignored by BergeBot via .reviewrc.json)
    └── <case-name>/
        ├── input.json          The "question" (PR title, budgeted diffs, RAG relatedCode)
        └── expected.json       The "answer key" (what bugs should or shouldn't be caught)
```

---

## What defines what

### 1. `input.json` (generated automatically — "the question")

Created by `capture.ts` using the exact same pipeline as live PR reviews:

- `title` — the pull request title.
- `files` — changed PR files after `.reviewrc.json` / immutable ignore filters and `fitToBudget`.
- `relatedCode` — related repository chunks returned by `findRelatedCode` (`[]` if the repo is not indexed yet).

Because `input.json` is a frozen snapshot on disk, re-running evals gives repeatable comparisons without hitting GitHub or changing diffs.

### 2. `expected.json` (your ground truth — "the answer key")

`capture.ts` always writes a blank starter template:

```json
{
  "shouldCatch": [],
  "maxFindings": 0
}
```

It writes this template because `capture.ts` cannot tell whether a PR is supposed to be clean or contain bugs — **you define the answer key**:

#### Option A: Clean PR (no real bugs)
Leave `expected.json` as `{ "shouldCatch": [], "maxFindings": 0 }`.

- `shouldCatch: []` tells `scoreReview` this is a clean PR (`isCleanCase: true`).
- `maxFindings: 0` requires BergeBot to return **zero findings**.
- If BergeBot flags a style nit or false alarm (for example, flagging `;;` as a `"syntax error"`), `scoreReview` marks `falsePositiveOnClean: true` and `passed: false`.

#### Option B: Buggy PR (bugs BergeBot must catch)
Edit `expected.json` to list every expected bug in `shouldCatch` and set `maxFindings`:

```json
{
  "shouldCatch": [
    {
      "file": "server/src/auth.ts",
      "lineRange": [10, 14],
      "mustMentionAny": ["undefined", "null"],
      "minSeverity": "medium"
    }
  ],
  "maxFindings": 2
}
```

#### Field reference (`ExpectedCase` & `ExpectedCatch` in `score.ts`)

| Field | Type | Meaning |
|---|---|---|
| `shouldCatch` | `ExpectedCatch[]` | List of real bugs BergeBot must find (`[]` = clean PR). |
| `maxFindings` | `number` | Maximum total findings allowed before the review fails as too noisy. |
| `file` | `string` | Exact file path matching `finding.file` (e.g. `"server/src/auth.ts"`). |
| `lineRange` | `[number, number]` | Inclusive `[startLine, endLine]` wiggle room around where the bug lives. |
| `mustMentionAny` | `string[]` | Case-insensitive keywords; at least one must appear in `title`, `explanation`, or `suggestion` (if `[]`, keyword matching is skipped). |
| `minSeverity` | `"low" \| "medium" \| "high" \| "critical"` | Minimum severity required (`low < medium < high < critical`). |

---

## How `score.ts` grades a review

For each test case, `scoreReview(review, expected)` checks:

1. **Each `ExpectedCatch` matches a distinct finding** (`file` matches, `line` is within `lineRange`, `severity >= minSeverity`, and `mustMentionAny` matches if non-empty).
   - One finding **cannot** satisfy two separate entries in `shouldCatch`.
2. **No noise overload**: `review.findings.length <= expected.maxFindings` (`tooManyFindings === false`).
3. **Pass rule**: `passed = missed.length === 0 && !tooManyFindings`.

Across all cases, `summarizeScores(scores)` reports:

- `bugRecall` = `caughtBugs / totalBugs` (`1` if `totalBugs === 0`)
- `cleanFalsePositiveRate` = `cleanFalsePositives / cleanCases` (`0` if `cleanCases === 0`)
- `passedCases / totalCases`

---

## Commands (run from `server/`)

Capture a PR snapshot into `server/evals/cases/<case-name>/`:

```bash
bun run evals/capture.ts <owner/repo> <prNumber> [case-name]

# Example (defaults folder name to pr-18 if [case-name] is omitted):
bun run evals/capture.ts SnigdhaDatta/BergeBot 18 clean-double-semicolon
```

Run the eval benchmark suite against all saved cases:

```bash
bun run evals/run.ts -v
bun run evals/run.ts clean-double-semicolon -v   # run a single case
```

Run unit tests for the grading logic:

```bash
bun test evals/score.test.ts
```

> **Note:** `server/evals/cases/**` is listed in `ignorePaths` in [`.reviewrc.json`](../../.reviewrc.json), so committing buggy `input.json` snippets will not trigger BergeBot noise warnings on future PRs.

---

## Eval Scorecard History

| Date | Change Tested | Cases Passed | Bug Recall | Clean-PR False Positives | Key Notes |
|---|---|---|---|---|---|
| 2026-12-27 | Single-case check (`clean-double-semicolon`) after initial language-spec prompt rule | `1/1` | `0/0` | `0/1 (0.0%)` | Passed on single run, no bug cases added yet |
| 2026-12-29 | Baseline across `11` starter cases (`8` bugs + `3` clean PRs) | `8/11` | `6/8 (75.0%)` | `1/3 (33.3%)` | Missed `bug-auth-idor`; `bug-missing-sig-bypass` rated `medium` (expected `high`); `clean-double-semicolon` flaked as `[critical]` |
| 2026-12-29 | `SYSTEM_PROMPT` IDOR/fail-closed rules + `;;` negative example (`src/review/prompt.ts`) | `10/11` | `8/8 (100.0%)` | `1/3 (33.3%)` | Caught `bug-auth-idor` (`critical`) & `bug-missing-sig-bypass` (`high`); `clean-double-semicolon` still rephrased to `[medium] Fix duplicate semicolon` → motivates Phase 4b Noise Filter |
| 2026-12-29 | Phase 4b Noise Filter (`src/review/filter.ts`) + `temperature: 0` (`review.ts`) + static-types rule (`prompt.ts`) | `11/11` | `8/8 (100.0%)` | `0/3 (0.0%)` | Dropped `;;` noise deterministically and stabilized `clean-safe-guard` (`1.0` ROC corner) |
