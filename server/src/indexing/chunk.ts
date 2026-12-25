//this file is responsible for breaking down large code files into smaller, manageable chunks that can be processed and embedded for later retrieval and comparison. The chunking process is based on configurable parameters such as the number of lines per chunk, the overlap between chunks, and the maximum number of characters allowed in each chunk. This ensures that the chunks are of a suitable size for embedding and that important context is preserved across chunks.
//Basically Dividing codes into chunks is thsi files task then db operations related to chunk happens in db folder... Most important first step into completing thew indexing perocess along with retrieval

import { env } from "../env";
//Define the variable Chunk including parameters thatw ill be required for chunking like the startline, endline and content
export type Chunk = { startLine: number; endLine: number; content: string }; // this basically decribes a chunk and its structure

//next we define the variable for default configuration required for chunking.. The default settings for doing chunking
export type ChunkOptions =  { lines: number; overlap: number; maxChars: number };

// Define the default chunking options based on environment variables... This takes the values from env.ts alltogether and we donot nned to pass values evrytime we call the chunkText function
const DEFAULTS: ChunkOptions = {
    lines:env.CHUNK_LINES,
    overlap: env.CHUNK_OVERLAP_LINES,
    maxChars: env.CHUNK_MAX_CHARS,
}

export function chunkText( text: string , options : ChunkOptions = DEFAULTS): Chunk[] { //text: Entire content of one file. options: Chunking configuration. and returns an array of Chunk objects representing the divided content of the file
    const lines= text.split(/\r?\n/); // Split the text into lines using regex to handle both Windows and Unix line endings.. basicallly splits each line of the file into an array of lines to feed to the chunking process

    if(lines[lines.length - 1]?.trim() === "") lines.pop(); // Check if the last line is empty , if then just remove the last line from being included in the chunking process. This is to avoid creating an empty chunk at the end of the file

    const chunks: Chunk[] = []; // Initialize an empty array to hold the resulting Chunks object whose type we decalred in the beginning. chunks will contain all generated chunks.
    let start = 0; //where our current chunk begins i.e in idx 0 
    //loop for each line in the array
    while (start < lines.length) { // Loop through the lines array until we reach the end of the file. This loop will continue until all lines have been processed into chunks.
        let end = start; // end points to the idx we are currently reading. It is exclusive
        let chars = 0; // chars keeps track of how many characters have been collected
        //loop for string in a single line in the array of lines
        while ( end < lines.length && end - start < options.lines) { 
            //This inner loop checks two conditions:
            // 1. Have we reached the end of the file?
            // 2. Have we reached the maximum number of lines?
            const len = Math.min(lines[end]!.length, options.maxChars ) + 1; // so basically here in idx we are checking the length of the string in that idx and comparing it with the maxChars allowed in the chunking process. We take the minimum of the two to ensure we do not exceed the maxChars limit. The +1 accounts for the newline characteri.e the single blank space character that will be added when joining lines later. This is checked fr every line in the current chunks[]
            if(chars + len > options.maxChars && end>start) break; // If adding the next line would exceed the maxChars limit and we have at least one line in the current chunk, we break out of the inner loop to finalize the current chunk.
            chars += len; // If we haven't exceeded the limit, we add the length of the current line to the chars counter. signifying that this manyy charactershave been read and added to the current chunk
            end++; // Move to the next line for the next iteration of the inner loop.
        }
        const content = lines.slice(start, end).map(line => line.slice(0, options.maxChars)).join("\n"); // Once we have determined the end of the current chunk, we slice the lines array from start to end and join them back into a single string with newline characters with each line truncated to the maximum number of characters. This forms the content of the current chunk.... Baically we convert all the seperate lines into a single string to be stored in the chunk object as a whole content in tables like repo or chunk and anywhere the chunk column is present

        if(content.trim() !== "") chunks.push({startLine: start+1, endLine: end, content}); // Check if the content of the chunk is not just whitespace. If it contains meaningful content, we proceed to create a Chunk object to be stored in the db.
        
        if(end >= lines.length) break; // If we have reached the end of the lines array, we break out of the outer loop as there are no more lines to process.
        
        start = Math.max(end - options.overlap, start+1); // Move the start index for the next chunk. We ensure that we do not go backwards by using Math.max to prevent infinite loops in cases where overlap is larger than the number of lines processed. This allows for overlapping chunks, preserving context between them.
        //basically if size of line array is 2 and lines to overlap maximum is 3 then to avoid going backwards by taking start as strt+1 since  math.max is there so  we take the max of end-overlap and start+1 so that we always move forward in the lines array
    }
    return chunks; // Return the array of Chunk objects representing the divided content of the file. This array can then be used for further processing, such as embedding or storage in a database.
}


