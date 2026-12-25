// This file bascally captures the those prs only whenever we execute this file... Nsically whennerver we wanna capture a particular pr we just :
// Usage (run from server/):
    //   bun run evals/capture.ts <owner/repo> <prNumber> [case-name]
    // Example:
    //   bun run evals/capture.ts SnigdhaDatta/BergeBot 10
    //   bun run evals/capture.ts SnigdhaDatta/BergeBot 10 pr-10-paise-bug
// do this in the terminal and it will create a new folder in server/evals/cases with the name of the case-name or pr-<prNumber> if case-name is not provided. It will also create a new file called expected.json in that folder with the expected findings for that PR.

//and then this file stores expected.json and input.json in server/evals/cases/<caseName> folder. The expected.json file is a template that we can edit to specify the expected findings for the PR. The input.json file contains the PR title, files and related code that we will use to run the model on this PR.

import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { App } from "octokit";
import { env } from "../src/env";
import { getChangedFiles } from "../src/github/files";
import { loadRepoConfig, matchesAnyGlob } from "../src/config/repoConfig";
import { fitToBudget } from "../src/review/budget";
import { findRelatedCode } from "../src/review/related";
import type { ExpectedCase } from "./score";


const [repoSlug, prArg, customName] = Bun.argv.slice(2); // Get the repository slug, pull request number, and optional custom name from command line arguments.
const prNumber = Number(prArg); // Parse the pull request number as an integer.

if(!repoSlug || !Number.isInteger(prNumber) || prNumber <= 0) {
    console.error("Usage: bun run evals/capture.ts <owner/repo> <prNumber> [case-name]"); // If the arguments are invalid, print usage instructions.
    process.exit(1); // Exit the process with an error code.
}

const [owner, repo] = repoSlug.split("/"); // Split the repository slug into owner and repo components.
if(!owner || !repo) {
    console.error("Repo must be in owner/repo format, e.g. SnigdhaDatta/BergeBot");
    process.exit(1);
}

// 1. Fetch PR metadata + changed files, applying the exact same filters as handlePullRequest.ts
//here we arenot depended on the app.ts file because we are not running the app here, we are just capturing the pr and saving it to a file. So we need to create a new instance of the app here and use it to get the pr details.
const privateKey = await Bun.file(env.GITHUB_PRIVATE_KEY_PATH).text(); // Read the GitHub private key from the specified file path.
const app = new App({ appId: env.GITHUB_APP_ID, privateKey }); // Create a new GitHub App instance using the provided app ID and private key.
const { data: installation } = await app.octokit.rest.apps.getRepoInstallation({ owner, repo }); // Get the installation details for the specified repository.
const octokit = await app.getInstallationOctokit(installation.id); // Create an Octokit instance for the installation, which allows us to make authenticated requests to the GitHub API on behalf of the app installation.

// Fetch the pull request details, load the repository configuration, get the list of changed files, filter out ignored files, and fit the remaining files to the budget specified in the configuration. This prepares the necessary data for capturing the expected findings for the pull request.
const { data: pr } = await app.octokit.rest.pulls.get({ owner, repo, pull_number: prNumber }); // Fetch the pull request details using the GitHub API.
const config = await loadRepoConfig(octokit, owner, repo); // Load the repository configuration using the Octokit instance.
const changedFiles = await getChangedFiles(octokit, owner, repo, prNumber); // Get the list of files changed in the pull request using the Octokit instance.
const allowedFiles = changedFiles.filter(f => !matchesAnyGlob(f.fileName, config.ignorePaths)); // Filter the changed files to include only those that are not ignored based on the repository configuration and doesn't match any ignore globs.
const { kept : files, dropped } = fitToBudget(allowedFiles);  // Fit the allowed files to the budget specified in the repository configuration, returning the files that are kept and those that are dropped due to budget constraints.

// 2. Fetch RAG relatedCode if the repo is indexed (fails open to [] if not indexed yet)
const relatedCode = await findRelatedCode(pr.base.repo.id, files).catch(()=>[]); // Find related code for the kept files using the repository ID and the list of kept files. If an error occurs during this process, catch it and return an empty array.

// 3. Save input.json + starter expected.json into server/evals/cases/<caseName>/
const caseName = customName ?? `pr-${prNumber}`; // Determine the case name to use for saving the expected findings. If a custom name is provided, use it; otherwise, use a default name based on the pull request number.
const caseDir = join(import.meta.dir, "cases", caseName); // Construct the directory path for the case based on the current directory and the case name, Basically the caseDir is server/evals/cases/<caseName> i.e the  folder path where we will save the input.json and expected.json files for this case, the naming convention.
await mkdir(caseDir, { recursive: true }); // Create the case directory, including any necessary parent directories, if it doesn't already exist.

// 4. Save input.json
const inputData = {
    title: pr.title, // The title of the pull request.
    files, // The list of files that were kept after filtering and fitting to the budget.
    relatedCode, // The related code found for the kept files.
};

const expectedTemplate: ExpectedCase = {
    shouldCatch: [], // An empty array for expected catches, which will be filled in later based on the findings from the model's review of the pull request.
    maxFindings: 0, // The maximum number of findings allowed for this case, which will be set later based on the findings from the model's review of the pull request.
}

await Bun.write(join(caseDir, "input.json"), JSON.stringify(inputData, null, 2) + "\n"); // Write the input data to a JSON file named input.json in the case directory.
await Bun.write(join(caseDir, "expected.json"), JSON.stringify(expectedTemplate, null, 2) + "\n"); // Write the expected findings template to a JSON file named expected.json in the case directory.

console.log(`Saved ${files.length} file(s) (${dropped} dropped) and ${relatedCode.length} related chunk(s) to:`); // Log a message indicating the number of files and related code chunks saved, along with the path to the case directory where the files were saved.
console.log(`  ${caseDir}`); // Log the path to the case directory where the input.json and expected.json files were saved.
console.log(`Next: edit expected.json with the bugs BergeBot should (or shouldn't) catch.`); // Log a message instructing the user to edit the expected.json file to specify the expected findings for the pull request, indicating what bugs BergeBot should or shouldn't catch during its review.