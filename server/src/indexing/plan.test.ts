// -----------------------------------------------------------------------------
// WHAT THIS TEST FILE DOES (tests: src/indexing/plan.ts)
// -----------------------------------------------------------------------------
// Tests the M12 incremental indexing planner (pure logic — no GitHub/DB/Redis):
//   - decideIndexMode: when to skip, run incremental compare, or fall back to full
//   - planCompareChanges: force-push (diverged/behind) & >100-file full fallback,
//     plus sorting added/modified/removed/renamed/ignored files & submodules
//
// Why needed: Missing a rename's old path or failing to fall back on force-push
// leaves ghost/stale chunks in Supabase and poisons future RAG reviews.
// Run: bun test src/indexing/plan.test.ts
// -----------------------------------------------------------------------------
import { test, expect } from "bun:test";
import { decideIndexMode, planCompareChanges } from "./plan";

// Simple fake ignore rule for tests (simulates shouldIgnore + .reviewrc.json ignorePaths)
const isIgnored = (path: string) => path.startsWith("docs/") || path === ".env";

test("decideIndexMode: chooses full, skip, or try_incremental", () => {
  // Never indexed before -> must do full index
  expect(decideIndexMode(null, "head1")).toBe("full");
  expect(decideIndexMode({ index_status: "none", indexed_sha: null }, "head1")).toBe("full");

  // Previous index failed or got stuck -> do full recovery instead of trusting old state
  expect(decideIndexMode({ index_status: "failed", indexed_sha: "old1" }, "head1")).toBe("full");
  expect(decideIndexMode({ index_status: "indexing", indexed_sha: "old1" }, "head1")).toBe("full");

  // Already ready at the exact same commit -> skip (nothing new)
  expect(decideIndexMode({ index_status: "ready", indexed_sha: "head1" }, "head1")).toBe("skip");

  // Ready at an older commit -> safe to ask GitHub Compare API for incremental diff
  expect(decideIndexMode({ index_status: "ready", indexed_sha: "old1" }, "head1")).toBe("try_incremental");
});

test("planCompareChanges: falls back to full on diverged/behind history or too many files", () => {
  // Force-push or rebase rewrote history -> incremental diff is unsafe
  expect(planCompareChanges("diverged", [], isIgnored)).toEqual({
    kind: "full",
    reason: "compare_status_diverged",
  });
  expect(planCompareChanges("behind", [], isIgnored)).toEqual({
    kind: "full",
    reason: "compare_status_behind",
  });

  // More changed files than maxFiles -> fall back to full index
  const twoFiles = [
    { filename: "src/a.ts", status: "modified", sha: "s1" },
    { filename: "src/b.ts", status: "modified", sha: "s2" },
  ];
  expect(planCompareChanges("ahead", twoFiles, isIgnored, 1)).toEqual({
    kind: "full",
    reason: "too_many_files of size 2",
  });
});

test("planCompareChanges: returns noop when no files changed", () => {
  expect(planCompareChanges("identical", [], isIgnored)).toEqual({ kind: "noop" });
});

test("planCompareChanges: handles added, modified, removed, renamed, ignored, and submodules", () => {
  const plan = planCompareChanges(
    "ahead",
    [
      // Modified code file -> delete old chunks + upsert new chunks
      { filename: "src/a.ts", status: "modified", sha: "sha-a" },
      // Added code file -> delete (safe no-op) + upsert new chunks
      { filename: "src/new.ts", status: "added", sha: "sha-new" },
      // Deleted file -> delete old chunks only, do NOT upsert
      { filename: "src/deleted.ts", status: "removed", sha: "sha-del" },
      // Renamed file -> delete BOTH old path and new path, upsert new path
      {
        filename: "src/renamed-new.ts",
        status: "renamed",
        previous_filename: "src/renamed-old.ts",
        sha: "sha-ren",
      },
      // Ignored file -> delete old chunks (in case ignore rule is new), do NOT upsert
      { filename: "docs/guide.md", status: "modified", sha: "sha-doc" },
      // Git submodule (no blob sha) -> do NOT crash or upsert
      { filename: "vendor/sub", status: "modified", sha: null },
    ],
    isIgnored,
  );

  expect(plan).toEqual({
    kind: "incremental",
    deletePaths: [
      "src/a.ts",
      "src/new.ts",
      "src/deleted.ts",
      "src/renamed-new.ts",
      "src/renamed-old.ts",
      "docs/guide.md",
      "vendor/sub",
    ],
    upsertFiles: [
      { path: "src/a.ts", sha: "sha-a" },
      { path: "src/new.ts", sha: "sha-new" },
      { path: "src/renamed-new.ts", sha: "sha-ren" },
    ],
  });
});
