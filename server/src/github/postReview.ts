// -----------------------------------------------------------------------------
// WHAT THIS FILE DOES
// -----------------------------------------------------------------------------
// Ei file LLM er dewa review ta GitHub e post kore. Ei file ei M4 er shesh dhap.
//
// Input : ekta validated Review (summary + findings) ar PR er changed files
// Output: PR e ekta review — upore summary, ar prottek finding er line e inline comment
//
// Example INPUT:
//   review = {
//     summary: "Adds a user lookup helper",
//     findings: [{ file: "src/users.ts", line: 3, severity: "high",
//                  title: "Crashes on missing user", explanation: "...",
//                  suggestion: "...", suggestedCode: "return user?.name" }]
//   }
//   files  = [{ fileName: "src/users.ts", patch: "@@ -1,4 +1,5 @@ ..." }]
//
// Example OUTPUT on the PR:
//   [summary comment]  ### AI review ... Found 1 issue(s) ...
//   [line 3 comment]   **[high] Crashes on missing user** ...
//
// Keno ekta API call e shob: GitHub er "createReview" ek sathe summary + shob inline
// comment post korte pare. 5 ta alada call korle PR e 5 ta notification jay (spam).
// -----------------------------------------------------------------------------

import type { Octokit } from "octokit";
import type { ChangedFile } from "./files";
import type { Finding, Review } from "../review/schema";
import { parsePatchLines } from "./patch";
import { log } from "../logger";

// Markdown code block er shuru/shesh. Example: ```ts ... ```
const FENCE = "```";

// LLM er text e "@name" thakle GitHub oi manush ke notification pathay.
// PR er diff e keu icche kore fake mention likhe spam korte pare, tai "@" er por
// ekta invisible character (zero-width space) boshai — dekhte same, ping hoy na.
// Example: "@snigdha" -> "@snigdha" (majhe invisible char, notification jay na)
function safe(text: string): string {
  return text.replace(/@(?=\w)/g, "@\u200b");
}

// Code block er bhitore ``` thakle markdown block ta bhenge jay, tai bodle dei.
// Example: "a ``` b" -> "a ''' b"
function noFence(text: string): string {
  return text.split(FENCE).join("'''");
}

// Severity ke emoji + label e map kori — comment e ek nojore bojha jay.
// Example: "high" -> { emoji: "🟠", label: "High" }
const SEVERITY: Record<Finding["severity"], { emoji: string; label: string }> = {
  critical: { emoji: "🔴", label: "Critical" },
  high: { emoji: "🟠", label: "High" },
  medium: { emoji: "🟡", label: "Medium" },
  low: { emoji: "⚪", label: "Low" },
};

// GitHub alert box er type severity onujayi. GitHub 5 ta type support kore.
// Example OUTPUT: "> [!WARNING]" -> orange callout box comment e
function alertType(severity: Finding["severity"]): string {
  switch (severity) {
    case "critical":
      return "CAUTION"; // red
    case "high":
      return "WARNING"; // orange
    case "medium":
      return "IMPORTANT"; // purple
    case "low":
      return "NOTE"; // blue
  }
}

// Alert block er bhitore prottek line "> " diye shuru hote hobe, na hole box bhenge jay.
// Example: "line1\nline2" -> "> line1\n> line2"
function quoteBlock(text: string): string {
  return text
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
}

// Table er cell e "|" ba newline thakle table bhenge jay, tai replace kori.
// Example: "a | b\nc" -> "a \| b c"
function tableCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\n/g, " ");
}

// Ekta finding ke ek line e convert kore — "Could not attach to a line" list er jonno.
// Example OUTPUT: "- 🟠 **High** `src/users.ts:3` Crashes on missing user: user.name ..."
function findingLine(f: Finding): string {
  const { emoji, label } = SEVERITY[f.severity];
  return `- ${emoji} **${label}** \`${f.file}:${f.line}\` ${safe(f.title)}: ${safe(f.explanation)}`;
}

type PostReviewArgs = {
  owner: string; // repo owner, example: "SnigdhaDatta"
  repo: string; // repo name, example: "BergeBot"
  prNumber: number; // PR number, example: 42
  headSha: string; // PR er latest commit, na dile comment "outdated" hoye jete pare
  review: Review; // LLM er validated answer
  files: ChangedFile[]; // je file gulo review te pathano hoyeche (diff validation er jonno)
  mentionLogin?: string; // optional: follow-up e ke tag hobe, example: "snigdha"
  // ^ optional keno: bot PR (dependabot[bot]) ba deleted account e tag korar mane nei.
  //   undefined hole mention line tai boshe na. Caller decide kore.
  note?: string; // summary te extra line (jemon: kichu file size limit e bad)
  sensitiveFiles?: string[]; // bot er nijer config/prompt/CI change hole path list
  // ^ Example: ["server/src/env.ts", "server/src/review/prompt.ts"]
  //   Eita thakle comment e ekta WARNING box boshe — owner ke manually dekhte bole.
};

