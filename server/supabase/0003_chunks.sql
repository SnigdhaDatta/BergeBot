create extension if not exists vector with schema extensions;

-- Why did we create the chunks table?
-- A repository can contain hundreds or thousands of files.
-- We don't want to store the entire repository as one giant piece of text.
-- Instead, we divide the code into smaller pieces called chunks like chunk 1  contains lines 1-50, chunk 2 contains lines 51-100, and so on.
create table public.chunks (
    id bigint generated always as identity primary key,        -- unique id for every chunk
    installation_id bigint not null references public.installations (installation_id) on delete cascade,    -- Identifies which GitHub installation owns it
    repo_id bigint not null,     -- Identifies the repository
    path text not null,          -- Tells us which file the code came from
    start_line integer not null, -- Starting line number
    end_line integer not null,   -- Ending line number
    content text not null,       -- Actual code stored in the chunk
    content_hash text not null,  -- Detects whether code content has changed
    commit_sha text not null,    -- Identifies the Git commit from which code was indexed
    embedding extensions.vector(768) not null,   --embedding of the chunk i.e code...  Numerical representation of the code... chunks is basically an array of embedddings where emebeddings is the vector position of the snippet
    created_at timestamptz not null default now()    -- When the chunk was stored
);
-- F. Why vector(768)?
-- This is a particularly important decision. The Gemini embedding model can produce embeddings with different dimensions.The document selects 768 dimensions.

-- Why?
-- - Gemini's default output is 3,072 dimensions.
-- - Google supports reduced output dimensions such as 1,536 and 768.
-- - pgvector's standard vector type supports indexing up to 2,000 dimensions.
-- - 768 uses less storage than 3,072.
-- So our database expects exactly 768 numbers per embedding.
-- The database cannot insert a 3,072-dimensional vector into a vector(768) column.
-- That's why we also created an assertSize() function in embed.ts, which checks the dimensions before insertion.

--  content gives us the actual code to show Gemini.
--  embedding helps us find relevant code without comparing every code snippet word by word.


create index chunks_repo_path_idx on public.chunks (repo_id, path); 
-- Suppose we have 100,000 chunks from different repositories.
-- We want to quickly identify the chunks belonging to a particular repository and file.
-- This index helps with that.
-- It will also be useful when we update a file and need to delete its old chunks before inserting the new ones.
-- Why didn't we create an HNSW vector index?
-- HNSW is a technique for approximate nearest-neighbour vector search.
-- It can make vector searching faster on large datasets.
-- But there is a trade-off.
-- Our query filters by repo_id. An approximate vector index can return fewer matching rows than requested when filtering is selective.
-- For the current small, repository-filtered dataset, the decision was to use exact vector search.
-- In simple words:
-- - Exact search: compares all eligible vectors and finds the actual closest matches.
-- - Approximate search: searches faster but may not return the exact closest matches.
-- We can consider HNSW later if the dataset becomes large enough to need it.


alter table public.chunks enable row level security;

grant all on table public.chunks to service_role;


-- This function searches for code chunks similar to a query.

-- Imagine we ask:

-- "Where is the order total calculated?"

-- We first convert that question into an embedding.

-- Then we pass three things to our database function:
-- 1. p_repo_id: Which repository should we search?
-- 2. query_embedding: The numerical representation of our question.
-- 3. match_count: How many results should we return?
-- The SQL does this:
-- select
--   c.id,
--   c.path,
--   c.start_line,
--   c.end_line,
--   c.content,
--   1 - (c.embedding <=> query_embedding) as similarity
-- from public.chunks c
-- where c.repo_id = p_repo_id
-- order by c.embedding <=> query_embedding
-- limit match_count;


-- Let's understand the operators:
-- - <=> calculates cosine distance between vectors.
-- - Smaller cosine distance means more similar.
-- - 1 - distance gives us a similarity score in this particular calculation.
-- - Higher similarity means a closer match.
create or replace function public.match_chunks (
    p_repo_id bigint,
    query_embedding extensions.vector(768), -- emebedding of the queery asked
    match_count integer default 8
)
returns table (
    id bigint,
    path text,
    start_line integer,
    end_line integer,
    content text,
    similarity float --- the similarity score between the query and the chunk's embedding, where higher means more similar
)
language sql stable
set search_path = public, extensions
as $$
    select
        c.id,
        c.path,
        c.start_line,
        c.end_line,
        c.content,
        1 - (c.embedding <=> query_embedding) as similarity -- since cosine distance=1 - cosine  similarity, we can use 1 - distance to get a similarity score
    from public.chunks c
    where c.repo_id = p_repo_id
    order by c.embedding <=> query_embedding
    limit match_count;
$$;
