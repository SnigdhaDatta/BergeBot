// -----------------------------------------------------------------------------
// WHAT THIS TEST FILE DOES (tests: src/indexing/indexRepo.ts)
// -----------------------------------------------------------------------------
// End-to-end fake-flow tests for the full indexing pipeline using in-memory mocks
// (no real GitHub, Gemini, or Supabase calls — runs offline in <1s):
//   - Full index ignores secrets/lockfiles/docs and swaps commits safely
//   - Skips when commit is already "ready"
//   - Incremental update embeds BEFORE deleting old paths (crash-safe on Gemini 429)
//   - Diverged history falls back to full index; truncated tree sets index_partial
//
// Why needed: Proves all indexing helpers wire together in the exact safe order
// and survive mid-job failures without corrupting existing RAG chunks.
// Run: bun test src/indexing/indexRepo.fake.test.ts
// -----------------------------------------------------------------------------
import { test, expect, mock } from "bun:test";

// ---- mutable fakes ----
const events: string[] = [];
const inserted: { path: string; commit_sha: string }[][] = [];
let repoRow: {
  index_status: string;
  indexed_sha: string | null;
  index_started_at: string | null;
  index_partial: boolean;
} | null = null;
// "unknown" rakha hoyeche jate TS control-flow narrow na kore: value gulo
// indexRepo er vitor (mock er vitore) set hoy, tai TS seta dekhte pare na.
const state: { ready: unknown; failed: unknown } = { ready: null, failed: null };
let failEmbed = false;
let existingChunkCount = 5;
let treeTruncated = false;
let compareResult: {
  status: string;
  files: { filename: string; status: string; sha?: string | null; previous_filename?: string }[];
} = { status: "diverged", files: [] };

const noop = () => {};
const logChild = { info: noop, warn: noop, error: noop, debug: noop };

mock.module("../logger", () => ({ log: { child: () => logChild, ...logChild } }));
mock.module("../db/reviews", () => ({ ensureInstallation: async () => {} }));
mock.module("../db/repos", () => ({
  getRepoIndexState: async () => repoRow,
  markIndexing: async () => events.push("markIndexing"),
  markReady: async (_id: number, sha: string, count: number, partial = false) => {
    state.ready = { sha, count, partial };
    events.push("markReady");
  },
  markFailed: async (_id: number, msg: string) => {
    state.failed = msg;
    events.push("markFailed");
  },
}));
mock.module("../db/chunks", () => ({
  insertChunks: async (rows: { path: string; commit_sha: string }[]) => {
    inserted.push(rows);
    events.push(`insert:${rows.length}`);
  },
  deleteChunksAtCommit: async (_id: number, sha: string) => events.push(`deleteAt:${sha}`),
  deleteChunksNotAtCommit: async (_id: number, sha: string) => events.push(`deleteNot:${sha}`),
  deleteChunksForPaths: async (_id: number, paths: string[]) => events.push(`deletePaths:${paths.join(",")}`),
  countChunksForRepo: async () => existingChunkCount,
}));
mock.module("../config/repoConfig", () => ({
  loadRepoConfig: async () => ({ ignorePaths: ["docs/**"], extraSensitivePaths: [], limitComment: true }),
  matchesAnyGlob: (file: string, patterns: string[]) =>
    patterns.some((p) => p.endsWith("/**") && file.startsWith(p.slice(0, -2))),
}));
mock.module("./embed", () => ({
  embedDocuments: async (texts: string[]) => {
    if (failEmbed) throw new Error("embed quota exceeded");
    return texts.map(() => new Array(768).fill(0.01));
  },
}));

const { indexRepo } = await import("./indexRepo");

// ---- fake GitHub ----
const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");
const blobs: Record<string, string> = {
  a: "export function a() {\n  return 1;\n}\n",
  b: "export function b() {\n  return 2;\n}\n",
  d: "# docs\n",
  l: "lockfile\n",
  p: "not really a png",
  e: "   \n\n",
};
const tree = [
  { path: "src/a.ts", type: "blob", sha: "a", size: 30 },
  { path: "docs/x.md", type: "blob", sha: "d", size: 7 },
  { path: "package-lock.json", type: "blob", sha: "l", size: 9 },
  { path: "big.js", type: "blob", sha: "big", size: 200_000 },
  { path: "logo.png", type: "blob", sha: "p", size: 16 },
  { path: "empty.txt", type: "blob", sha: "e", size: 6 },
  { path: "src", type: "tree", sha: "t" },
];
const octokit = {
  rest: {
    repos: {
      get: async () => ({ data: { default_branch: "main" } }),
      getBranch: async () => ({ data: { commit: { sha: "newsha", commit: { tree: { sha: "tree1" } } } } }),
      compareCommitsWithBasehead: async () => ({ data: compareResult }),
    },
    git: {
      getTree: async () => ({ data: { truncated: treeTruncated, tree } }),
      getBlob: async ({ file_sha }: { file_sha: string }) => ({ data: { content: b64(blobs[file_sha] ?? "") } }),
    },
  },
} as never;

