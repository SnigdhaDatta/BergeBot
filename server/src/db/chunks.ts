// This file is responsible for managing the database operations related to code chunks, including storing, retrieving, and updating code snippets along with their respective embeddings in the database.
//we basically comminucate with the db using this file

import { db } from "./client"; //impprting supbase client from client.ts file

// Define the structure of a chunk row in the database. This type represents a single row in the chunks table, which includes the code snippet, its embedding, and any other relevant metadata.
export type ChunkRow = {
    installation_id: number; // The ID of the installation associated with this chunk. This is used to identify which installation the chunk belongs to.
    repo_id: number; // The ID of the repository associated with this chunk. This is used to identify which repository the chunk belongs to.
    path: string; // The path of the file from which this chunk was extracted. This helps in locating the original file in the repository.
    start_line: number; // The starting line number of the chunk in the original file. This is used to identify where the chunk begins in the file.
    end_line: number; // The ending line number of the chunk in the original file. This is used to identify where the chunk ends in the file.
    content: string; // The actual content of the code chunk. This is the code snippet that has been extracted from the file.
    content_hash: string; // A hash of the content of the chunk. This is used to quickly compare chunks and determine if they are identical or have changed.
    commit_sha: string; // The commit SHA associated with this chunk. This is used to identify the specific version of the file from which the chunk was extracted.
    embedding: number[]; // The embedding vector for this chunk. This is a numerical representation of the code snippet, which can be used for similarity searches and other machine learning tasks.
}

//function to insert multiple chunk rows into the database. This function takes an array of ChunkRow objects and inserts them into the chunks table in the database. It uses the Supabase client to perform the insertion operation and handles any errors that may occur during the process.
export async function insertChunks(rows:ChunkRow[]){
    if(rows.length === 0) return; // If there are no rows to insert, exit the function early.
    const { error } =  await db.from("chunks").insert(rows); // Insert the rows into the chunks table in the database , if not then collectthe error in the error variable if any error occurs during the insertion process.
    if(error) throw new Error(`insertChunks: ${error.message}`); // If there was an error during the insertion, throw the error to be handled by the caller.
}

// Define the structure of a matched chunk. This type represents a code chunk that has been matched during a search or comparison operation, including its metadata and similarity score.
//basically the structure of the chunk rows for the matched chunks i.e. the similarity table
export type MatchedChunk = {
    id: number; // The unique identifier for the matched chunk in the database. This is used to reference the specific chunk that was matched during a search or comparison operation.
    path: string; // The path of the file from which the matched chunk was extracted. This helps in locating the original file in the repository.
    start_line: number; // The starting line number of the matched chunk in the original file. This is used to identify where the chunk begins in the file.
    end_line: number; // The ending line number of the matched chunk in the original file. This is used to identify where the chunk ends in the file.
    content: string; // The actual content of the matched code chunk. This is the code snippet that has been extracted from the file and matched during a search or comparison operation.
    similarity: number; // The similarity score between the matched chunk and the query or reference chunk. This score indicates how closely the matched chunk resembles the query or reference chunk, with higher scores indicating greater similarity.
    //cosine similarity can be from 1 to -1, where 1 means the two vectors are identical, 0 means they are orthogonal (no similarity), and -1 means they are diametrically opposed (completely dissimilar). In the context of code embeddings, a higher similarity score indicates that the matched chunk is more relevant to the query or reference chunk.
}

//function to call that match_chunk function of supabase using .rbc which basically return similar embedded code chunks to the embeded querry based on the similarity scores
export async function matchChunks(repo_id:number, queryEmbedding:number[], count:number, excludePaths:string[] = []):Promise<MatchedChunk[]>{
    const { data, error } = await db.rpc("match_chunks", {
        p_repo_id: repo_id,
        query_embedding: queryEmbedding,
        match_count: count,
        p_exclude_paths: excludePaths,
    });
    if(error) throw new Error(`matchChunks: ${error.message}`);
    return (data ?? []) as MatchedChunk[]; // data null hote pare (kono match nei), tokhon faka array dei
}


