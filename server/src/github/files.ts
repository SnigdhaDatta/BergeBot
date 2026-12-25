//basically this file is used to configure which files shuld be reviewed by llms or not which extention files shuld be ignored and which files have been chnaged in the pr like how much addition and deletion
// Ei file er kaj: shob file na, shudhu je file review kora dorkar segulo ber kora. Karon package-lock.json er 5000 line LLM ke dile taka nosto hobe
import type { Octokit } from "octokit";
import { env } from "../env";

//ignore all lock files from review. cuz lockfiles are auto genrated
const IGNORED_FILES=[ "package-lock.json", "yarn.lock", "pnpm-lock.yaml", "bun.lock", "bun.lockb", ".env" ];

//files of these extensions should also be skipped
const IGNORED_SUFFIXES= [".min.js",".map",".png",".jpg",".jpeg",".gif",".svg",".pdf", ".ico", ".woff","woff2",".pem", ".key"];

//ignore all files in these directories. cuz these are build files and not source code
const IGNORED_DIRS=["node_modules/", "dist/", "build/", "out/", ".next/"];

const MAX_PATCH_CHARS=env.MAX_FILE_PATCH_CHARS;//max characters of a single file diff (env diye, default 20000)

//interface for the changed files in the pr
export type ChangedFile={
    fileName:string; // file name like "src/hello.ts"
    status:string; // status of the src/hello.ts like whether its added i.e newly added or deleted or modified
    additions:number; //number of lines added
    deletions:number; //number of lines deleted
    patch:string; //diff text like "@@ -0,0 +1,5 @@ ..."
}


//function to check if a file should be ignored based on its name, extension, or directory
// Ei list ta CODE e thake, config theke ashe na — keu config khali kore .env ba .pem
// pathate jeno na pare. Repo-r nijer extra ignore gulo handlePullRequest e jog hoy.
export function shouldIgnore(fileName: string):boolean{

    const parts = fileName.split("/");
    const base = (parts.pop() ?? fileName).toLowerCase();

    // .env er SHOB version bad: .env, .env.local, .env.production, .envrc, prod.env ...
    // Keno: age shudhu exact ".env" ignore hoto, tai ".env.local" (asol secret)
    // review aar indexing duitai te LLM/Gemini ke chole jeto.
    // Example: "server/.env.local" -> true | "config/prod.env" -> true
    //          "src/env.ts" -> false (eta normal code, sensitive warning dey)
    // Trade-off: ".env.example" o bad jay — tate secret thake na, kintu safe default.
    if (base === ".env" || base.startsWith(".env") || base.endsWith(".env")) {
        return true;
    }

    //check if the file is in the ignored files list
    const hasIgnoredFiles= IGNORED_FILES.includes(base);
    if (hasIgnoredFiles) {
        return true;
    }

    //check if the file has an ignored extension
    const hasIgnoredSuffix = IGNORED_SUFFIXES.some(suffix => base.endsWith(suffix.startsWith(".") ? suffix : `.${suffix}`));
    if (hasIgnoredSuffix) {
        return true;
    }

    //check if the file is in an ignored directory
    //.some method checks if atleast 1 elemnt in the array passes the test
    const isIgnoredDir = IGNORED_DIRS.some(dir => parts.includes(dir.replace(/\/$/, "").toLowerCase()));
    if (isIgnoredDir) {
        return true;
    }

    return false;
}

//now we will create a function tosee the files that have been changed and list them as  we have successfully filtered out the ignorable files above
// Why the return type is Promise<ChangedFile[]>:
// this function awaits GitHub's API (network calls), so it cannot hand back a plain
// array immediately. It returns a Promise instead - a placeholder that resolves to
// ChangedFile[] once all pages have arrived. Callers must do: await getChangedFiles(...).
// (This is a different thing from Promise.all, which runs independent tasks in parallel.)
export async function getChangedFiles(octokit:Octokit, owner:string,repo:string,pr_number:number):Promise<ChangedFile[]>{

    // github api gives 30 files per page by default  so if there is a 100 files changed in a pr then the
    // rest of the files would be missed if we only fetched page 1.
    //
    // octokit.paginate follows the "Link: rel=next" header and calls page 1, page 2, ...
    // until there is no next page, then joins every page's data into one flat array.
    // Result: all changed files, not just the first 30.
    //
    // per_page: 100 asks for 100 files per request (GitHub's maximum).
    // It does not change the result, only the number of requests:
    // 100 files = 1 request instead of 4. Fewer requests = less rate limit used.
    //
    // NOTE: paginate runs the page requests sequentially on purpose, because the next
    // page URL is only known after the previous response arrives. So Promise.all is
    // not used here - it cannot help when each step depends on the previous one.
    const files = await octokit.paginate(octokit.rest.pulls.listFiles, {
        owner,
        repo,
        pull_number: pr_number,
        per_page: 100,
    });

    // filter: keep only the files we actually want to review.
    // shouldIgnore() returns true for lockfiles, images, node_modules, build folders, etc.
    // "!" flips it, so files where shouldIgnore is false survive.
    // Repo-r nijer ignorePaths (.reviewrc.json) ekhane na — seta handlePullRequest e
    // ei list er UPOR extra filter hishebe bose.
    //
    // map: convert each GitHub file object into our own ChangedFile shape.
    return files
        .filter((file) => !shouldIgnore(file.filename))
        .map((file) => ({
            fileName: file.filename,   // "src/hello.ts"
            status: file.status,       // "added" | "modified" | "removed" | "renamed" | ...
            additions: file.additions, // number of added lines
            deletions: file.deletions, // number of deleted lines

            // patch is the actual diff text ("@@ -0,0 +1,5 @@ ...").
            // GitHub omits it for binary files, very large diffs and some deleted files,
            // so "?? ''" prevents undefined from ending up in the LLM prompt.
            // .slice(0, MAX_PATCH_CHARS) cuts huge diffs: a 5000 line diff costs money
            // and adds no review value.
            patch: (file.patch ?? "").slice(0, MAX_PATCH_CHARS),
        }));
}
