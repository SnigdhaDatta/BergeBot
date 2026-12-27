//   • server/evals/score.ts only holds the grading math (scoreReview, summarizeScores).
//   • server/evals/capture.ts saves test snapshots (cases).
//   • run.ts connects them: it feeds every saved input.json to Gemini (reviewPullRequest), passes Gemini's reply + expected.json into score.ts, and prints your final scorecard.
// literally a confusion matrix for your PR bot!
// Usage (run from server/):
//   bun run evals/run.ts                          # run all cases in evals/cases/
//   bun run evals/run.ts clean-double-semicolon   # run a single case
//   bun run evals/run.ts -v                       # print full LLM findings per case

//   • True Positive (TP): Real bug in shouldCatch → BergeBot caught it (caughtBugs)
//   • False Negative (FN): Real bug in shouldCatch → BergeBot missed it (missed)
//       • Bug Recall = TP / (TP + FN) (caughtBugs / totalBugs)
//   • False Positive (FP): Clean PR (shouldCatch: []) → BergeBot complained anyway (cleanFalsePositives)
//   • True Negative (TN): Clean PR (shouldCatch: []) → BergeBot stayed silent
//       • False Positive Rate = FP / (FP + TN) (cleanFalsePositives / cleanCases)

import { readdir } from "node:fs/promises"; // for reading the evals/cases/ directory , basically readdir is a module for reading the contents of a directory asynchronously and returning an array of file names or directory names within that directory.
import { join } from "node:path";
import type { ChangedFile } from "../src/github/files";
import type { RelatedChunk } from "../src/review/related";
import { reviewPullRequest } from "../src/review/review";
import { scoreReview, summarizeScores, type CaseScore, type ExpectedCase } from "./score";

type EvalInput = {
    title: string;
    files: ChangedFile[];
    relatedCode?: RelatedChunk[];
}

const args = Bun.argv.slice(2);
//verbose just means show extra detailed output , so here if verbose mode is enabled its gonna mean that we will print the full review findings for each case even if it passed. If verbose mode is not enabled then we will only print the full review findings for cases that failed and for passing cases its gonna be 1 short summar line.
const verbose = args.includes("-verbose") || args.includes("-v"); // Check if the command line arguments include "-verbose" or "-v" to enable verbose output.
const caseFilter = args.find((a)=> !a.startsWith("-")); // Find the first argument that does not start with "-" to use as a case filter.
const delayMs = 1000; // Delay in milliseconds between each case evaluation to avoid overwhelming the system.

const caseDir = join(import.meta.dir, "cases"); // Construct the path to the cases directory relative to the current module's directory eg: /server/evals/cases. import.meta.dir means "the folder where run.ts lives" (server/evals), so join(..., "cases") gives server/evals/cases.
const entries = await readdir(caseDir, { withFileTypes: true }); // Read the contents of the cases folder and get an array of directory entries (files and directories) with their types like whether they are files or folder eg: [ { name: 'clean-double-semicolon', isDirectory: true }, { name: 'case2', isDirectory: true } ].
let caseNames = entries.filter( e => e.isDirectory()).map( e => e.name).sort(); // Filter the entries to only include folders and store the folder names in an array in a alphabetical sorted order eg: [ 'case1', 'case2' ].


if(caseFilter) { // if a case filter is provided , like If you run bun run evals/run.ts clean-double-semicolon, caseFilter is "clean-double-semicolon".
    if(!caseNames.includes(caseFilter)) { // then if in that casename array we donot get that folder name 
        console.error(`Case "${caseFilter}" not found in ${caseDir}`); // then directly print error and exit process
        process.exit(1);
    }
    caseNames = [caseFilter]; // else if we do get that folder name then we will only run that case and not all the cases so we will set the caseNames array to only contain that folder name. Hence we shrink caseNames to just that one folder so you don't burn Gemini API calls on unrelated cases.
}

