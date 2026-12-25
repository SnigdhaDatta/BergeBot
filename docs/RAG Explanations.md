# RAG Notes

## 1. What are we building?

We are building a GitHub Pull Request (PR) review bot. When a developer opens a PR, the bot reviews the changed code.

For example, a developer changes `src/cart/total.ts` to update how the cart calculates its total. The changed code might call:

```ts
const total = calculateTotal(items);
```

But the `calculateTotal()` function could rely on code in other files, such as:

```text
src/cart/total.ts
src/cart/discount.ts
src/utils/currency.ts
```

If the bot only looks at the changed file, it may not understand what `calculateTotal()` does or whether the change affects other parts of the application.

Milestones M9-M13 are designed to solve this problem. The bot needs to understand relevant parts of the codebase, not just the lines changed in a PR.

## 2. What is RAG, and why do we need it?

**RAG** stands for **Retrieval-Augmented Generation**:

- **Retrieval:** Find relevant information from the repository.
- **Generation:** Give that information to an AI model so it can generate a better review.

Suppose we ask the bot, "Where is the order total calculated?" Rather than sending the entire repository to Gemini, we:

1. Store pieces of the repository in a database.
2. Convert those pieces into numerical representations called **embeddings**.
3. Convert the question into an embedding.
4. Find the code pieces most closely related to the question.
5. Send those pieces to the AI model as additional context.

That is RAG.

### Without RAG and with RAG

| Without RAG | With RAG |
| --- | --- |
| The AI reviewer sees only the GitHub PR's changed files. | The repository is indexed and searched for relevant code. |
| Context is limited. Related functions, dependencies, and existing logic may be missed. | Relevant chunks and embeddings are stored in Supabase using pgvector. |
| The review may miss important surrounding code. | Semantic retrieval provides Gemini with code context for the review. |

## 3. Understanding the five milestones

M9 is not the entire RAG system. It is the foundation for the next four milestones.

| Milestone | What we're doing | Why |
| --- | --- | --- |
| M9 | Build the database, embeddings, and retrieval test. | Establish the foundation. |
| M10 | Index the entire repository. | Make repository code searchable. |
| M11 | Connect retrieval to PR reviews. | Give the AI relevant code context. |
| M12 | Update and delete indexed code. | Keep the index synchronized. |
| M13 | Improve retrieval using advanced techniques. | Get more accurate results. |

Think of it like building a library:

- **M9:** Build the shelves and search system.
- **M10:** Put all the books on the shelves.
- **M11:** Let people find relevant books.
- **M12:** Replace outdated books and remove deleted ones.
- **M13:** Make the search smarter.

The rest of this document explains what M9 created.

## 4. M9 architecture

M9 has four major parts:

| Part | File | Purpose |
| --- | --- | --- |
| Database | `supabase/0003_chunks.sql` | Stores code chunks and embeddings. |
| Embeddings | `embed.ts` | Converts code and queries into vectors. |
| Database operations | `chunks.ts` | Inserts, searches, and deletes chunks. |
| Testing | `try-embeddings.ts` | Checks whether retrieval works. |

Together, these provide a foundation for semantic code search and milestones M10-M13.

## 5. Database: `supabase/0003_chunks.sql`

Before M9, the database could store things like installations and reviews, but it did not have a dedicated place for repository code chunks and their embeddings. M9 adds that table.

### 5.1 What is pgvector?

- **PostgreSQL** is a relational database.
- **Supabase** provides a managed PostgreSQL database.
- **pgvector** is a PostgreSQL extension for storing and comparing vectors (arrays of numbers).

AI embeddings are numerical arrays. pgvector lets PostgreSQL store them and compare them for similarity. For example:

```text
"Calculate order total"
          |
          v
[0.12, 0.83, 0.42, 0.91, ...]
```

The array is an embedding.

### 5.2 Why create a `chunks` table?

A repository can contain hundreds or thousands of files. Instead of storing the entire repository as one large piece of text, we divide its code into smaller pieces called **chunks**. Each chunk is stored as a row in the `chunks` table.

Illustrative example:

```text
my-project/
  src/
    total.ts       -> chunks for lines 1-30 and 31-60
    discount.ts    -> a chunk for lines 1-25
    email.ts       -> a chunk for lines 1-20
```

Actual chunk sizes and boundaries will be implemented in M10.

### 5.3 Understanding the table columns

The SQL defines a table similar to:

```sql
create table public.chunks (
  id bigint generated always as identity primary key,
  installation_id bigint not null references
    public.installations (installation_id) on delete cascade,
  repo_id bigint not null,
  path text not null,
  start_line integer not null,
  end_line integer not null,
  content text not null,
  content_hash text not null,
  commit_sha text not null,
  embedding extensions.vector(768) not null,
  created_at timestamptz not null default now()
);
```

| Column | Why it is needed |
| --- | --- |
| `id` | Unique ID for every chunk. |
| `installation_id` | Identifies which GitHub installation owns the chunk. |
| `repo_id` | Identifies the repository. |
| `path` | Identifies the file the code came from. |
| `start_line` | Starting line number. |
| `end_line` | Ending line number. |
| `content` | The code stored in the chunk. |
| `content_hash` | Detects whether the code content has changed. |
| `commit_sha` | Identifies the Git commit from which the code was indexed. |
| `embedding` | Numerical representation of the code. |
| `created_at` | When the chunk was stored. |

