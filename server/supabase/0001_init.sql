
-- which client uses the bot and how many reviews they can do per month
create table public.installations(
    installation_id      bigint primary key,                  --github installation id
    account_login        text not null,                       --client isername or organization name
    plan                 text not null default 'free',        --subscription plan
    monthly_review_limit integer not null default 100,        --monthly review limit for the installation
    created_at           timestamp not null default now()
);

-- table for storing the reviews done by the bot for each installation i.e each pr
create table public.reviews(
    id                bigint generated always as identity primary key,
    installation_id   bigint not null references public.installations(installation_id) on delete cascade,
    repo_id           bigint not null,                    -- GitHub er stable repo id (rename e bodlay na)
    owner             text not null,
    repo              text not null,
    pr_number         integer not null,
    head_sha          text not null,                      -- PR er commit
    status            text not null default 'running' 
                      check (status in ('running', 'done', 'failed', 'skipped')),   -- status of the review
    model             text,
    files_reviewed    integer,
    skip_reason       text,                               -- why the review was skipped
    files_skipped      integer not null default 0,            -- number of files skipped
    findings_total    integer,
    critical_count    integer,
    high_count        integer,
    medium_count      integer,
    low_count         integer,
    input_tokens      integer,
    output_tokens     integer,
    duration_ms       integer,
    error             text,                               -- chhoto error message, code na
    created_at        timestamptz not null default now(),
    finished_at       timestamptz,

    -- unique contraint so that same pr + same commit doesn't have multiple rows
    unique (installation_id, repo_id, pr_number, head_sha)                  
);



-- table for calculating monthly usage of the bot by each installation
create index reviews_installation_created_idx
    on public.reviews(installation_id, created_at);


-- RLS on, enable row-level security for the tables, only server secreat key can bypass rls
alter table public.installations enable row level security;
alter table public.reviews enable row level security;

-- Without these grants the secret key still gets "permission denied for table"
-- (GRANT is checked before RLS; the secret key only bypasses RLS, not GRANT).
grant usage on schema public to anon, authenticated, service_role;
grant all privileges on all tables    in schema public to anon, authenticated, service_role;
grant all privileges on all sequences in schema public to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables    to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