export async function postReview(octokit: Octokit, args: PostReviewArgs) {
  const { owner, repo, prNumber, headSha, review, files, mentionLogin, note, sensitiveFiles } = args;

  // Prottek file er jonno: line number -> oi line er real code text
  // Example: "src/users.ts" -> Map { 1 => "export function findUser(...)", 3 => "return user.name" }
  const linesByFile = new Map<string, Map<number, string>>();
  for (const f of files) {
    linesByFile.set(f.fileName, parsePatchLines(f.patch));
  }

  // GitHub e pathano inline comment gulo ekhane joma hoi
  type InlineComment = { path: string; line: number; side: "RIGHT"; body: string };
  const comments: InlineComment[] = [];

  // Jegulo kono line e bosano gelo na (invalid line), segulo summary te jabe
  const unplaced: Finding[] = [];

  // Jegulo inline e bosano gelo — summary table ei gulo diye banbe
  const placed: Finding[] = [];

  // Je finding er file-i review e jay ni (ignored / lockfile / ignorePaths).
  // LLM oi file dekhe ni, tai finding ta hallucination — kothao dekhabo na.
  let droppedFindings = 0;

  for (const f of review.findings) {
    // File ta LLM e pathano hoy ni? Tobe ei finding ta bad.
    // Example: ignorePaths ["docs/**"] -> "docs/a.md:12" finding ashle drop
    if (!linesByFile.has(f.file)) {
      droppedFindings++;
      continue;
    }

    // LLM je line bolse seta sotti diff er bhitore ache kina?
    // Example: linesByFile.get("src/users.ts")?.get(3) -> "return user.name"
    //          linesByFile.get("src/users.ts")?.get(999) -> undefined (diff e nei)
    const original = linesByFile.get(f.file)?.get(f.line);

    if (original === undefined) {
      // GitHub diff er baire kono line e comment dile 422 error dey, ar
      // pura review fail kore (bhalo comment gulo o hariye jay).
      // Tai ei finding ta inline e na diye summary te rakhi.
      unplaced.push(f);
      continue;
    }

    // Comment er body: GitHub alert box + emoji severity + title + explanation.
    // alert box ta severity onujayi rong bodlay (critical = red, low = blue).
    // Example OUTPUT:
    //   > [!WARNING]
    //   > 🟠 **High — Crashes on missing user**
    //   >
    //   > find() can return undefined, so user.name throws.
    const { emoji, label } = SEVERITY[f.severity];
    let body =
      `> [!${alertType(f.severity)}]\n` +
      quoteBlock(`**${emoji} ${label} — ${safe(f.title)}**`) +
      `\n>\n` +
      quoteBlock(safe(f.explanation));
    if (f.suggestion) body += `\n\n**Suggested fix:** ${safe(f.suggestion)}`;

    if (f.suggestedCode) {
      // "suggestion" block dile GitHub e "Apply suggestion" button dekhay —
      // author ek click e fix commit korte pare. Eta shudhu dekhay na, kaj kore.
      // Example OUTPUT:
      //   ```suggestion
      //   return user?.name
      //   ```
      body += `\n\n${FENCE}suggestion\n${noFence(f.suggestedCode)}\n${FENCE}`;
    }

    // path = kon file, line = kon line, side "RIGHT" = notun file er line (green line).
    // Purono line (red) e comment korte chaile side "LEFT" lagto, kintu amra
    // shudhu notun code e comment kori.
    comments.push({ path: f.file, line: f.line, side: "RIGHT", body });
    placed.push(f);
  }

  // Review er upore-r summary block
  // Example OUTPUT (findings ache):
  //   ### AI review
  //   Adds a user lookup helper.
  //   **Found 2 issue(s)** — 2 commented inline.
  //   | | Location | Issue |
  //   | 🟠 | `src/users.ts:3` | Crashes on missing user |
  let body = `### AI review\n\n${safe(review.summary)}\n\n`;

  // LLM ja diyechilo tar moddhe koyta asol file er — oi gulo-i count
  // Example: findings 4, tar moddhe 1 ta ignored file ("docs/a.md") -> kept 3
  const keptFindings = review.findings.length - droppedFindings;

  if (keptFindings === 0) {
    // Kichu na pele version: green tick + note box, kono mention nei.
    // Example OUTPUT:
    //   > [!NOTE]
    //   > ✅ **No major issues found.** Reviewed 3 file(s) — no bugs, crashes or security problems spotted.
    body +=
      `> [!NOTE]\n` +
      quoteBlock(
        `✅ **No major issues found.** Reviewed ${files.length} file(s) — no bugs, crashes or security problems spotted.`,
      );
  } else {
    body += `**Found ${keptFindings} issue(s)** — ${comments.length} commented inline.\n`;

    // Summary table: file + title, severity emoji diye. Ek nojore pura list.
    // Example row: "| 🟠 | `src/users.ts:3` | Crashes on missing user |"
    if (placed.length > 0) {
      body += `\n| | Location | Issue |\n| :---: | --- | --- |\n`;
      for (const f of placed) {
        body += `| ${SEVERITY[f.severity].emoji} | \`${f.file}:${f.line}\` | ${tableCell(safe(f.title))} |\n`;
      }
    }
  }

  // Sensitive file touch korle warning — bot ke keu nijer prompt/config theke
  // durbol korte na pare, tai human review lagbe. Example OUTPUT:
  //   > [!WARNING]
  //   > ⚠️ **This PR changes sensitive files:** `server/src/env.ts`
  //   > Merging this affects the bot's own configuration. Please review manually.
  if (sensitiveFiles && sensitiveFiles.length > 0) {
    const shown = sensitiveFiles.slice(0, 5).map((f) => `\`${f}\``).join(", ");
    const more = sensitiveFiles.length > 5 ? ` (+${sensitiveFiles.length - 5} more)` : "";
    body +=
      `\n\n> [!WARNING]\n` +
      quoteBlock(
        `⚠️ **This PR changes sensitive files:** ${shown}${more}\nMerging this affects configuration, dependencies or CI. Please review manually.`,
      );
  }

  // Size limit er note (jemon: "Reviewed 38 of 43 files") — summary te italic line.
  // Example OUTPUT: "_Reviewed 38 of 43 files; the rest were over the size limit._"
  if (note) body += `\n\n_${note}_`;

  // Je finding gulo line e bosano gelo na, segulo collapsible list e dei —
  // summary ta clean thake, kintu text hariye na.
  // Example OUTPUT:
  //   <details><summary>Not attached to a line (1)</summary>
  //   - ⚪ **Low** `a.ts:999` Fake line: this line is not in the diff
  //   </details>
  if (unplaced.length > 0) {
    body += `\n<details><summary>Not attached to a line (${unplaced.length})</summary>\n\n${unplaced.map(findingLine).join("\n")}\n\n</details>`;
  }

  // Follow-up mention shobchese sheshe jog kori.
  //
  // 1. safe() er BHITORE na — safe() "@" er por invisible char bosay, tahole
  //    tag ta ar ping korbe na. Amra icche korei ping korchi, tai eta alada.
  // 2. mentionLogin na thakle (bot PR / deleted account) mention nei — "@undefined" na.
  // 3. comments.length check kori, karon shob finding summary te gele
  //    "inline comments above" bola bhul hobe.
  //
  // Example A: findings 2, inline 2, mentionLogin "snigdha"
  //   "@snigdha please address the inline comments above."
  // Example B: findings 1, inline 0 (line diff e nei), mentionLogin "snigdha"
  //   "@snigdha please address the findings above."
  // Example C: findings 0 -> kichu nei (upore "No major issues found." e shesh)
  if (review.findings.length > 0 && mentionLogin) {
    body += `\n\n@${mentionLogin} please address ${
      comments.length > 0 ? "the inline comments above" : "the findings above"
    }.`;
  }

  // Chhoto footer — bot er identity + "auto" reminder. Noise kom, kintu pro.
  // Example OUTPUT:
  //   ---
  //   <sub>BergeBot · automated review. Check the comments before merging.</sub>
  const footer = `\n\n---\n<sub>BergeBot · automated review. Check the comments before merging.</sub>`;

  try {
    // Ekta API call e summary + shob inline comment.
    // event: "COMMENT" mane: approve kore na, block kore na — shudhu comment.
    await octokit.rest.pulls.createReview({
      owner,
      repo,
      pull_number: prNumber,
      commit_id: headSha,
      event: "COMMENT",
      body: `${body}${footer}`,
      comments,
    });
    log.info(
      {
        owner,
        repo,
        prNumber,
        inline: comments.length,
        summaryOnly: unplaced.length,
        droppedFindings,
      },
      "Review posted",
    );
  } catch (err) {
    // Kono ekta comment e GitHub aapotti korle pura review fail kore.
    // Tokhon kom damage: shob finding ekta sadharon PR comment hishebe dei.
    log.error({ owner, repo, prNumber, err }, "createReview failed, posting a plain comment instead");

    const all = review.findings.map(findingLine).join("\n");
    try {
      await octokit.rest.issues.createComment({
        owner,
        repo,
        issue_number: prNumber, // PR o ekta issue, tai issue_number e prNumber i jay
        body: `${body}\n\n${all}${footer}`,
      });
    } catch (fallbackErr) {
      // Ei second call o fail korle (auth/permission), webhook crash kora uchit na.
      // Error log kore ber hoye jai, jate porer webhook gulo cholu thake.
      log.error({ owner, repo, prNumber, err: fallbackErr }, "Fallback comment also failed");
    }
  }
}
