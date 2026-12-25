// -----------------------------------------------------------------------------
// WHAT THIS TEST FILE DOES (tests: src/indexing/chunk.ts)
// -----------------------------------------------------------------------------
// Tests splitting code files into overlapping 60-line chunks:
//   - Correct 1-based line ranges with overlap (1-60, 51-110, 101-150)
//   - Empty/whitespace files skipped, short files kept as 1 chunk
//   - Character-limit splits, minified 1-line slicing, Windows CRLF endings
//   - Infinite-loop guard when overlap >= chunk lines
//
// Why needed: An off-by-one or infinite-loop bug here either freezes the
// worker or sends empty/wrong-line chunks to Gemini embeddings.
// Run: bun test src/indexing/chunk.test.ts
// -----------------------------------------------------------------------------
import { test, expect } from "bun:test";
import { chunkText } from "./chunk";

// Helper: n line er ekta fake file banai. Prottek line "line1", "line2" ... ebong
// width porjonto "x" diye bhora. Example: make(3) -> "line1xxxxx\nline2xxxxx\nline3xxxxx"
const make = (n: number, width = 10) =>
  Array.from({ length: n }, (_, i) => `line${i + 1}`.padEnd(width, "x")).join("\n");

// Helper: chunk gulo ke "start-end" string e bodlai, jate expect() easily compare korte pare.
// Example: [{startLine:1,endLine:60}, ...] -> ["1-60", ...]
const ranges = (text: string, o: Parameters<typeof chunkText>[1]) =>
  chunkText(text, o).map((c) => `${c.startLine}-${c.endLine}`);

// 150 line, 60 line per chunk, 10 line overlap:
// chunk 1 = 1-60, chunk 2 = 51-110 (10 line overlap), chunk 3 = 101-150
test("150 lines with overlap 10 -> 1-60, 51-110, 101-150", () => {
  expect(ranges(make(150), { lines: 60, overlap: 10, maxChars: 100_000 })).toEqual([
    "1-60",
    "51-110",
    "101-150",
  ]);
});

// Chhoto file (5 line) ek chunk ei dhuke jabe
test("short file -> one chunk covering the file", () => {
  expect(ranges(make(5), { lines: 60, overlap: 10, maxChars: 100_000 })).toEqual(["1-5"]);
});

// Faka / shudhu space file -> kono chunk na (embedding call o hobe na)
test("empty or whitespace-only file -> no chunks", () => {
  expect(chunkText("", { lines: 60, overlap: 10, maxChars: 100 })).toEqual([]);
  expect(chunkText("\n\n   \n", { lines: 60, overlap: 10, maxChars: 100 })).toEqual([]);
});

// Line limit na, character limit age hit korle: 100-char line, maxChars 250 -> 2 line per chunk
test("char limit splits early: 100-char lines, maxChars 250 -> 2 lines per chunk", () => {
  expect(ranges(make(6, 100), { lines: 60, overlap: 0, maxChars: 250 })).toEqual([
    "1-2",
    "3-4",
    "5-6",
  ]);
});

// Ekta line maxChars er cheye boro (minified code) -> kete dei, bad dei na
test("a single line longer than maxChars is cut, not dropped", () => {
  const [c] = chunkText("x".repeat(500), { lines: 60, overlap: 0, maxChars: 100 });
  expect(c!.content.length).toBe(100);
});

// Overlap window er cheye boro hole-o infinite loop hobe na (start shobsomoy egiye jay)
test("overlap bigger than the window still moves forward (no infinite loop)", () => {
  const r = ranges(make(10), { lines: 3, overlap: 5, maxChars: 100_000 });
  expect(r[0]).toBe("1-3");
  expect(r.length).toBeLessThan(20);
  expect(r[r.length - 1]!.endsWith("-10")).toBe(true);
});

// Windows line ending (\r\n) ar trailing newline thik moto handle hoy
test("CRLF line endings and trailing newline give correct line numbers", () => {
  const r = chunkText("a\r\nb\r\nc\r\n", { lines: 60, overlap: 0, maxChars: 100 });
  expect(r).toEqual([{ startLine: 1, endLine: 3, content: "a\nb\nc" }]);
});
