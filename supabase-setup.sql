-- Run once in the dedicated GroupPlan Supabase project's SQL Editor.
-- Contains no credentials. Does not touch unrelated tables.
create table if not exists public.groupplan_state (
  id text primary key,
  payload jsonb not null default '{"outings":{}}'::jsonb,
  version bigint not null default 0 check (version >= 0),
  updated_at timestamptz not null default now(),
  constraint groupplan_state_payload_shape check (payload ? 'outings' and jsonb_typeof(payload->'outings') = 'object')
);

alter table public.groupplan_state enable row level security;
revoke all on table public.groupplan_state from public, anon, authenticated;
grant select, insert, update on table public.groupplan_state to service_role;

-- No public access policies: only the backend's secret/service-role key may access this table.
insert into public.groupplan_state (id, payload, version)
values ('main', '{"outings":{}}'::jsonb, 0)
on conflict (id) do nothing;
