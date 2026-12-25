//this file is responsible for communication with repo table in the db.. Basically for performind db operations in the repo table like inserting, updating, deleting and fetching repo data from the db. This file is used by the indexing worker to perform db operations on the repo table.

import { env } from "../env";
import { db } from "./client"; //importing supabase client from client.ts file
import { log } from "../logger";

export const INDEX_STALE_MINUTES = 30;

// Basically structure of variable defining of an object whic isused to see the indexing state of a particular repo from the table repo
// This is a TypeScript type describing the information we retrieve from the repos table.
export type RepoIndexState = {
  index_status: string;
  indexed_sha: string | null;
  index_started_at: string | null;
  index_partial: boolean;
};

// Pure helper (easy to unit test): true if status is "indexing" for longer than 30 mins
// (or has no index_started_at timestamp at all, e.g. legacy stuck row).
export function isStaleIndexing(
  row: Pick<RepoIndexState, "index_status" | "index_started_at">,
  nowMs = Date.now(),
): boolean {
  if (row.index_status !== "indexing") return false;
  if (!row.index_started_at) return true; // Legacy stuck row with no start timestamp should recover too
  return (
    //basically here nowms is the current time in milliseconds and new Date(row.index_started_at).getTime() is the time when the indexing process started in milliseconds. So we are checking if the difference between the current time and the time when the indexing process started is greater than 30 minutes (INDEX_STALE_MINUTES * 60_000). If it is, then we return true indicating that the indexing process has been running for more than 30 minutes and may be stale or stuck. Otherwise, we return false indicating that the indexing process is either not in progress or is still within the acceptable time frame.
    (nowMs - new Date(row.index_started_at).getTime()) > INDEX_STALE_MINUTES * 60_000 // this returns true if the indexing process has been running for more than 30 minutes, indicating that it may be stale and potentially stuck. Otherwise, it returns false, indicating that the indexing process is either not in progress or is still within the acceptable time frame.
  );
}

//this is the function to get the RepoIndexState defined above from repo table of a particular repo based on the repo_id and installation_id. This function is used to check the indexing state of a repo before performing any indexing operations on it.
export async function getRepoIndexState(
  repoId: number,
): Promise<RepoIndexState | null> {
  const { data, error } = await db
    .from("repos") //.from("repos") selects the table
    .select("index_status, indexed_sha, index_started_at, index_partial") //.select(...) specifies which columns to retrieve
    .eq("repo_id", repoId) // .eq("repo_id", repoId) adds an equality filter.
    .maybeSingle(); //.maybeSingle() means we expect zero or one row; no row is represented as null
  if (error) throw new Error(`getRepoIndexState: ${error.message}`); // If there was an error during the query, throw an error with a message that includes the function name and the error message from Supabase.
  return data as RepoIndexState | null; // Return the retrieved data, cast to the RepoIndexState type. If no row was found, this will be null.
}

//function to check whwther a repo needs indexing
export async function needsIndex(repoId: number): Promise<boolean> {
  const row = await getRepoIndexState(repoId); // Call getRepoIndexState to retrieve the current indexing state of the specified repository.
  return !row || row.index_status === "none" || row.index_status === "failed" || isStaleIndexing(row); // Return true if the repository does not exist in the database (row is null) or if its index_status is "none" or "failed" or is having a stale indexing process, indicating that it needs indexing.
}

//function to mark a repo as indexing in the repo table of the db. This function is used to update the index_status of a repository to "indexing" when the indexing process starts.
//this function runs when the wokrker starts indexing a repo
export async function markIndexing(data: {
  repo_id: number;
  installationId: number;
  owner: string;
  repo: string;
}) {
  const { error } = await db.from("repos").upsert(
    {
      // upsert means - If the repository record doesn't exist, insert a new row. If it already exists, update the conflicting row.
      repo_id: data.repo_id,
      installation_id: data.installationId,
      owner: data.owner,
      repo: data.repo,
      index_status: "indexing",
      index_started_at: new Date().toISOString(), // Store the current timestamp in ISO format to indicate when the indexing process started. This is useful for tracking and auditing purposes.
      index_error: null, //We clear the previous error message because a new indexing attempt is starting
    },
    { onConflict: "repo_id" }, // This tells Supabase that a conflict on repo_id should be handled through an update. If a row with the same repo_id already exists, it should be updated with the new values instead of inserting a new row. This is useful for ensuring that we don't create duplicate entries for the same repository.
  );
  if (error) throw new Error(`markIndexing: ${error.message}`); // If there was an error during the upsert operation, throw an error with a message that includes the function name and the error message from Supabase.
}

//function to mark a repo as ready in the repo table of the db. This function is used to update the index_status of a repository to "ready" when the indexing process is completed successfully.
//This runs after successful indexing.
export async function markReady(
  repoId: number,
  sha: string,
  chunkCount: number,
  partial = false,
) {
  const { error } = await db
    .from("repos")
    .update({
      //update the repo table with the new values for index_status, indexed_sha and chunk_count
      index_status: "ready",
      indexed_sha: sha,
      indexed_at: new Date().toISOString(), // Store the current timestamp in ISO format to indicate when the repository was successfully indexed. This is useful for tracking and auditing purposes.
      index_started_at: null, // Clear the index_started_at timestamp since the indexing process has completed successfully.
      index_partial: partial,
      chunk_count: chunkCount,
      index_error: null, // Clear any previous error message since the indexing was successful.
    })
    .eq("repo_id", repoId);
  if (error) throw new Error(`markReady: ${error.message}`);
}

//function to execute when a repo's indexing process has failed ...  so basically need to update the index_status value to "failed" and also store the error message in the index_error instead of null in the repo table of the db .
export async function markFailed(repoId: number, errorMessage: string) {
  const { error } = await db
    .from("repos")
    .update({
      index_status: "failed",
      index_started_at: null, // Clear the index_started_at timestamp since the indexing process has failed.
      index_error: errorMessage.slice(0, env.ERROR_MAX_CHARS),
    }) // Store only the first ERROR_MAX_CHARS characters of the error message to avoid exceeding database column limits. This ensures that we capture the essence of the error without risking truncation or database errors.
    .eq("repo_id", repoId);
  // We do NOT throw here. markFailed() is called inside indexRepo's catch block,
  // so throwing would replace the original indexing error with a DB error and
  // hide the real reason. We just log it.
  if (error) log.error({ repoId, err: error }, "markFailed failed");
}

// Delete all repo index state rows for an installation (keeps installations + reviews history)
export async function deleteReposForInstallation(installationId: number) {
    const { error } = await db.from("repos").delete().eq("installation_id", installationId); // We perform a delete operation on the "repos" table, filtering by the specified installation_id. This removes all repository index state rows associated with the given GitHub App installation.
    if (error) throw new Error(`deleteReposForInstallation: ${error.message}`); // If there is an error during the database operation, we throw the error to be handled by the calling function. This ensures that any issues are surfaced and can be addressed appropriately.
}

// Delete a single repo's index state row (when removed from an installation)
export async function deleteRepo(repoId: number) {
    const { error } = await db.from("repos").delete().eq("repo_id", repoId); // We perform a delete operation on the "repos" table, filtering by the specified repo_id. This removes the repository index state row associated with the given repository.
    if (error) throw new Error(`deleteRepo: ${error.message}`); // If there is an error during the database operation, we throw the error to be handled by the calling function. This ensures that any issues are surfaced and can be addressed appropriately.
}
