-- Intervals: Google Calendar and MCP metadata.

-- ---------------------------------------------------------------- Google (server only: holds encrypted tokens)
create table intervals.google_integration (
  singleton          boolean primary key default true check (singleton),
  status             text not null default 'disconnected'
                     check (status in ('disconnected', 'connected', 'reauth_required', 'calendar_missing')),
  google_sub         text,
  google_email       text,
  calendar_id        text,
  calendar_name      text,
  calendar_timezone  text,
  refresh_token_enc  text,
  access_token_enc   text,
  access_expires_at  timestamptz,
  scopes             text,
  sync_token         text,
  channel_id         text,
  channel_token_hash text,
  channel_resource   text,
  channel_expires_at timestamptz,
  last_synced_at     timestamptz,
  last_error         text,
  -- Lease: only one synchronisation runs at a time, across all server instances.
  lease_id           uuid,
  lease_until        timestamptz,
  updated_at         timestamptz not null default now()
);
insert into intervals.google_integration default values;

create table intervals.google_oauth_states (
  state_hash   text primary key,
  user_id      uuid not null,
  verifier_enc text not null,
  browser_hash text not null,
  expires_at   timestamptz not null
);

-- One row per Google event. topic_id is unique, so a topic can never own two
-- events. When a topic is deleted the row survives with a null topic so that
-- the event can still be removed from Google.
create table intervals.calendar_events (
  id               uuid primary key default gen_random_uuid(),
  topic_id         uuid unique references intervals.topics (id) on delete set null,
  google_event_id  text not null unique,
  created_remotely boolean not null default false,
  etag             text,
  synced_start_at  timestamptz,
  synced_hash      text,
  attempts         integer not null default 0,
  last_error       text,
  updated_at       timestamptz not null default now()
);

create table intervals.sync_logs (
  id         bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  level      text not null check (level in ('info', 'warning', 'error')),
  event      text not null,
  -- Title, date or error. The app turns them into a sentence in your language.
  details    jsonb not null default '{}' check (jsonb_typeof(details) = 'object'),
  topic_id   uuid references intervals.topics (id) on delete set null
);
create index sync_logs_time_idx on intervals.sync_logs (created_at desc);

-- ---------------------------------------------------------------- MCP OAuth (server only: stores hashes, never tokens)
create table intervals.mcp_clients (
  client_id     text primary key,
  client_name   text not null check (length(client_name) between 1 and 200),
  redirect_uris jsonb not null check (jsonb_typeof(redirect_uris) = 'array'),
  secret_hash   text,
  created_at    timestamptz not null default now(),
  last_used_at  timestamptz
);

create table intervals.mcp_auth_codes (
  code_hash      text primary key,
  grant_id       uuid not null,
  client_id      text not null references intervals.mcp_clients (client_id) on delete cascade,
  user_id        uuid not null,
  redirect_uri   text not null,
  code_challenge text not null,
  resource       text not null,
  scope          text not null,
  expires_at     timestamptz not null,
  used_at        timestamptz
);

-- One grant per approved connection (or personal token); revoking it kills every token under it.
create table intervals.mcp_grants (
  id           uuid primary key default gen_random_uuid(),
  kind         text not null check (kind in ('oauth', 'personal')),
  client_id    text references intervals.mcp_clients (client_id) on delete cascade,
  label        text not null check (length(label) between 1 and 200),
  user_id      uuid not null,
  resource     text not null,
  scope        text not null,
  created_at   timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at   timestamptz
);
alter table intervals.mcp_auth_codes add foreign key (grant_id) references intervals.mcp_grants (id) on delete cascade;

create table intervals.mcp_tokens (
  token_hash text primary key,
  grant_id   uuid not null references intervals.mcp_grants (id) on delete cascade,
  kind       text not null check (kind in ('access', 'refresh')),
  expires_at timestamptz,
  used_at    timestamptz,
  created_at timestamptz not null default now()
);
create index mcp_tokens_grant_idx on intervals.mcp_tokens (grant_id);

-- Small fixed-window counters that protect the public endpoints.
create table intervals.rate_limits (
  bucket       text primary key,
  window_start timestamptz not null,
  hits         integer not null
);

create trigger google_touch before update on intervals.google_integration for each row execute function intervals.touch_updated_at();
create trigger events_touch before update on intervals.calendar_events    for each row execute function intervals.touch_updated_at();

-- ---------------------------------------------------------------- RLS
do $$
declare t text;
begin
  -- No secrets: the owner may read and write these.
  foreach t in array array['calendar_events','sync_logs'] loop
    execute format('alter table intervals.%I enable row level security', t);
    execute format('create policy owner_all on intervals.%I for all to authenticated using ((select intervals.is_owner())) with check ((select intervals.is_owner()))', t);
    execute format('revoke all on intervals.%I from public, anon', t);
    execute format('grant select, insert, update, delete on intervals.%I to authenticated', t);
  end loop;
  -- Secrets: RLS on, no policy, no grant.
  foreach t in array array['google_integration','google_oauth_states','mcp_clients','mcp_auth_codes','mcp_grants','mcp_tokens','rate_limits'] loop
    execute format('alter table intervals.%I enable row level security', t);
    execute format('revoke all on intervals.%I from public, anon, authenticated', t);
  end loop;
end $$;

-- Lets the owner's session see whether a calendar is connected without
-- being able to read the token table.
create function intervals.calendar_connected() returns boolean
  language sql stable security definer set search_path = ''
as $$
  select intervals.is_owner()
     and exists (select 1 from intervals.google_integration g where g.status <> 'disconnected');
$$;
revoke all on function intervals.calendar_connected() from public;
grant execute on function intervals.calendar_connected() to authenticated;
