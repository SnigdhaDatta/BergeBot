// -----------------------------------------------------------------------------
// WHAT THIS TEST FILE DOES (tests: src/review/filter.ts)
// -----------------------------------------------------------------------------
// Offline unit tests for the Phase 4b Noise Filter (no LLM, GitHub, or DB):
//   1. Drops "low" nitpicks while keeping medium/high/critical bugs
//   2. Drops duplicate/extra semicolon false alarms in JS/TS files (even if "critical")
//   3. Keeps semicolon bugs in non-JS/TS files (like .sql migrations)
//   4. Drops pure formatting/lint nits (unused import, missing jsdoc, whitespace)
//   5. Sorts highest severity first before deduplicating repeats and capping at 5
//
// Why needed: One small regex or sort typo in filter.ts can silently hide real bugs
// or let nitpicks slip through — these run in milliseconds without burning Gemini quota.
// Run: bun test src/review/filter.test.ts
// -----------------------------------------------------------------------------

import { test, expect } from "bun:test";
import { filterFindings } from "./filter";
import type { Finding } from "./schema";

// Helper that builds a fake valid bug finding so each test only changes what it cares about
function makeFinding(overrides: Partial<Finding> = {}): Finding {
  return {
    file: "src/routes/user.ts",
    line: 5,
    severity: "high",
    title: "Unsafe property access on null user",
    explanation: "user can be null before reading profile.email",
    suggestion: "Check if (!user) return null",
    suggestedCode: "if (!user) return null;",
    ...overrides,
  };
}

test("drops low severity findings and sorts critical above medium", () => {
  const result = filterFindings([
    makeFinding({ severity: "low", title: "Minor naming improvement" }),
    makeFinding({ severity: "medium", line: 8, title: "Possible null dereference" }),
    makeFinding({ severity: "critical", line: 12, title: "SQL injection vulnerability" }),
  ]);

  expect(result.length).toBe(2);
  expect(result[0]?.severity).toBe("critical");
  expect(result[1]?.severity).toBe("medium");
});

test("drops duplicate semicolon false alarms in JS/TS even if Gemini rated them critical", () => {
  const result = filterFindings([
    makeFinding({
      file: "server/scripts/test-llm.ts",
      line: 2,
      severity: "critical",
      title: "Fix duplicate semicolon",
      explanation: "Line 2 has an extra semicolon at the end of the import.",
    }),
  ]);

  expect(result).toEqual([]);
});

test("keeps semicolon errors in non-JS/TS files like .sql", () => {
  const result = filterFindings([
    makeFinding({
      file: "supabase/0001_init.sql",
      line: 10,
      severity: "high",
      title: "Unexpected duplicate semicolon breaks migration",
      explanation: "Extra semicolon splits the statement improperly.",
    }),
  ]);

  expect(result.length).toBe(1);
});

test("drops pure cosmetic lint nits like unused imports and missing jsdoc", () => {
  const result = filterFindings([
    makeFinding({
      severity: "medium",
      title: "Unused import in module",
      explanation: "Remove unused import foo",
    }),
    makeFinding({
      severity: "medium",
      title: "Missing JSDoc comment",
      explanation: "Add docstring to exported fn",
    }),
  ]);

  expect(result).toEqual([]);
});

test("deduplicates repeat findings on nearby lines and keeps critical bug before capping at 5", () => {
  const findings: Finding[] = [
    makeFinding({ line: 10, severity: "medium", title: "Same bug" }),
    makeFinding({ line: 11, severity: "high", title: "Same bug!" }), // same title within 2 lines
    makeFinding({ line: 20, severity: "medium", title: "Bug 2" }),
    makeFinding({ line: 30, severity: "medium", title: "Bug 3" }),
    makeFinding({ line: 40, severity: "medium", title: "Bug 4" }),
    makeFinding({ line: 50, severity: "medium", title: "Bug 5" }),
    makeFinding({ line: 60, severity: "critical", title: "Critical bug at end" }),
  ];

  const result = filterFindings(findings, 5);
  expect(result.length).toBe(5);
  expect(result[0]?.title).toBe("Critical bug at end");
  expect(result[1]?.severity).toBe("high");
  expect(result.filter((f) => f.title.startsWith("Same bug")).length).toBe(1);
});
