// -----------------------------------------------------------------------------
// WHAT THIS TEST FILE DOES (tests: evals/score.ts)
// -----------------------------------------------------------------------------
// Tests the Phase 4 eval grading logic (pure functions — no LLM/GitHub/DB):
//   - Matches findings by file, lineRange, keyword (case-insensitive), minSeverity
//   - Fails noisy reviews when findings exceed maxFindings
//   - Prevents 1 finding from counting twice for 2 separate expected bugs
//   - Flags false positives on clean PRs & verifies bugRecall / false-positive math
//
// Why needed: We use evals/ to judge prompt & noise-filter changes; testing the
// grader ensures our AI benchmark numbers never lie.
// Run: bun test evals/score.test.ts
// -----------------------------------------------------------------------------
import { test, expect } from "bun:test";
import { scoreReview, summarizeScores, type ExpectedCase } from "./score";
import type { Finding, Review } from "../src/review/schema";

// Helper to build a fake finding with sensible defaults so tests stay short and readable
function makeFinding(overrides: Partial<Finding> = {}): Finding {
  return {
    file: "src/auth.ts",
    line: 12,
    severity: "high",
    title: "Possible null dereference",
    explanation: "session can be undefined before reading userId",
    suggestion: "Guard with if (!session) return null",
    suggestedCode: "if (!session) return null;",
    ...overrides,
  };
}

const bugCase: ExpectedCase = {
  shouldCatch: [
    {
      file: "src/auth.ts",
      lineRange: [10, 14],
      mustMentionAny: ["undefined", "null"],
      minSeverity: "medium",
    },
  ],
  maxFindings: 2,
};

test("passes when bug matches file, lineRange, keyword (case-insensitive), and minSeverity", () => {
  const review: Review = {
    summary: "Checks auth",
    findings: [makeFinding({ title: "UNDEFINED session", explanation: "crashes", suggestion: "" })],
  };

  const result = scoreReview(review, bugCase);
  expect(result.passed).toBe(true);
  expect(result.caught).toBe(1);
  expect(result.missed).toEqual([]);
  expect(result.tooManyFindings).toBe(false);
});

test("misses when severity is below minSeverity, line is outside lineRange, or keyword missing", () => {
  // Severity too low ("low" < "medium")
  const lowSev: Review = { summary: "s", findings: [makeFinding({ severity: "low" })] };
  expect(scoreReview(lowSev, bugCase).passed).toBe(false);

  // Line outside [10, 14]
  const wrongLine: Review = { summary: "s", findings: [makeFinding({ line: 25 })] };
  expect(scoreReview(wrongLine, bugCase).passed).toBe(false);

  // None of mustMentionAny words appear
  const wrongTopic: Review = {
    summary: "s",
    findings: [makeFinding({ title: "Style", explanation: "Rename var", suggestion: "" })],
  };
  expect(scoreReview(wrongTopic, bugCase).passed).toBe(false);
});

test("fails when total findings exceed maxFindings even if the bug was caught", () => {
  const noisy: Review = {
    summary: "s",
    findings: [
      makeFinding(),
      makeFinding({ line: 20 }),
      makeFinding({ line: 30 }),
    ],
  };

  const result = scoreReview(noisy, bugCase);
  expect(result.caught).toBe(1);
  expect(result.tooManyFindings).toBe(true);
  expect(result.passed).toBe(false);
});

test("one finding cannot satisfy two separate expected bugs", () => {
  const twoExpected: ExpectedCase = {
    shouldCatch: [
      { file: "src/auth.ts", lineRange: [10, 14], mustMentionAny: ["null"], minSeverity: "medium" },
      { file: "src/auth.ts", lineRange: [10, 14], mustMentionAny: ["session"], minSeverity: "medium" },
    ],
    maxFindings: 3,
  };

  const oneFinding: Review = { summary: "s", findings: [makeFinding()] };
  const result = scoreReview(oneFinding, twoExpected);

  expect(result.caught).toBe(1);
  expect(result.missed.length).toBe(1);
  expect(result.passed).toBe(false);
});

test("clean PR trap passes with 0 findings and flags falsePositiveOnClean when noisy", () => {
  const cleanCase: ExpectedCase = { shouldCatch: [], maxFindings: 0 };

  const silent = scoreReview({ summary: "Clean", findings: [] }, cleanCase);
  expect(silent.passed).toBe(true);
  expect(silent.isCleanCase).toBe(true);
  expect(silent.falsePositiveOnClean).toBe(false);

  const noisy = scoreReview({ summary: "Nit", findings: [makeFinding()] }, cleanCase);
  expect(noisy.passed).toBe(false);
  expect(noisy.isCleanCase).toBe(true);
  expect(noisy.falsePositiveOnClean).toBe(true);
});

test("summarizeScores computes bugRecall and cleanFalsePositiveRate", () => {
  const cleanCase: ExpectedCase = { shouldCatch: [], maxFindings: 0 };

  const s1 = scoreReview({ summary: "ok", findings: [makeFinding()] }, bugCase); // 1/1 bug caught
  const s2 = scoreReview({ summary: "miss", findings: [] }, bugCase); // 0/1 bug caught
  const s3 = scoreReview({ summary: "clean", findings: [] }, cleanCase); // clean ok
  const s4 = scoreReview({ summary: "noisy", findings: [makeFinding()] }, cleanCase); // clean false positive

  const summary = summarizeScores([s1, s2, s3, s4]);
  expect(summary).toEqual({
    totalCases: 4,
    passedCases: 2,
    totalBugs: 2,
    caughtBugs: 1,
    bugRecall: 0.5,
    cleanCases: 2,
    cleanFalsePositives: 1,
    cleanFalsePositiveRate: 0.5,
  });
});