//function to delete rows pf the chunk table baaed on repo_id and file path
export async function deleteChunksForRepo(repoId:number){
    const { error } = await db.from("chunks").delete().eq("repo_id", repoId);
    if(error) throw new Error(`deleteChunksForRepo: ${error.message}`);
}

//function to delete only the chunks of ONE commit of a repo.
//Why we need it: if an indexing attempt failed halfway, it left a partial set of
//chunks for that commit. Before retrying (or before inserting again) we remove
//them so the repo never ends up with duplicate rows for the same commit.
//Example: chunks for repo 123 sha "a1b2c3d" -> deleteChunksAtCommit(123, "a1b2c3d")
export async function deleteChunksAtCommit(repoId:number, sha:string){
    const { error } = await db.from("chunks").delete().eq("repo_id", repoId).eq("commit_sha", sha);
    if(error) throw new Error(`deleteChunksAtCommit: ${error.message}`);
}

//function to delete every chunk of a repo EXCEPT the ones from the given commit.
//Why: a new index is only "activated" after all of its chunks are safely inserted.
//At that moment the previous commit's chunks become stale and we remove them.
//If indexing fails before this point, the old index is still there for reviews.
//Example: repo 123 has chunks from sha A (old) and sha B (new), keepSha = "B"
//         -> every chunk with commit_sha != "B" is deleted
export async function deleteChunksNotAtCommit(repoId:number, keepSha:string){
    const { error } = await db.from("chunks").delete().eq("repo_id", repoId).neq("commit_sha", keepSha);
    if(error) throw new Error(`deleteChunksNotAtCommit: ${error.message}`);
}

// Delete chunks for specific file paths (used during incremental re-indexing).
// Batched in 50s so the PostgREST URL query string never gets too long.
export async function deleteChunksForPaths(repoId: number, paths: string[]) {
    if(paths.length === 0) return; // If there are no paths provided, we simply return without doing anything. This is a safeguard against unnecessary database operations.
    for(let i=0;i<paths.length;i+=50){ // We process the paths in batches of 50 to avoid creating a URL query string that is too long for PostgREST to handle. This loop increments by 50 each time, effectively creating chunks of paths.
        const batch = paths.slice(i,i+50); // Create a batch of up to 50 paths from the original array. This slice operation takes a subset of the paths array for processing in the current iteration.
        const {error} = await db.from("chunks").delete().eq("repo_id",repoId).in("path",batch); // We perform the delete operation on the "chunks" table in the database. We filter by the repo_id and ensure that we only delete chunks whose path is in the current batch of paths. The .in() method allows us to specify multiple values for the path column.

        if(error) throw error; // If there is an error during the database operation, we throw the error to be handled by the calling function. This ensures that any issues are surfaced and can be addressed appropriately.

    }
}

//function to count exact amount of chunks there are for a repo in the chunks table (used by markReady after incremental updates). 
export async function countChunksForRepo(repoId:number):Promise<number>{
    const { count, error } = await db.from("chunks").select("*", { count: "exact", head: true}).eq("repo_id", repoId); // We perform a select operation on the "chunks" table, filtering by the specified repo_id. The { count: "exact", head: true } options tell Supabase to return an exact count of the matching rows without returning the actual data. This is efficient for counting rows without retrieving unnecessary data.

    if(error) throw new Error(`countChunksForRepo: ${error.message}`); // If there is an error during the database operation, we throw the error to be handled by the calling function. This ensures that any issues are surfaced and can be addressed appropriately.
    return count ?? 0; // We return the count of chunks for the specified repo. If the count is null or undefined (which shouldn't happen in normal circumstances), we return 0 as a fallback value.
}

// Delete all code chunks belonging to an uninstalled GitHub App installation
export  async function deleteChunksForInstallation(installationId:number){
    const { error } = await db.from("chunks").delete().eq("installation_id", installationId); // We perform a delete operation on the "chunks" table, filtering by the specified installation_id. This removes all code chunks associated with the given GitHub App installation.
    if(error) throw new Error(`deleteChunksForInstallation: ${error.message}`); // If there is an error during the database operation, we throw the error to be handled by the calling function. This ensures that any issues are surfaced and can be addressed appropriately.
}
