-- In M10, we indexed the repository and stored its code chunks in Supabase
-- But remember, Supabase still contains the old version of checkout.ts from the default branch.
-- Hence : 
-- M11: match_chunks() should not return chunks of files changed in the PR.
--
-- Why: the chunks table stores the DEFAULT BRANCH version of every file.
-- If a PR changes src/checkout.ts, that old checkout code is already replaced
-- by the new code inside the diff, so returning it again adds nothing.
-- We want the other related files instead (pricing.ts, payments.ts, auth.ts).
--
-- So we add one parameter to the search function:
--   p_exclude_paths = file paths to skip (default: empty array)
--
-- Updated signature (same as M9 + one new argument):
--   match_chunks(p_repo_id, query_embedding, match_count, p_exclude_paths)
--
--   p_repo_id       -> which repository to search
--   query_embedding -> what kind of code we are looking for (768 numbers)
--   match_count     -> how many results to return (default 8)
--   p_exclude_paths -> paths to leave out, e.g. '{"src/checkout.ts"}'
--
-- Example call from our app:
--   matchChunks(123, queryVector, 5, ["src/checkout.ts"])
--
-- The key condition:
--   where c.repo_id = p_repo_id
--     and not (c.path = any (p_exclude_paths))
--
--   c.repo_id = p_repo_id          -> only this repo's chunks
--   c.path = any (p_exclude_paths) -> true when this chunk's file is excluded
--   not (...)                      -> flip it, so excluded files are dropped
--
-- The old 3-argument function must be dropped first, otherwise two overloads
-- exist and the RPC call cannot choose one.

drop function if exists public.match_chunks(bigint, extensions.vector, int);  --drop the existing match chunk function from earlier steps

create or replace function public.match_chunks(
    p_repo_id bigint,
    query_embedding extensions.vector(768),
    match_count int default 8,
    p_exclude_paths text[] default '{}'
) returns table (
    id bigint,
    path text,
    start_line integer,
    end_line integer,
    content text,
    similarity float
) language sql stable
set search_path = public, extensions
as $$
    select c.id, c.path, c.start_line, c.end_line, c.content, (1 - (c.embedding <=> query_embedding)) as similarity
    from public.chunks c
    where c.repo_id = p_repo_id -- only this repo's chunks in which we are working
      and not (c.path = any (p_exclude_paths)) -- exclude the paths we don't want like the PR's changed files
    order by c.embedding <=> query_embedding -- sort by similarity (closest first) like lowest distance first which mean highest similarity first then going on decreasing similarity
    limit match_count; -- return only the number of results we want
$$;