if(caseNames.length === 0) { // If there are no cases to run, print a message and exit the process.
    console.log(`No cases found in ${caseDir}`);
    process.exit(1);
}

console.log(`Running ${caseNames.length} eval case(s)...\n`);

//Loop through each folder and load its json files (input.json and expected.json).
const scores: CaseScore[] = []; //scores starts empty ([]) and collects each folder's grade as the loop runs

for(let i=0;i<caseNames.length;i++) {
    const name = caseNames[i]!; //caseNames[i]! picks folder #i (the ! tells TypeScript "this index exists, not undefined" — needed because noUncheckedIndexedAccess is turned on in server/tsconfig.json)
    if(i>0 && delayMs>0){
        //if (i > 0 && delayMs > 0) await Bun.sleep(delayMs);: does not sleep before the first case (i === 0), then pauses 4s between cases #2, #3, etc., so Gemini Free Tier RPM limits aren't tripped.
        await Bun.sleep(delayMs); // Delay between cases to avoid overwhelming the system.
    }
    const casePath = join(caseDir, name); // Construct the path to the current case folder.
    //Bun.file(...).json() reads input.json (the PR snapshot) and expected.json (the answer key) and parses them into JS objects; as EvalInput / as ExpectedCase tells TypeScript what properties they have
    const input = (await Bun.file(join(casePath, "input.json")).json()) as EvalInput;
    const expected = (await Bun.file(join(casePath, "expected.json")).json()) as ExpectedCase; // Read the input.json and expected.json files for the current case and parse them into JS objects, casting them to EvalInput and ExpectedCase types respectively.

    const { review } = await reviewPullRequest(input.title, input.files, input.relatedCode ?? []); // Call the reviewPullRequest function with the input data and get the review of the PR snapshot stored in input.json.

    const score = scoreReview(review, expected); // Call the scoreReview function with the review and expected data to get the score for the current case i.e the snapshot PR's review posted by bergebot.
    scores.push(score); // Push the score for the current case into the scores array.
    
    const status = score.passed ? "PASS" : "FAIL"; // Determine the status of the score based on whether it passed or failed.
    const detail = score.isCleanCase ? `Clean PR (${score.findingsCount}/${expected.maxFindings} findings)`: `caught ${score.caught}/${score.totalExpected} bugs, ${score.findingsCount}/${expected.maxFindings} findings`; // Determine the detail message based on whether it is a clean case or not.

    console.log(`[${status}] ${name}: ${detail}`); // Print the status, case name, and detail message for the current case.

    if(!score.passed || verbose) { // If the score did not pass or verbose mode is enabled, print the full review findings for the current case .. for  verbose enabled it passed or failed doesnt matter you just need to print the finding details.
        for(const missed of score.missed) // Loop through each missed expected bug in the score and print its details.
            console.log(`missed: ${missed.file}:${missed.lineRange[0]}-${missed.lineRange[1]} (${missed.minSeverity}, keywords: ${missed.mustMentionAny.join(", ") || "any"})`,);
        for(const f of review.findings)// Loop through each finding in the review and print its details.
          console.log(`  finding: [${f.severity}] ${f.file}:${f.line} — ${f.title}`);  
    }
}

const summary = summarizeScores(scores); // Call the summarizeScores function with the scores array to get a summary of the scores for all cases.
const pct = (n: number) => `${(n * 100).toFixed(1)}%`; // Helper function to format a number as a percentage string with one decimal place.
console.log("\n--- Eval Scorecard ---");
console.log(`Passed cases:               ${summary.passedCases}/${summary.totalCases}`);
console.log(`Bug Recall:                 ${summary.caughtBugs}/${summary.totalBugs} (${pct(summary.bugRecall)})`);
console.log(
    `Clean-PR False Positives:   ${summary.cleanFalsePositives}/${summary.cleanCases} (${pct(summary.cleanFalsePositiveRate)})`,
);

if(summary.passedCases < summary.totalCases) process.exit(1); // If not all cases passed, exit the process with a non-zero exit code to indicate failure.

