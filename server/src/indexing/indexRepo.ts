// the main file , basically theis file is written to execute functions in indexing/chunks.ts , get files through github/files.ts...
//Its responsibility is: Fetch a repository's default-branch files, chunk them, embed them and store their chunks in Supabase.
//basically its the index.ts file for indexing the whole repo like that main file whwere all the functions from various files are exexuted
//In other words, indexRepo.ts acts as the coordinator. It doesn't implement every operation itself; it calls the helper functions.

import type { Octokit } from "octokit";
import { env } from "../env";
import { log as rootLog } from "../logger";
import { shouldIgnore } from "../github/files";
import { loadRepoConfig , matchesAnyGlob } from "../config/repoConfig";
import { ensureInstallation } from "../db/reviews";
import { getRepoIndexState, markIndexing, markReady, markFailed } from "../db/repos";
import {
    insertChunks,
    deleteChunksAtCommit,
    deleteChunksNotAtCommit,
    deleteChunksForPaths,
    countChunksForRepo,
    type ChunkRow,
} from "../db/chunks";
import { embedDocuments } from "./embed";
import { chunkText } from "./chunk";
import { decideIndexMode, planCompareChanges } from "./plan";
import type { IndexJobData } from "../queue/indexQueue";

const hash = (text: string)=> new Bun.CryptoHasher("sha256").update(text).digest("hex"); // Bun's built-in SHA-256 hashing function. It takes a string input and returns its SHA-256 hash in hexadecimal format. When inserting each chunk, we need to populate the content_hash column in Supabase, So we calculate a fingerprint of its original code.

// This function takes an array of items and a limit on how many promises can run concurrently. It processes the items in batches, ensuring that no more than the specified limit of promises are running at any given time. This is useful for controlling resource usage and avoiding overwhelming external services (like APIs) with too many simultaneous requests.
//items= an array of items of type T that we want to process concurrently. 
// limit= a number that specifies the maximum number of concurrent promises allowed. 
//R= its basically the output , T= basically the input
//fn= a function which is passed to this function  and also it takes an item of type T and returns a Promise that resolves to a value of type R. This function is applied to each item in the items array.
async function mapPool<T, R>(items: T[], limit: number, fn: (item: T)=> Promise<R>): Promise<R[]> {
    const results = new Array<R>(items.length); // Preallocate an array to hold the results of the process returned by the worker.
    // This ensures that we can store results in the correct order, even if promises resolve out of order. Basically the output array
    let next=0; // This variable keeps track of the next file to process. It starts at 0 and increments as items are processed.

    const workers = Array.from({length: Math.min(limit, items.length)}, async ()=>{ // Create a number of worker functions equal to the limit or the number of items, whichever is smaller. 
        while(next<items.length){ // We will run as much workers as much items we have to process/index . Each worker will process items in a loop until there are no more items left.
            const i = next++; // going to the next index for getting the next file to index or process.
            results[i] = await fn(items[i]!);  // Call the provided function fn on the current item and store the result in the results array at the correct index. The exclamation mark (!) is a TypeScript non-null assertion operator, indicating that items[i] is not null or undefined.
        }
    });
    
    await Promise.all(workers); // Wait for all worker promises to complete. This ensures that the function doesn't return until all items have been processed.
    //The function then returns the results in the same order as the input items.
    //This function will be used to fetch file contents from GitHub.

    return results;
};

// Shared helper used by BOTH incremental and full indexing:
// Fetches 1 file blob from GitHub, skips huge or binary files, and splits text into line chunks.
async function fetchAndChunkBlob(
    octokit: Octokit,
    owner: string,
    repo: string,
    path: string,
    fileSha: string,
) {
    const { data: blob } = await octokit.rest.git.getBlob({ owner, repo, file_sha: fileSha }); // Fetch base64 file content from GitHub using the blob SHA
    const raw = Buffer.from(blob.content, "base64"); // Decode base64 into raw bytes first so we can check byte size accurately
    if (raw.length > env.INDEX_MAX_FILE_BYTES) return []; // Skip huge files (important for incremental mode, which does not get file size up front from getTree)
    const text = raw.toString("utf8");
    if (text.slice(0, 8000).includes("\0")) return []; // Null byte in first 8000 chars = binary file, skip it
    return chunkText(text).map((c) => ({ path, ...c })); // Split text into overlapping line chunks and attach the file path
}

