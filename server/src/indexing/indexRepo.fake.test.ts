// Fake-flow test for indexRepo (no real GitHub / Gemini / Supabase needed).
// Eta M10 er pura pipeline check kore: ignore rules, binary skip, commit swap,
// failure cleanup. Chalate: bun test src/indexing/indexRepo.fake.test.ts
import { test, expect, mock } from "bun:test";

// ---- mutable fakes ----
const events: string[] = [];
const inserted: { path: string; commit_sha: string }[][] = [];
let repoRow: { index_status: string; indexed_sha: string | null } | null = null;
// "unknown" rakha hoyeche jate TS control-flow narrow na kore: value gulo
// indexRepo er vitor (mock er vitore) set hoy, tai TS seta dekhte pare na.
const state: { ready: unknown; failed: unknown } = { ready: null, failed: null };
let failEmbed = false;

const noop = () => {};
const logChild = { info: noop, warn: noop, error: noop, debug: noop };

mock.module("../logger", () => ({ log: { child: () => logChild, ...logChild } }));
mock.module("../db/reviews", () => ({ ensureInstallation: async () => {} }));
mock.module("../db/repos", () => ({
  getRepoIndexState: async () => repoRow,
  markIndexing: async () => events.push("markIndexing"),
  markReady: async (_id: number, sha: string, count: number) => {
    state.ready = { sha, count };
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
    },
    git: {
      getTree: async () => ({ data: { truncated: false, tree } }),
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

  await indexRepo(octokit, job);

  expect(inserted.flat().map((r) => r.path)).toEqual(["src/a.ts"]);
  expect(events).toEqual(["markIndexing", "deleteAt:newsha", "insert:1", "deleteNot:newsha", "markReady"]);
  expect(state.ready).toEqual({ sha: "newsha", count: 1 });
  expect(state.failed).toBeNull();
});

test("skips when the same commit is already indexed", async () => {
  events.length = 0;
  inserted.length = 0;
  state.ready = null;
  repoRow = { index_status: "ready", indexed_sha: "newsha" };

  await indexRepo(octokit, job);

  expect(events).toEqual([]);
  expect(inserted.length).toBe(0);
});

test("on failure: cleans partial chunks, keeps old index, marks failed", async () => {
  events.length = 0;
  state.ready = state.failed = null;
  repoRow = { index_status: "ready", indexed_sha: "oldsha" };
  failEmbed = true;

  await expect(indexRepo(octokit, job)).rejects.toThrow("embed quota exceeded");

  expect(events).toEqual(["markIndexing", "deleteAt:newsha", "deleteAt:newsha", "markFailed"]);
  expect(events).not.toContain("deleteNot:newsha");
  expect(state.ready).toBeNull();
  expect(state.failed).toBe("embed quota exceeded");
});
