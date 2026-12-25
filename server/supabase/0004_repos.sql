-- This file is for creating a table called repo ... repo specific configs like ekta repo er index er obostha (kon commit porjonto index hoyeche) or akta owner kota repo te bergebot oinstall kriyeche for that identification , indexing status  amd many other values related to repo

create table public.repos(
    repo_id bigint primary key,    -- repo id from github
    installation_id bigint not null references public.installations(installation_id) on delete cascade,    -- installation id from github
    owner text not null,    -- owner of the repo
    repo text not null,    -- repo name
    index_status text not null default 'none' check(index_status in('none', 'indexing', 'ready', 'failed')),    -- index status of the repo
    indexed_sha text, -- to store the sha of that specific commit uptil which the repo has been indexed
    indexed_at timestamptz, -- to store the time when the commit was indexed
    chunk_count integer not null default 0, -- to store the number of chunks created by the indexer for that repo
    index_error text, -- to store the error message if the indexing failed
    created_at timestamptz not null default now() -- to store the time when the repo was created
);


alter table public.repos enable row level security;
grant all on table public.repos to service_role;