// Shared helper used by BOTH incremental and full indexing:
// Sends 1 batch of chunks to Gemini for embeddings and formats them into ChunkRow[] for Supabase.
async function embedChunkBatch(
    batch: { path: string; startLine: number; endLine: number; content: string }[],
    meta: { installationId: number; repoId: number; commitSha: string },
): Promise<ChunkRow[]> {
    const vectors = await embedDocuments(batch.map((c) => `${c.path}\n${c.content}`)); // Embed "path + code" together so search matches file names as well as code
    return batch.map((c, j) => ({
        installation_id: meta.installationId,
        repo_id: meta.repoId,
        path: c.path,
        start_line: c.startLine,
        end_line: c.endLine,
        content: c.content,
        content_hash: hash(c.content), // SHA-256 fingerprint of the chunk text
        commit_sha: meta.commitSha,
        embedding: vectors[j]!, // 768-dim vector returned by Gemini
    }));
}

// Shared helper used by BOTH incremental and full indexing:
// Embeds chunks in batches, pausing between batches when EMBED_BATCH_DELAY_MS > 0
// so Gemini Free Tier (30k embed tokens/min) isn't exceeded on large updates.
async function embedBatches(
    chunks: { path: string; startLine: number; endLine: number; content: string }[],
    meta: { installationId: number; repoId: number; commitSha: string },
    onBatch: (rows: ChunkRow[]) => Promise<void>,
) {
    for (let i = 0; i < chunks.length; i += env.EMBED_BATCH_SIZE) {
        if (i > 0 && env.EMBED_BATCH_DELAY_MS > 0) {
            await Bun.sleep(env.EMBED_BATCH_DELAY_MS);
        }
        const batch = chunks.slice(i, i + env.EMBED_BATCH_SIZE);
        await onBatch(await embedChunkBatch(batch, meta));
    }
}

