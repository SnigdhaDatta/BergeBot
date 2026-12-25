import { z } from "zod";

const schema = z.object({
  PORT: z.coerce.number().int().positive(),
  GITHUB_PRIVATE_KEY_PATH: z.string().min(1),
  GITHUB_WEBHOOK_SECRET: z.string().min(1),
  GITHUB_APP_ID: z.string().min(1),
  GOOGLE_GENERATIVE_AI_API_KEY: z.string().min(1),
  GEMINI_MODEL: z.string().min(1),
  RedisPort: z.coerce.number().int().positive(),
  ENVIRONMENT: z.enum(["development", "test", "production"]).default("development"),
  REVIEWS_PER_MINUTE: z.coerce.number().int().positive().default(10),

  // ---- Tuning knobs (per-deployment). Open-source users eigulo .env diye bodlate parbe ----
  // Ekshathe koyta review cholbe. Example: 2 -> 2 ta PR ekshathe, 3rd queue te
  REVIEW_CONCURRENCY: z.coerce.number().int().min(1).max(20).default(2),
  // Ekta job max koybar chesta hobe. Example: 3 -> prothom + 2 retry
  REVIEW_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(3),
  // Retry er prothom delay (ms), pore double hoy. Example: 10000 -> 10s, 20s, 40s
  REVIEW_BACKOFF_MS: z.coerce.number().int().min(1_000).max(300_000).default(10_000),
  // Ekta PR e max koyta file review hobe. Example: 40 -> 45 file er PR e 5 ta bad
  MAX_FILES: z.coerce.number().int().min(1).max(200).default(40),
  // Ekta file er diff max koto character (tar beshi hole diff ta kete jay). Example: 20000
  MAX_FILE_PATCH_CHARS: z.coerce.number().int().min(1_000).max(60_000).default(20_000),
  // Shob file er diff mile max koto character. prompt.ts er 60_000 cap er niche thakte hobe,
  // noyto budget e rakha file-o prompt e kete jabe. Example: 45000
  MAX_PATCH_CHARS: z.coerce.number().int().min(1_000).max(60_000).default(45_000),
  // Ekta LLM call max koto khon cholbe. Example: 90000 -> 90s por chhere dey
  LLM_TIMEOUT_MS: z.coerce.number().int().min(10_000).max(300_000).default(90_000),
  SUPABASE_URL: z.url().min(1),
  SUPABASE_SECRET_KEY: z.string().min(1),
  // Logging
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
  ERROR_MAX_CHARS: z.coerce.number().int().positive().default(300),
  // Configuration
  CONFIG_MAX_BYTES: z.coerce.number().int().positive().default(10_000),
  CONFIG_MAX_PATTERNS: z.coerce.number().int().positive().default(50),
  CONFIG_MAX_PATTERN_LENGTH: z.coerce.number().int().positive().default(200),
  // Embedding speccific configurations
  EMBEDDING_MODEL: z.string().default("gemini-embedding-001"), // The embedding model name. Example: "gemini-embedding-001"
  EMBEDDING_DIMENSIONS: z.coerce.number().int().positive().default(768), // The number of dimensions in the embedding vector. This should match the model's output size.
  EMBED_MAX_PARALLEL_CALLS: z.coerce.number().int().positive().default(1), // Keep 1 on Gemini free tier to stay under embed TPM limits.
  EMBED_BATCH_SIZE: z.coerce.number().int().positive().default(20), // Chunks per batch (20 stays safely under Gemini free-tier 30k embed TPM).
  EMBED_BATCH_DELAY_MS: z.coerce.number().int().min(0).default(20_000), // Pause between embedding batches (ms); set 0 on Gemini paid tier.
  //chunking configurations
  CHUNK_LINES: z.coerce.number().int().positive().default(60), // The number of lines to include in each chunk. This can help control the size of each chunk and ensure that it fits within the model's input limits.
  CHUNK_OVERLAP_LINES: z.coerce.number().int().min(0).default(10), // The number of lines to overlap between chunks. 0 is allowed (no overlap). This helps keep context across chunk borders.
  CHUNK_MAX_CHARS: z.coerce.number().int().positive().default(4000), // The maximum number of characters to include in each chunk. This can help control the size of each chunk and ensure that it fits within the model's input limits.
  //Indexing configurations
  INDEX_MAX_FILES: z.coerce.number().int().positive().default(500), // The maximum number of files to index. This can help control the size of the index and ensure that it fits within the model's input limits.
  INDEX_MAX_FILE_BYTES: z.coerce.number().int().positive().default(100_000), // The maximum size of each file to index. This can help control the size of the index and ensure that biggegr or lengthy aren't indexed only.
  INDEX_FETCH_CONCURRENCY: z.coerce.number().int().positive().default(5), // The maximum number of concurrent fetches to make when indexing files. This can help speed up processing when indexing multiple files.
  INDEX_CONCURRENCY: z.coerce.number().int().positive().default(1), // The maximum number of concurrent indexing operations to perform. This can help speed up processing when indexing multiple files.
  INDEX_ATTEMPTS: z.coerce.number().int().positive().default(2), // The maximum number of attempts to make when indexing a file. This can help ensure that files are indexed successfully even if there are temporary issues.
  INDEX_BACKOFF_MS: z.coerce.number().int().positive().default(30_000), // The initial backoff time (in milliseconds) to use when retrying indexing operations. This can help ensure that indexing operations are retried with increasing delays in case of failures.
  INDEX_KEEP_FAILED_SECONDS: z.coerce.number().int().positive().default(604_800), // The number of seconds to keep failed indexing attempts in the system. This can help ensure that failed attempts are not retried indefinitely and that resources are freed up for successful indexing operations.
  //Retrieval configurations
  // z.coerce.boolean() e "false" string o true hoye jay, tai enum + transform
  // For example:
  // RETRIEVAL_ENABLED=false
  //
  // The value initially comes in as the string "false".
  //
  // We transform it:
  // "false" === "true"
  //
  // Result:
  // false
  //
  // Similarly:
  // "true" === "true"
  //
  // Result:
  // true
  //
  // This gives us an actual boolean.
  //
  // The final value can be used like this:
  // if (!env.RETRIEVAL_ENABLED) {
  //   return [];
  // }
  //
  // When retrieval is disabled, no related-code search happens.
  RETRIEVAL_ENABLED: z.enum(["true", "false"]).default("true").transform((v) => v === "true"), // Whether retrieval is enabled. If false, retrieval will be disabled and no retrieval operations will be performed. else if true then performed 
  RETRIEVAL_MAX_QUERIES: z.coerce.number().int().positive().default(5),  // Maximum PR files used to generate search queries
  RETRIEVAL_QUERY_CHARS: z.coerce.number().int().positive().default(2000), // Maximum characters in one query
  RETRIEVAL_TOP_K: z.coerce.number().int().positive().default(5), // Maximum matching chunks returned per query
  RETRIEVAL_MAX_CHUNKS: z.coerce.number().int().positive().default(8), // Maximum chunks added to the final prompt
  RETRIEVAL_MAX_CHARS: z.coerce.number().int().positive().default(12_000), // Maximum total related-code characters
  RETRIEVAL_MIN_SIMILARITY: z.coerce.number().min(0).max(1).default(0.5), // Minimum similarity score accepted


}).refine((e)=> e.CHUNK_OVERLAP_LINES < e.CHUNK_LINES, { // Ensure that CHUNK_OVERLAP_LINES is less than CHUNK_LINES always
  message: "CHUNK_OVERLAP_LINES must be less than  CHUNK_LINES",
});

const parsed = schema.safeParse(Bun.env);

if (!parsed.success) {
  console.error(
    `Invalid environment variables:\n\n${z.prettifyError(parsed.error)}\n\nSee .env.example for the expected variables.`,
  );
  process.exit(1);
}

export const env = parsed.data;
