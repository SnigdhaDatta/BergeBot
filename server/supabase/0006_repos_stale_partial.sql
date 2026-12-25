--   Why we need this

--   1. Stuck 'indexing' recovery: Right now, if the worker crashes mid-index (before catch runs markFailed), repos.index_status stays
--   'indexing' forever, so needsIndex() returns false and RAG stays broken. Adding index_started_at + a 30-minute timeout lets BergeBot
--   auto-recover.
--   2. Honest partial-index tracking: Right now server/src/indexing/indexRepo.ts:202-216 logs a warning if tree.truncated is true (or if
--   candidates.length > env.INDEX_MAX_FILES), then still marks repos 'ready' silently. Adding index_partial records that clearly.
-- hence  we are doing this 

    -- M12 (Point 3):
    -- 1. index_started_at: lets needsIndex() detect a worker that crashed mid-indexing (>30 mins).
    -- 2. index_partial: marks repos where GitHub truncated the tree or hit INDEX_MAX_FILES.
    alter table public.repos
        add column if not exists index_started_at timestamptz,
        add column if not exists index_partial boolean not null default false;