//function to chunk alll the code files of the default branch and  then embed them and keep them in the chunks table of the db
export async function indexRepo(octokit:Octokit, data: IndexJobData){ //octokit: An authenticated GitHub API client.This allows our application to communicate with GitHub. data: The indexing job information
    const { installationId, repoId, owner, repo } = data;
    const log = rootLog.child({ owner, repo, repoId }); // Create a child logger with context about the repository being indexed. This allows for more informative logging, as each log entry will include the repository's owner, name, and ID.
    const startedAt = Date.now(); // Record the start time of the indexing process. This will be used later to calculate the total duration of the indexing operation.

    await ensureInstallation( installationId, owner ); // Ensure that the GitHub App installation is valid and has the necessary permissions to access the repository. This is a prerequisite for making API calls to GitHub.

    const { data:repoInfo } = await octokit.rest.repos.get({ owner, repo }); // This calls GitHub's repository API. Fetch the repository's metadata from GitHub. This includes information like the default branch, which is needed to determine which branch to index.
    const { data: branch } = await octokit.rest.repos.getBranch({ owner, repo, branch : repoInfo.default_branch }); // Fetch the default branch's information, including the latest commit SHA.Important for knowing the exact commit/version being indexed
    const commitSha = branch.commit.sha; // Extract the commit SHA from the branch information. This SHA uniquely identifies the state of the repository at the time of indexing.
    const treeSha = branch.commit.commit.tree.sha; // Extract the tree SHA from the commit information. The tree SHA represents the structure of the repository's files and directories at that commit. Important to know The Git tree associated with that commit
     
    // Step 1: Check the repo's last index state and decide: "skip", "try_incremental", or "full".
    // Example: already "ready" at commitSha -> skip; "ready" at older SHA -> try_incremental; never indexed / failed -> full.
    const before = await getRepoIndexState(repoId);
    const mode = decideIndexMode(before, commitSha);
    if(mode === "skip"){
        log.info({ commitSha: commitSha.slice(0, 7)}, "Repo already indexed at this commit, skipping"); // Already up to date, nothing to do
        return;
    }

    await markIndexing({ repo_id: repoId, installationId, owner, repo }); // Mark status = "indexing" in Supabase before starting heavy work

    try{
        const config = await loadRepoConfig(octokit, owner, repo); // Load .reviewrc.json from default branch (for repo-specific ignorePaths)
        // A file is ignored if it matches either our immutable built-in ignore list (secrets, lockfiles, images) OR .reviewrc.json ignorePaths
        const isIgnored = (p: string) => shouldIgnore(p) || matchesAnyGlob(p, config.ignorePaths);

        // Step 2: If we already have a healthy previous commit (indexed_sha), try incremental update first.
        // Any problem (compare error, force-push, >100 changed files) flips doFull = true so we safely fall back to full index.
        let doFull = mode === "full";

        if (mode === "try_incremental" && before?.indexed_sha) {
            let plan: ReturnType<typeof planCompareChanges> | null = null;

            try {
                // Ask GitHub: "Which files changed between the commit we last indexed and the new default-branch commit?"
                const { data: cmp } = await octokit.rest.repos.compareCommitsWithBasehead({
                    owner,
                    repo,
                    basehead: `${before.indexed_sha}...${commitSha}`,
                });
                // Pure planner sorts files into deletePaths (changed/removed/renamed) and upsertFiles (added/modified/new name, non-ignored)
                plan = planCompareChanges(cmp.status, cmp.files ?? [], isIgnored);
            } catch (cmpErr) {
                // Example: force-push deleted the old indexed_sha from git history so GitHub returns 404 -> fall back to full index
                log.warn(
                    { err: cmpErr, baseSha: before.indexed_sha.slice(0, 7) },
                    "Compare failed, falling back to full index",
                );
                doFull = true;
            }

            if (plan?.kind === "full") {
                // Planner saw diverged/behind history or too many changed files -> fall back to full index
                log.info({ reason: plan.reason }, "Falling back to full index");
                doFull = true;
            } else if (plan?.kind === "noop") {
                // Commit changed 0 files (e.g. empty commit): just advance indexed_sha and keep existing chunk count + partial status
                const total = await countChunksForRepo(repoId);
                await markReady(repoId, commitSha, total, Boolean(before?.index_partial));
                log.info({ commitSha: commitSha.slice(0, 7) }, "No file changes since last index");
                return;
            } else if (plan?.kind === "incremental") {
                // 2a. Fetch and chunk ONLY the files that were added/modified/renamed
                const perFile = await mapPool(plan.upsertFiles, env.INDEX_FETCH_CONCURRENCY, (f) =>
                    fetchAndChunkBlob(octokit, owner, repo, f.path, f.sha),
                );
                const chunks = perFile.flat();

                // 2b. Embed all new chunks in memory BEFORE deleting old chunks from Supabase.
                // Why: if Gemini fails/rate-limits here, no old chunks have been deleted yet, so RAG keeps working!
                const embeddedRows: ChunkRow[] = [];
                await embedBatches(chunks, { installationId, repoId, commitSha }, async (rows) => {
                    embeddedRows.push(...rows);
                });

                // 2c. Delete old chunks ONLY for changed/removed/renamed paths (unchanged files stay untouched at their older commit_sha)
                await deleteChunksForPaths(repoId, plan.deletePaths);

                // 2d. Insert the newly embedded chunks in batches
                for (let i = 0; i < embeddedRows.length; i += env.EMBED_BATCH_SIZE) {
                    await insertChunks(embeddedRows.slice(i, i + env.EMBED_BATCH_SIZE));
                }

                // 2e. Count all chunks now in Supabase (untouched old files + newly inserted files) and mark ready
                // Preserve before?.index_partial so a previously partial repo stays marked partial until a complete full index runs
                const total = await countChunksForRepo(repoId);
                await markReady(repoId, commitSha, total, Boolean(before?.index_partial));

                log.info(
                    {
                        deletedPaths: plan.deletePaths.length,
                        updatedFiles: plan.upsertFiles.length,
                        newChunks: chunks.length,
                        totalChunks: total,
                        commitSha: commitSha.slice(0, 7),
                        durationMs: Date.now() - startedAt,
                    },
                    "Incremental indexing complete",
                );
                return;
            }
        }

        // If we somehow didn't enter incremental or full, bail out safely (never reaches here in normal flow)
        if (!doFull) return;

        // Step 3: Full index path (runs on first install, failed previous index, force-push, or >100 changed files)
        const { data: tree } = await octokit.rest.git.getTree({ owner, repo, tree_sha: treeSha, recursive: "true" }); // Fetch the entire file tree of the repository at the specified commit. The recursive option ensures that we get all files in all directories, not just the top-level files.

        //selecting the files we actually want to index given they pass the following conditions
        const candidates = tree.tree.filter(
        (item)=>
            //Git represents file contents as blobs. Directories are represented as tree entries. We only want files, not directories.
            item.type === "blob" && // Only consider files (blobs), not directories (trees) or other Git objects.
            !!item.path && // Ensure that the file has a valid path. This filters out any Git objects that don't have an associated file path.
            !!item.sha && // Ensure that the file has a valid SHA. This filters out any Git objects that don't have an associated SHA, which is necessary for retrieving the file's content.
            (item.size?? 0) <= env.INDEX_MAX_FILE_BYTES && // Ensure that the file has a valid size and is within the allowed size limit. This filters out any Git objects that don't have an associated size.
            !isIgnored(item.path) // Exclude files matching built-in rules (lockfiles, binaries, .env*) or .reviewrc.json ignorePaths
        );

        const selected = candidates.slice(0, env.INDEX_MAX_FILES); // Limit the number of files to index based on the configured maximum. This prevents indexing too many files in very large repositories.

        // Check if this full index missed any files (either GitHub truncated the tree or candidates exceeded INDEX_MAX_FILES)
        const isPartial = Boolean(tree.truncated) || candidates.length > selected.length;
        if (isPartial) {
            // Warn in logs AND record index_partial = true in Supabase so we know RAG does not cover 100% of files
            log.warn(
                { truncated: Boolean(tree.truncated), candidates: candidates.length, selected: selected.length },
                "Repo index is partial (tree truncated or over INDEX_MAX_FILES)",
            );
        }

        log.info({ entries: tree.tree.length, candidates: candidates.length, selected: selected.length }, "Files selected for indexing"); // Log the number of total entries in the tree, the number of candidate files after filtering, and the number of files selected for indexing. This provides insight into the indexing process and helps with debugging.
        
        //This deletes any previously stored partial chunks belonging to this same commit. This is useful when an earlier attempt failed and we are retrying it
        await deleteChunksAtCommit(repoId, commitSha); // Delete any existing chunks in the database that are associated with this current commit SHA. This ensures that we don't have duplicate or outdated chunks for the same commit.
        
        // Fetch and chunk every selected file concurrently using our shared fetchAndChunkBlob helper
        const perFile = await mapPool(selected, env.INDEX_FETCH_CONCURRENCY, (entry) =>
            fetchAndChunkBlob(octokit, owner, repo, entry.path!, entry.sha!),
        );
        const chunks = perFile.flat(); // Flatten the array of arrays returned by mapPool into a single array of chunks
        log.info({ chunks: chunks.length }, "Chunks created"); // Log the total number of chunks created from all selected files.

        // Embed and insert chunks one batch at a time (keeps memory low and paces under free-tier TPM)
        await embedBatches(chunks, { installationId, repoId, commitSha }, insertChunks);

        //This removes the chunks belonging to older commits.
        await deleteChunksNotAtCommit(repoId, commitSha); // Delete any chunks in the database that are associated with this repository but not with the current commit SHA. This cleans up old chunks from previous commits that are no longer relevant.
    
        //This updates rhe repos table with the new indexing state, marking it as ready, storing the commit SHA, chunk count, and whether the index is partial.
        await markReady(repoId, commitSha, chunks.length, isPartial); // Mark the repository as successfully indexed in the database.
        
        log.info({ files: selected.length, chunks: chunks.length,commitSha: commitSha.slice(0,7), durationMs: Date.now() - startedAt }, "Indexing complete"); // Log an informational message indicating that the indexing process is complete. Include the number of files processed, the total number of chunks created, the latest commit SHA (truncated to 7 characters), and the total duration of the indexing operation in milliseconds.
    }
    catch(err){
        //If something fails during fetching, chunking, embedding or inserting, the code enters the catch block.
        try{
            await deleteChunksAtCommit(repoId, commitSha); // Delete any chunks that were created for this commit. This ensures that we don't leave partial or inconsistent data in the database if the indexing process fails.
        } catch (cleanupErr){
            // If an error occurs while trying to clean up the partial chunks, log an error message. This helps with debugging and understanding what went wrong during the cleanup process.
            log.error({ err: cleanupErr }, "Could not clean up partial chunks");
        }
        await markFailed(repoId, err instanceof Error ? err.message : String(err)); // Mark the repository's indexing state as "failed" in the database. Store the error message to provide context for why the indexing process failed. This helps with debugging and allows for retrying the indexing process later.
        log.error({ err }, "Repo indexing failed"); // Log an error message indicating that the indexing process failed. Include the error object for debugging purposes.
        throw err;
    }
}

//The complete indexRepo() function is essentially an orchestration pipeline: GitHub → compare/plan → incremental per-path swap OR full index → database update.