const job = { installationId: 1, repoId: 123, owner: "o", repo: "r" };

test("indexes only allowed files, then swaps commits", async () => {
  events.length = 0;
  inserted.length = 0;
  repoRow = null;
  state.ready = state.failed = null;
  failEmbed = false;
  treeTruncated = false;

  await indexRepo(octokit, job);

  expect(inserted.flat().map((r) => r.path)).toEqual(["src/a.ts"]);
  expect(events).toEqual(["markIndexing", "deleteAt:newsha", "insert:1", "deleteNot:newsha", "markReady"]);
  expect(state.ready).toEqual({ sha: "newsha", count: 1, partial: false });
  expect(state.failed).toBeNull();
});

test("skips when the same commit is already indexed", async () => {
  events.length = 0;
  inserted.length = 0;
  state.ready = null;
  repoRow = { index_status: "ready", indexed_sha: "newsha", index_started_at: null, index_partial: false };

  await indexRepo(octokit, job);

  expect(events).toEqual([]);
  expect(inserted.length).toBe(0);
});

test("incremental update: embeds first, deletes changed/removed paths, preserves untouched files", async () => {
  events.length = 0;
  inserted.length = 0;
  state.ready = state.failed = null;
  failEmbed = false;
  existingChunkCount = 12;
  repoRow = { index_status: "ready", indexed_sha: "oldsha", index_started_at: null, index_partial: false };
  compareResult = {
    status: "ahead",
    files: [
      { filename: "src/b.ts", status: "modified", sha: "b" },
      { filename: "src/old.ts", status: "removed", sha: "x" },
    ],
  };

  await indexRepo(octokit, job);

  expect(inserted.flat().map((r) => r.path)).toEqual(["src/b.ts"]);
  expect(events).toEqual(["markIndexing", "deletePaths:src/b.ts,src/old.ts", "insert:1", "markReady"]);
  expect(state.ready).toEqual({ sha: "newsha", count: 12, partial: false });
});

test("incremental failure: deletes nothing from old chunks, marks failed", async () => {
  events.length = 0;
  state.ready = state.failed = null;
  failEmbed = true;
  repoRow = { index_status: "ready", indexed_sha: "oldsha", index_started_at: null, index_partial: false };
  compareResult = {
    status: "ahead",
    files: [{ filename: "src/b.ts", status: "modified", sha: "b" }],
  };

  await expect(indexRepo(octokit, job)).rejects.toThrow("embed quota exceeded");

  // Crucial check: deleteChunksForPaths never ran because embedDocuments threw first!
  expect(events).toEqual(["markIndexing", "deleteAt:newsha", "markFailed"]);
  expect(state.ready).toBeNull();
  expect(state.failed).toBe("embed quota exceeded");
});

test("full fallback on diverged history: cleans partial chunks on failure, keeps old index", async () => {
  events.length = 0;
  state.ready = state.failed = null;
  repoRow = { index_status: "ready", indexed_sha: "oldsha", index_started_at: null, index_partial: false };
  compareResult = { status: "diverged", files: [] };
  failEmbed = true;

  await expect(indexRepo(octokit, job)).rejects.toThrow("embed quota exceeded");

  expect(events).toEqual(["markIndexing", "deleteAt:newsha", "deleteAt:newsha", "markFailed"]);
  expect(events).not.toContain("deleteNot:newsha");
  expect(state.ready).toBeNull();
  expect(state.failed).toBe("embed quota exceeded");
});

test("marks index_partial = true when GitHub truncates the tree", async () => {
  events.length = 0;
  inserted.length = 0;
  repoRow = null;
  state.ready = state.failed = null;
  failEmbed = false;
  treeTruncated = true;

  await indexRepo(octokit, job);

  expect(state.ready).toEqual({ sha: "newsha", count: 1, partial: true });
});
