// This is the most important new file in retrieval implementation.
// Its job is to:
// 1. Extract the added code from the PR diff.
// 2. Build search queries.
// 3. Generate query embeddings.
// 4. Search Supabase.
// 5. Combine results from multiple queries.
// 6. Remove duplicate and irrelevant chunks.
// 7. Return the final related-code array.

import { env } from "../env";
import { embedQuery } from "../indexing/embed";
import { getRepoIndexState } from "../db/repos";
import { matchChunks, type MatchedChunk } from "../db/chunks";
import type { ChangedFile } from "../github/files";

export type RelatedChunk = MatchedChunk;

export function extractAddedCode(patch: string): string {
    return patch.split("\n").filter(line => line.startsWith("+")).map(line => line.slice(1)).join("\n"); // Extract added lines from the patch by filtering lines that start with '+' and removing the '+' character and then joing them all in a string that we splitted in an array via split("\n").
}

//function to Construct the search query... the querry that we also wanna send to gemini's model for extra context
export function buildSearchQueries(file: ChangedFile): string | null {
    const addedCode = extractAddedCode(file.patch).trim();
    if (addedCode === "") return null; // if there is no added lines return null
    return `${file.fileName}\n${addedCode}`.slice(0, env.RETRIEVAL_QUERY_CHARS); // Limit the query to a maximum number of characters defined by env.RETRIEVAL_QUERY_CHARS 
}


// Imagine we have five changed files. We generate five queries. Each query asks Supabase for five relevant chunks.
// So we can receive up to: 5 * 5 = 25  candidate chunks
// But we don't want to put all 25 into the AI prompt. Some might be duplicates, some might be irrelevant, and some might be too large.
// That's why we need selectChunks().

export type selectOptions = { minSimilarity: number; maxChunks: number; maxChars: number }; //These options define our selection limits.
export function selectChunks(candidates: MatchedChunk[], options: selectOptions): MatchedChunk[] { //function to slect the best chunks matcheing the selct options from among the whole candidate chunks
    const best= new Map<number, MatchedChunk>(); // Map to store the matched chunks with their chunk IDs as keys and the MatchedChunk objects as values.

    for( const c of candidates){ //Iterate through each candidate chunk
        const prev = best.get(c.id); // Check if we already have a chunk with the same ID in the best map.
        if(!prev || c.similarity > prev.similarity){ // If we don't have a previous chunk or if the current chunk has a higher similarity score than the previous one, we update the best map with the current chunk.
            best.set(c.id, c);
        }
    }

    const sorted = [...best.values()].filter(c => c.similarity >= options.minSimilarity).sort((a, b) => b.similarity - a.similarity); // Filter the best chunks to only include those with a similarity score greater than or equal to the minimum similarity defined in the options. Then sort them in descending order based on their similarity scores.

    const picked : MatchedChunk[] = []; // Array to store the selected chunks that meet the selection criteria above.

    let chars = 0; // Variable to keep track of the total number of characters in the selected chunks.
        
    for( const c of sorted){
        if(picked.length >= options.maxChunks) break; // If we have already selected the maximum number of chunks defined in the options, we stop selecting more chunks.
        if(chars + c.content.length > options.maxChars) continue; // If adding the current chunk's content would exceed the maximum character limit defined in the options, we skip this chunk and continue to the next one.
        picked.push(c); // Add the current chunk to the picked array.
        chars += c.content.length; // Update the total character count with the length of the current chunk's content.
    }
    return picked;
}


//The main function that connects everything, this below function basically calls the above 3 functions and connects them in the architectuer
export async function findRelatedCode(repoId:number, files:ChangedFile[]):Promise<RelatedChunk[]>{
    if(!env.RETRIEVAL_ENABLED) return []; // If retrieval is disabled in the environment variables, we return an empty array.

    const indexState = await getRepoIndexState(repoId); // Get the current index state for the specified repository from the database.
    if(!indexState || indexState.indexed_sha === null) return []; // If there is no index state or if the indexed SHA is null, we return an empty array.

    // Build search queries for the changed files, sort them by the total number of additions and deletions in descending order like  files with huge changes in the first followeing lesser changed file, take the top files defined by env.RETRIEVAL_MAX_QUERIES( i.e take the top 5 most hugge change containing file), build search queries for each file, and filter out any null queries.
    const queries = [...files].sort((a,b) => b.additions + b.deletions - (a.additions + a .deletions)).slice(0, env.RETRIEVAL_MAX_QUERIES).map(file => buildSearchQueries(file)).filter((q): q is string => q !== null); // Sort the changed files by the total number of additions and deletions in descending order, take the top files defined by env.RETRIEVAL_MAX_QUERIES, build search queries for each file, and filter out any null queries.
    const changedPaths = files.map(f => f.fileName);

    if (queries.length === 0) return []; // If there are no valid queries, we return an empty array. like If all changed files were deletion-only changes, there is nothing useful to search for.    
    const perQuery=await Promise.all(queries.map(async (q)=> matchChunks(repoId, await embedQuery(q),env.RETRIEVAL_TOP_K, changedPaths))); // For each query, we generate an embedding using embedQuery, then search for matching chunks in the database using matchChunks. We limit the number of matching chunks returned per query to env.RETRIEVAL_TOP_K. We use Promise.all to run these searches concurrently.

    // Finally, we call selectChunks to filter and select the best matching chunks from the candidates returned by matchChunks. We apply the selection criteria defined in the options, including minimum similarity, maximum number of chunks, and maximum total characters. The final result is an array of RelatedChunk objects that represent the most relevant code chunks related to the changed files in the pull request.
    return selectChunks(perQuery.flat(),{
        minSimilarity: env.RETRIEVAL_MIN_SIMILARITY,
        maxChunks: env.RETRIEVAL_MAX_CHUNKS,
        maxChars: env.RETRIEVAL_MAX_CHARS
    })
}