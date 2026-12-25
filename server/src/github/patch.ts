// -----------------------------------------------------------------------------
// WHAT THIS FILE DOES
// -----------------------------------------------------------------------------
// This file turns a GitHub diff (patch) into a lookup table:
//
//     new-file line number  ->  the code text on that line
//
// Example patch:
//   @@ -10,3 +12,4 @@
//    function a() {}
//   -const old = 1;
//   +const fixed = 2;
//   +const extra = 3;
//
// Example result:
//   Map {
//     12 => "function a() {}",
//     13 => "const fixed = 2;",
//     14 => "const extra = 3;"
//   }
//
// Why we need it (M4):
//   1. The LLM can return a wrong line number. Before posting an inline
//      comment we check "is this line actually in the diff?" with .has().
//      If not, we drop the finding, so GitHub does not reject it with 422.
//   2. When writing the comment we can show the real code of that line
//      using .get(), instead of trusting the LLM's description.
//
// Note: the traversal below is the same idea as addLineNumbers() in
// src/review/prompt.ts. That one produces a formatted string for the prompt;
// this one produces a Map for validation. If you change a rule (for example
// how "\ No newline at end of file" is handled), change both places.
// -----------------------------------------------------------------------------

// Input : the "patch" string from GitHub's pull request files API.
// Output: Map<lineNumber, lineText>, containing only lines that exist in the
//         NEW version of the file.
export function parsePatchLines(patch: string): Map<number, string> {
  const lines = new Map<number, string>();

  // The line number we are currently on in the NEW file.
  // Example: after reading "@@ -10,3 +12,4 @@" this becomes 12.
  let newLine = 0;

  for (const raw of patch.split("\n")) {
    // Hunk header: "@@ -10,5 +12,7 @@"
    //   -10,5 = old file starts at line 10, count 5
    //   +12,7 = new file starts at line 12, count 7
    // We only need the new start line (capture group 1).
    // Every hunk resets the counter, because one file can have many hunks.
    // Example: a later "@@ -50,1 +60,2 @@" makes newLine jump to 60.
    const hunk = raw.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) {
      newLine = Number(hunk[1]);
      continue;
    }

    // Skip lines that do NOT exist in the new file:
    //   ""                 = empty string from the trailing newline of the patch
    //   "-..."             = removed line (old file only, no new line number)
    //   "\ No newline..."  = special marker, not a real line
    // Example skipped: "-const old = 1;"
    if (raw === "" || raw.startsWith("-") || raw.startsWith("\\")) continue;

    // Everything else exists in the new file:
    //   "+..." = added line
    //   " ..." = unchanged (context) line
    //
    // raw.slice(1) removes the first character ("+" or " "), so the map stores
    // real code, not diff syntax.
    // Example: "+const fixed = 2;"  -> set(13, "const fixed = 2;")
    // Example: " function a() {}"  -> set(12, "function a() {}")
    lines.set(newLine, raw.slice(1));
    newLine++;
  }

  return lines;
}
