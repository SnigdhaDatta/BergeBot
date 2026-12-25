//This file is reposnsible for onverting text into emebeddings and transform each chunk of code into a vector representation that can be stored in the database for later retrieval and comparison. The embedding model used is specified in the environment variables, and the number of dimensions in the embedding vector is also configurable. The maximum number of parallel embedding calls can be adjusted to optimize performance when processing multiple chunks.

import { embed, embedMany } from "ai";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { env } from "../env";

const google = createGoogleGenerativeAI({
  apiKey: env.GOOGLE_GENERATIVE_AI_API_KEY,
});

//function to check the dimension size of a single vector i.e the length of the embed vector is same as the expected dimension size specified in the environment variables. If not, it throws an error with a message indicating the mismatch.
function assertSize(vector:number[]){
    if(vector.length !== env.EMBEDDING_DIMENSIONS){
        throw new Error(`Embedding size ${vector.length}, expected ${env.EMBEDDING_DIMENSIONS}`);
    }
}

//function to create embeddings of code chunks i.e converting any changed code into a vector representation that can be stored in the database for later retrieval and comparison. It takes an array of code chunks as input and returns an array of embeddings. The function uses the embedMany method from the ai library to create embeddings for multiple chunks in parallel, and it checks the size of each embedding to ensure it matches the expected dimension size.
export async function embedDocuments(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];
    //embedMany() means we embed multiple pieces of text
    const { embeddings } = await embedMany({
        model: google.embeddingModel(env.EMBEDDING_MODEL),
        values: texts, // value means whats kind of input we are providing to the embedding model. In this case, we are providing an array of text chunks that we want to convert into embeddings, hence we gave text as the input value.
        maxParallelCalls: env.EMBED_MAX_PARALLEL_CALLS,
        //providerOptions is used to specify additional options for the embedding provider. In this case, we are specifying options for the Google Generative AI provider, including the output dimensionality and task type for the embeddings.
        providerOptions: {
            google: {
                outputDimensionality: env.EMBEDDING_DIMENSIONS, //outputDimensionality ensures we request 768 dimensions (spelling must match the SDK option exactly)
                taskType: "RETRIEVAL_DOCUMENT", //taskType specifies the type of task for which the embeddings are being generated. In this case, it is set to "RETRIEVAL_DOCUMENT", indicating that the embeddings are intended for document retrieval tasks, such as searching and comparing documents based on their vector representations.
            },
        },
        abortSignal: AbortSignal.timeout(env.LLM_TIMEOUT_MS), //abortSignal is used to set a timeout for the embedding process. If the embedding process takes longer than the specified time (in milliseconds), it will be aborted to prevent hanging or long-running operations.
    });
    embeddings.forEach(assertSize); // Check if each embedding size matches the expected dimensions
    return embeddings;
}



export async function embedQuery(text: string): Promise<number[]> {
    const { embedding } = await embed({
        model : google.embeddingModel(env.EMBEDDING_MODEL),
        value : text, // since one querry embedding has option name is value instead of values
        //also since embed function used hence no need to specify maxParallelCalls as we are only embedding one query at a time
        providerOptions: {
            google: {
                outputDimensionality: env.EMBEDDING_DIMENSIONS,
                taskType: "CODE_RETRIEVAL_QUERY", //taskType specifies the type of task for which the embeddings are being generated. In this case, it is set to "CODE_RETRIEVAL_QUERY", indicating that the embedding is intended for code retrieval tasks, such as searching and comparing code snippets based on their vector representations.
            },
        },
        abortSignal: AbortSignal.timeout(env.LLM_TIMEOUT_MS),
    });
    assertSize(embedding); // Check if the embedding size matches the expected dimensions
    return embedding;
}
