import type { Finding } from "./schema";

//Give each severity a number so that we can sort the most important -> least important and store them in a map for easy access
const SEVERITY_RANK: Record<Finding["severity"], number> = {
    critical: 4,
    high: 3,
    medium: 2,
    low: 1,
}

//below the values you are gonna see are all RegEx

//Only match the JS/TS extentions for the extra-semicolon rule, since it is only applicable to those languages
const JS_TS_EXT_RE = /\.(?:ts|tsx|js|jsx|mts|cts|mjs|cjs)$/i; //RegEx for checking file name ends with .ts, .tsx, .js, .jsx, .mts, .cts, .mjs, or .cjs (ignoring case).

//catches "duplicate semicolon", "extra semicolon" , "Syntax error: ... semicolon", etc.
// Matches JS/TS "extra semicolon" false alarms regardless of how Gemini words them:
//   - Left of "|"  : "duplicate/double/extra/redundant/trailing/unnecessary semicolon(s)"
//   - Right of "|" : mentions "semicolon" along with "empty statement", "no-op", "style", "lint", or "syntax error"
// Flags: \b = whole word, \s+ = space(s), s? = optional "s", .* = any words between, /i = ignore case
// Example matches: "Fix duplicate semicolon", "Syntax error: duplicate semicolon"
const EXTRA_SEMICOLON_RE = /\b(?:duplicate|double|extra|redundant|trailing|unnecessary)\s+semicolons?\b|\bsemicolons?\b.*\b(?:empty statement|no-op|style|lint|syntax error)\b/i; //

//Matches "unused import", "unused variable", "unused parameter", "unused function", etc basically catches pure formatter/linter complaints that aren't real bugs
const COSMETIC_NIT_RE = /\b(?:unused import|indentation|whitespace|trailing comma|quote style|naming convention|missing (?:comment|docstring|jsdoc))\b/i;

//function for catching noise, returns true if the finding is a noise that should be thrown away... Noises here are basically low severity issues or such bugs which are just false positives and can be ignored. For example, "extra semicolon" or "unused import" are not real bugs and can be ignored. This function is used in the reviewPullRequest function to filter out noise findings from the final review result.
function isNoiseFinding(finding:Finding): boolean {
    //1. "low" severuty bugs which are basi cally minor nitpicks as real crashes and security bugs start with medium severity
    if(finding.severity==="low") return true;

    const text = `${finding.title} ${finding.explanation}`; //combine title and explanation to check for noise patterns

    //2. "extra semicolon" false alarms in JS/TS files cuz its valid in JS/TS Files even if Gemini labels it "medium or critical" severity
    if(JS_TS_EXT_RE.test(finding.file) && EXTRA_SEMICOLON_RE.test(text)) return true;

    //3. Pure style/formatting nitpicks like "unused import", "indentation", "trailing comma", etc. which are not real bugs and can be ignored
    if(COSMETIC_NIT_RE.test(text)) return true;

    return false; //if none of the above conditions are met, then this finding is not noise and should be kept
}

//we normalize title Sometimes Gemini complains about the exact same bug twice on nearby lines with tiny punctuation or capitalization differences — for example:
//   • Line 10: "Possible null dereference!"
//   • Line 11: "possible null dereference" (or "Possible null-dereference.")
//   If you compared a.title === b.title directly, JavaScript would treat them as different because of "P", "!", or "-", and post both comments on the PR.
function normalizeTitle(title: string): string {
    return title.toLowerCase().replace(/[^a-z0-9\s]/g," ").replace(/\s+/g," ").trim(); //.toLowerCase() ignores uppercase/lowercase , .replace(/[^a-z0-9\s]/g, " ") removes punctuation like !, ., .replace(/\s+/g, " ").trim() collapses extra spaces
}
//now we are chceking the duplicate findings and hence we called normalize title function
function isDuplicate(candidate:Finding, kept: Finding[]):boolean{ //candidate = finding we are checking, kept = findings we have already decided to keep
    const norm = normalizeTitle(candidate.title); //normalize the title of the candidate finding
    return kept.some(other => other.file === candidate.file && Math.abs(other.line - candidate.line) <= 2 && normalizeTitle(other.title) === norm); //check if any of the kept findings have the same file, line within 2 lines, and normalized title matches the candidate's normalized title
}

//This function filters out noise findings, sorts the remaining findings by severity, removes near-duplicate findings, and limits the number of findings to a maximum specified by maxFindings (default is 5). It returns the filtered list of findings.
//  We kept here maxfindibgs as default 5 because: 
//  1. Avoid PR comment fatigue: Developers ignore bots that dump 15+ comments on one PR. Capping at 5 (sorted critical → high → medium first) guarantees
//   only the highest-impact issues get posted.
//   2. Matches your existing prompt & code cap: server/src/review/prompt.ts:14 already asks Gemini for "at most 5 findings", and
//   server/src/review/review.ts:80 already enforced slice(0, 5) in case the LLM ignores the prompt and returns 7+.
//   3. Still easy to override: Making maxFindings = 5 a parameter with a default value lets unit tests (filter.test.ts) pass smaller caps easily — and makes
//   it trivial to configure via .reviewrc.json or .env later if you ever want 3 or 10.
export function filterFindings(findings: Finding[], maxFindings=5): Finding[]{
    //step 1:Drop noise
    const signal = findings.filter(f => !isNoiseFinding(f));

    //step2: Sort Highest Severity first (critical->high->medium)
    const sorted = [...signal].sort(
        (a,b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] // In .sort(), returning a positive number puts `b` before `a`.
        // Example: a = medium (2), b = critical (4) -> 4 - 2 = +2 (positive) -> critical moves ahead of medium.
    );

    // Step 3 & 4: Remove near-duplicate repeats and cap at maxFindings (5)
    const kept: Finding[] = []; // the findings we will keep after filtering duplicates and capping at maxFindings
    for( const finding of sorted){
        if(isDuplicate(finding,kept)) continue ;
        kept.push(finding); // the filetred findings array
        if(kept.length>=maxFindings) break; //stop if we have reached the max findings limit
    }
    return kept; //return the filtered findings arrsy to commented in the pr comment on github
}