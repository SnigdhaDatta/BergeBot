// Incremental Index Updates (Compare API + Per-Path Chunk Replacement).

//   How it works (and why it's safe)

//   • Instead of re-embedding all 500 files on every push to main, BergeBot asks GitHub's Compare API (indexed_sha...head_sha) for only what changed since the last indexed commit.
//   • Unchanged files stay in chunks at their older commit_sha (your server/supabase/0005_match_exclude.sql match_chunks function already has no commit_sha filter, so they keep working).
//   • Changed/renamed/deleted paths get their old chunks deleted and new chunks inserted.
//   • Fail-safe: If embeddings fail before DB writes, nothing is deleted. If compare fails (e.g. force-push, missing SHA, diverged history, or too many files), it automatically falls back to a
//   full index.


export const MAX_INCREMENTAL_FILES = 100; // If more than this many files changed, we fall back to a full index. This is to avoid hitting GitHub's Compare API limits and to avoid overloading the indexing queue with too many jobs at once.

// Define the type for the input to the index decision function
export type RepoIndexInput = {
    index_status: string;
    indexed_sha: string | null;
} | null;  // null means the repo has never been indexed before, so we need to do a full index.

export type IndexMode = "skip" | "try_incremental" | "full"; // skip = don't index, try_incremental = try to do an incremental index, full = do a full index

// Decide whether to skip, try incremental, or do a full index based on the repo's index status and the head SHA of the default branch.
export function decideIndexMode(before: RepoIndexInput, headSha: string): IndexMode {
    if (!before || !before.indexed_sha) return "full"; // If the repo has never been indexed before, we need to do a full index.
    if(before.index_status!== "ready") return "full"; // If the repo is not ready for indexing, we need to do a full index.
    if(before.indexed_sha === headSha) return "skip"; // If the repo is already indexed at the head SHA, we can skip indexing.
    return "try_incremental"; // Otherwise, we can try to do an incremental index.
}

// Define the type for the output of the compare API call
export type CompareFile={
    filename:string;
    status:string; // "added" | "removed" | "modified" | "renamed" | "copied" | "changed"
    sha?:string|null;
    previous_filename?:string|null;
}

// Decide whether to do a full index, incremental index, or skip indexing based on the compare API results and the repo's index status.
export type IncrementalPlan= | {kind:"full"; reason:string} | {kind:"noop"} | {kind:"incremental"; deletePaths:string[]; upsertFiles:{ path:string; sha:string } []};


export function planCompareChanges(status:string,files:CompareFile[],isIgnored:(path:string)=>boolean,maxFiles:number=MAX_INCREMENTAL_FILES):IncrementalPlan{
    if(status==="diverged" || status==="behind") return {kind:"full",reason:`compare_status_${status}`}; // If the compare API says the branches have diverged or the head is behind the indexed SHA, we need to do a full index. in easy words during force-push or history rewrite we can't do incremental indexing because we can't trust the compare API results, so we need to do a full index. this is true whiole rebasing too, because the compare API will say "diverged" if the head is rebased onto a different commit than the indexed SHA.
     
    if(files.length === 0) return {kind:"noop"}; // If there are no changed files, we can skip indexing.

    if(files.length > maxFiles) return {kind:"full",reason:`too_many_files of size ${files.length}`}; // If there are too many changed files, we need to do a full index.

    const deleteFiles = new Set<string>(); // Paths to delete from the index (for removed or renamed files)
    const upsertFiles = new Map<string,string>(); // Paths to upsert i.e. insert or update into the index (for added or modified files)

    for(const f of files){
        deleteFiles.add(f.filename); // Any changed/removed/renamed file must have its old chunks cleared so adding the file path  to the delete files set. This is safe because if the file was renamed, we will also add the new path to the upsertFiles map, and if it was removed, we won't add it to the upsertFiles map.

        if(f.status ==="renamed" && f.previous_filename) deleteFiles.add(f.previous_filename); // If the file was renamed, we also need to delete the old path from the index.

        if(f.status === "removed") continue; // If the file was removed, we don't need to upsert it.
        if(isIgnored(f.filename)) continue; // If the file is ignored, we don't need to upsert it.
        if(!f.sha) continue; // If the file has no SHA, we can't upsert it.

        upsertFiles.set(f.filename,f.sha); // Otherwise, we need to upsert the file into the index.
    }
    return { kind:"incremental", deletePaths:[...deleteFiles], upsertFiles:[...upsertFiles.entries()].map(([path,sha])=>({path,sha}))}; // Return the incremental plan with the paths to delete and the files to upsert. In files to upsert, we are converting the map to an array of objects with path and sha properties.upsertfiles key will hv an object as value containing path and sha for each file that needs to be upserted into the index.
}