#### Why store both content and embedding?

- `content` provides the actual code to show Gemini.
- `embedding` helps find relevant code without comparing every snippet word by word.

If we stored only embeddings, we could find similar code but would not have the original code available to send to Gemini.

#### Why store `content_hash`?

Suppose a developer changes:

```ts
return price * quantity;
```

to:

```ts
return price * quantity * 1.18;
```

We calculate a SHA-256 hash of the content. If the hash changes, the old chunk no longer exactly represents the new code. This will be useful in M12, when we re-index only changed files instead of processing the entire repository again.

#### Why store `commit_sha`?

Every Git commit has a unique SHA identifier. Storing it tells us which version of the repository a chunk belongs to and helps us track how fresh the indexed code is.

#### Why use `vector(768)`?

The Gemini embedding model can produce embeddings with different dimensions. This design selects 768 dimensions:

- Gemini's default output is 3,072 dimensions.
- Google supports reduced output dimensions such as 1,536 and 768.
- pgvector's standard vector indexes support up to 2,000 dimensions.
- 768 dimensions use less storage than 3,072.

The database therefore expects exactly 768 numbers per embedding. A 3,072-dimensional vector cannot be inserted into a `vector(768)` column. The `assertSize()` function in `embed.ts` checks the dimensions before insertion.

#### Why create an index on `(repo_id, path)`?

```sql
create index chunks_repo_path_idx
on public.chunks (repo_id, path);
```

If there are 100,000 chunks across repositories, this index helps quickly find chunks for a particular repository and file. It will also help when updating a file: we can find and delete its old chunks before inserting new ones.

#### Why not create an HNSW vector index?

HNSW is a technique for approximate nearest-neighbor vector search. It can make searches faster on large datasets, but it has a trade-off: when a query filters by `repo_id`, an approximate vector index can return fewer matching rows than requested if the filter is selective.

For the current small, repository-filtered dataset, the decision was to use exact vector search:

- **Exact search:** Compares all eligible vectors and finds the actual closest matches.
- **Approximate search:** Searches faster but may not return the exact closest matches.

We can consider HNSW later if the dataset becomes large enough to need it.

#### Why RLS and `service_role`?

```sql
alter table public.chunks enable row level security;
grant all on table public.chunks to service_role;
```

**RLS** means **Row Level Security**. It lets us control which database rows a particular role can access.

We enable RLS because this table can contain private client repository code. The `service_role` grant allows the trusted backend service role to perform database operations on the table.

> **Important:** The service-role key must stay on the server and must never be exposed in frontend code. Enabling RLS does not automatically create a complete per-customer access policy.

#### Why create `match_chunks()`?

`match_chunks()` searches for code chunks similar to a query. For example, to ask "Where is the order total calculated?", we first convert the question into an embedding, then pass three values to the database function:

1. `p_repo_id`: Which repository to search.
2. `query_embedding`: The numerical representation of the question.
3. `match_count`: How many results to return.

The function signature is:

```sql
create or replace function public.match_chunks(
  p_repo_id bigint,
  query_embedding extensions.vector(768),
  match_count int default 8
)
```

The query does this:

```sql
select
  c.id,
  c.path,
  c.start_line,
  c.end_line,
  c.content,
  1 - (c.embedding <=> query_embedding) as similarity
from public.chunks c
where c.repo_id = p_repo_id
order by c.embedding <=> query_embedding
limit match_count;
```

The `<=>` operator calculates cosine distance between vectors:

- Smaller cosine distance means more similar.
- `1 - distance` gives a similarity score in this calculation.
- Higher similarity means a closer match.

Illustrative example (not actual test results):

| File | Similarity |
| --- | ---: |
| `src/cart/total.ts` | 0.92 |
| `src/cart/discount.ts` | 0.76 |
| `src/mail/welcome.ts` | 0.18 |

The Supabase PostgREST API does not directly expose the pgvector similarity operator as an ordinary table filter. Wrapping the vector query in a PostgreSQL function lets us call it through Supabase's `rpc()` interface. Think of `match_chunks()` as a custom search endpoint inside the database.

## 6. Embedding configuration: `src/env.ts`

The application already had:

- `GOOGLE_GENERATIVE_AI_API_KEY`
- `LLM_TIMEOUT_MS`

M9 adds embedding-specific configuration:

```ts
EMBEDDING_MODEL:
  z.string().default("gemini-embedding-001"),

EMBEDDING_DIMENSIONS:
  z.coerce.number().int().positive().default(768),

EMBED_MAX_PARALLEL_CALLS:
  z.coerce.number().int().positive().default(2),
```

| Variable | Meaning |
| --- | --- |
| `EMBEDDING_MODEL` | Which Google embedding model to use. |
| `EMBEDDING_DIMENSIONS` | How many numbers each vector should contain. |
| `EMBED_MAX_PARALLEL_CALLS` | Maximum number of parallel embedding requests. |

### Why allow parallel calls?

If M10 processes 100 code chunks, handling each embedding request one at a time could take longer. Processing multiple requests concurrently can help, but too many parallel requests can hit API rate limits. The default is therefore set to 2.

This value is configurable rather than hardcoded throughout the application.
