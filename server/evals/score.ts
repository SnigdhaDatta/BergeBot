//this file is used to score the review results from the model. It is used to determine if the model's output is correct or not. The scoring is done by comparing the model's output to the expected output. The expected output is defined in the review schema. The scoring is done by comparing the model's output to the expected output. The expected output is defined in the review schema.

import type { Finding, Review } from "../src/review/schema"; // Importing the Finding and Review types from the review schema to ensure type safety and proper structure of the data being handled.

export type Severity = Finding["severity"]; // Exporting the Severity type, which is derived from the severity property of the Finding type. This allows other parts of the application to use this type for consistency in handling severity levels.

const SEVERITY_RANK: Record<Severity,number> = { // Creating a mapping of severity levels to numerical ranks for easier comparison and scoring.
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
};

// The ExpectedCatch type represents the expected findings i.e the findings/bugs that are expected to be found in the code review by bergebot.
export type ExpectedCatch={
    file: string; // The file in which the finding is expected to be located.
    lineRange: [number, number]; // The range of lines in the file where the finding is expected to occur, represented as a tuple of two numbers (start line, end line).
    mustMentionAny: string[]; // An array of strings that must be mentioned in the finding for it to be considered a match with the expected catch. Ex: [minLine, maxLine] wiggle room
    minSeverity: Severity; // The minimum severity level that the finding must meet or exceed to be considered a match with the expected catch. should hv At least 1 keyword must appear in title/explanation/suggestion
};

// The ExpectedCase type represents a test case for evaluating the model's performance in code review. It includes the expected findings and the maximum number of findings allowed.
export type ExpectedCase = {
    shouldCatch: ExpectedCatch[]; // An array of ExpectedCatch objects representing the findings that should be caught by the model during the code review.
    maxFindings: number; // The maximum number of findings that the model is allowed to report for this case. This helps to limit the number of findings and avoid overwhelming the user with too many results.
}

// The CaseScore type represents the scoring results for a test case after evaluating the model's output against the expected findings. It includes information about whether the test case passed, how many findings were caught, and any missed findings.
export type CaseScore = {
    passed: boolean; // Indicates whether the test case passed or failed based on the model's findings compared to the expected findings.
    caught: number; // The number of expected findings that were successfully caught by the model.
    totalExpected: number; // The total number of expected findings for this test case, used to calculate the score and determine if the model met the expectations.
    findingsCount: number; // The total number of findings reported by the model for this test case, used to assess if the model exceeded the maximum allowed findings.
    tooManyFindings: boolean; // Indicates whether the model reported more findings than the maximum allowed for this test case, which could negatively impact the score.
    missed: ExpectedCatch[]; // An array of ExpectedCatch objects representing the findings that were expected but not caught by the model, used to identify gaps in the model's performance.
    isCleanCase: boolean; // Indicates whether the test case is a clean case, meaning there are no expected findings. This helps to differentiate between cases where the model should find issues and cases where it should not.
    falsePositiveOnClean: boolean; // Indicates whether the model reported any findings in a clean case, which would be considered a false positive and negatively impact the score.
}


function matchesExpected(finding:Finding, exp:ExpectedCatch): boolean {
    if(finding.file !== exp.file) return false; // Check if the file of the finding matches the expected file. If not, return false.
    if(finding.line < exp.lineRange[0] || finding.line > exp.lineRange[1]) return false; // Check if the line of the finding is within the expected line range. If not, return false.

    if(exp.minSeverity && SEVERITY_RANK[finding.severity] < SEVERITY_RANK[exp.minSeverity]) return false; // Check if the severity of the finding is at least as severe as the expected minimum severity. If not, return false.

    // Check if any of the required keywords are mentioned in the finding's title, explanation, or suggestion. If not, return false.
    if(exp.mustMentionAny.length > 0) {
        const textToCheck = `${finding.title} ${finding.explanation} ${finding.suggestion}`.toLowerCase(); // Combine the title, explanation, and suggestion of the finding into a single string and convert it to lowercase for case-insensitive comparison.
        const hasKeyword = exp.mustMentionAny.some(keyword => textToCheck.includes(keyword.toLowerCase())); // Check if any of the required keywords are mentioned in the finding's title, explanation, or suggestion. If not, return false.
        if(!hasKeyword) return false;
    }
    return true;
}

// The scoreReview function evaluates the model's findings against the expected findings for a given test case. It returns a CaseScore object that summarizes the results of the evaluation.
export function scoreReview(review:Review, expected:ExpectedCase): CaseScore {
    const usedFindingIndexes = new Set<number>(); // A set to keep track of the indexes of findings that have been matched with expected catches.
    const missed: ExpectedCatch[] = []; // An Array to store the expected catches that were not matched with any findings.

    for(const exp of expected.shouldCatch){
        const idx = review.findings.findIndex((finding,i)=> !usedFindingIndexes.has(i) && matchesExpected(finding, exp)); // Find the index of the first finding that matches the expected catch and has not been used yet.
        if(idx === -1) missed.push(exp); // If no matching finding is found, add the expected catch to the missed array.
        else usedFindingIndexes.add(idx);
    }
    const caught = expected.shouldCatch.length - missed.length; // Calculate the number of expected catches that were successfully matched with findings.
    const tooManyFindings = review.findings.length > expected.maxFindings; // Check if the number of findings reported by the model exceeds the maximum allowed findings for this test case.
    const isCleanCase = expected.shouldCatch.length === 0; // Determine if the test case is a clean case, meaning there are no expected findings.
    const falsePositiveOnClean = isCleanCase && review.findings.length > 0; // Check if the model reported any findings in a clean case, which would be considered a false positive.

    return {
        passed: missed.length === 0 && !tooManyFindings , // The test case passes if there are no missed expected catches and the number of findings does not exceed the maximum allowed.
        caught,
        totalExpected: expected.shouldCatch.length,
        findingsCount: review.findings.length,
        tooManyFindings,
        missed,
        isCleanCase,
        falsePositiveOnClean
    };
}

// The summarizeScores function takes an array of CaseScore objects and calculates summary statistics for the overall performance of the model across multiple test cases. It returns an object containing various metrics related to the evaluation results.
export function summarizeScores(scores: CaseScore[]){
    const totalCases = scores.length; // Total number of test cases evaluated.
    const passedCases = scores.filter(s => s.passed).length; // Number of test cases that passed.
    const totalBugs = scores.reduce((sum, s) => sum + s.totalExpected, 0); // Total number of expected findings across all test cases.
    const caughtBugs = scores.reduce((sum, s) => sum + s.caught, 0); // Total number of expected findings that were successfully caught across all test cases.
    const bugRecall = totalBugs === 0 ? 1 : caughtBugs / totalBugs; // Calculate the bug recall, which is the proportion of expected findings that were successfully caught. If there are no expected findings, recall is considered perfect (1).
    const cleanCases = scores.filter(s => s.isCleanCase).length; // Number of clean test cases (cases with no expected findings).
    const cleanFalsePositives = scores.filter(s => s.falsePositiveOnClean).length; // Number of false positives in clean test cases.
    const cleanFalsePositiveRate = cleanCases === 0 ? 0 : cleanFalsePositives / cleanCases; // Calculate the false positive rate for clean cases. If there are no clean cases, the rate is considered 0.

    return {
        totalCases,
        passedCases,
        totalBugs,
        caughtBugs,
        bugRecall,
        cleanCases,
        cleanFalsePositives,
        cleanFalsePositiveRate,
    };
}
