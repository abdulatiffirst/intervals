-- Intervals: core schema.
-- Everything lives in the private schema "intervals", which Supabase's public
-- Data API does not expose. Row Level Security is a second, independent barrier.

create schema if not exists intervals;

revoke all on schema intervals from public;
grant usage on schema intervals to authenticated;

-- ---------------------------------------------------------------- owner
create table intervals.app_owner (
  singleton  boolean primary key default true check (singleton),
  user_id    uuid not null unique references auth.users (id) on delete restrict,
  created_at timestamptz not null default now()
);
comment on table intervals.app_owner is 'The one account that may use this installation.';

create function intervals.is_owner() returns boolean
  language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from intervals.app_owner o where o.user_id = (select auth.uid()));
$$;
revoke all on function intervals.is_owner() from public;
grant execute on function intervals.is_owner() to authenticated;

-- ---------------------------------------------------------------- helpers
create function intervals.touch_updated_at() returns trigger
  language plpgsql set search_path = ''
as $$ begin new.updated_at := clock_timestamp(); return new; end $$;

create function intervals.bump_version() returns trigger
  language plpgsql set search_path = ''
as $$ begin new.version := old.version + 1; new.updated_at := clock_timestamp(); return new; end $$;

-- ---------------------------------------------------------------- settings
create table intervals.settings (
  singleton               boolean primary key default true check (singleton),
  default_review_duration integer not null default 20 check (default_review_duration between 1 and 1440),
  max_reviews_per_day     integer not null default 10 check (max_reviews_per_day between 1 and 500),
  desired_retention       double precision not null default 0.9 check (desired_retention between 0.7 and 0.97),
  maximum_interval_days   integer not null default 36500 check (maximum_interval_days between 1 and 36500),
  default_review_time     text not null default '09:00' check (default_review_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  timezone                text not null default 'UTC' check (length(timezone) between 1 and 64),
  timezone_confirmed      boolean not null default false,
  auto_reschedule         boolean not null default true,
  theme                   text not null default 'dark' check (theme in ('dark', 'light')),
  language                text not null default 'en' check (language in ('en', 'ru')),
  updated_at              timestamptz not null default now()
);
insert into intervals.settings default values;

-- ---------------------------------------------------------------- categories, tags
create table intervals.categories (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (length(btrim(name)) between 1 and 80),
  color      text not null check (color ~ '^#[0-9A-Fa-f]{6}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index categories_name_key on intervals.categories (lower(btrim(name)));

create table intervals.tags (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (length(btrim(name)) between 1 and 60),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index tags_name_key on intervals.tags (lower(btrim(name)));

-- ---------------------------------------------------------------- topics
create table intervals.topics (
  id                      uuid primary key default gen_random_uuid(),
  title                   text not null check (length(btrim(title)) between 1 and 300),
  importance              smallint not null default 3 check (importance between 1 and 5),
  -- One nullable column: a topic cannot have two categories, and deleting a
  -- category leaves its topics uncategorised.
  category_id             uuid references intervals.categories (id) on delete set null,
  description             text not null default '' check (length(description) <= 20000),
  review_duration_minutes integer not null check (review_duration_minutes between 1 and 1440),
  archived_at             timestamptz,
  version                 integer not null default 1,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now()
);
create index topics_category_idx on intervals.topics (category_id);
create index topics_active_idx on intervals.topics (created_at) where archived_at is null;

create table intervals.topic_tags (
  topic_id uuid not null references intervals.topics (id) on delete cascade,
  tag_id   uuid not null references intervals.tags (id) on delete cascade,
  primary key (topic_id, tag_id)
);
create index topic_tags_tag_idx on intervals.topic_tags (tag_id);

create table intervals.topic_notes (
  id       uuid primary key default gen_random_uuid(),
  topic_id uuid not null references intervals.topics (id) on delete cascade,
  position integer not null check (position >= 0),
  content  text not null check (length(btrim(content)) between 1 and 5000),
  unique (topic_id, position) deferrable initially immediate
);

-- ---------------------------------------------------------------- FSRS-7 memory state (one per topic)
create table intervals.fsrs_states (
  topic_id          uuid primary key references intervals.topics (id) on delete cascade,
  state             smallint not null default 0 check (state between 0 and 3),
  stability         double precision not null default 0 check (stability >= 0),
  stability_fast    double precision not null default 0 check (stability_fast >= 0),
  difficulty        double precision not null default 0 check (difficulty between 0 and 10),
  reps              integer not null default 0 check (reps >= 0),
  lapses            integer not null default 0 check (lapses >= 0),
  scheduled_days    double precision not null default 0 check (scheduled_days >= 0),
  fsrs_due_at       timestamptz not null,
  last_review_at    timestamptz,
  algorithm_version text not null,
  -- The library's native card, stored whole so nothing it needs is ever lost.
  card              jsonb not null check (jsonb_typeof(card) = 'object'),
  updated_at        timestamptz not null default now(),
  check ((reps = 0) = (last_review_at is null))
);

-- ---------------------------------------------------------------- schedule (one per topic)
create table intervals.review_schedules (
  topic_id       uuid primary key references intervals.topics (id) on delete cascade,
  next_review_at timestamptz not null,
  -- true = you picked this date; kept until the next actual review.
  is_manual      boolean not null default false,
  source         text not null check (source in ('initial', 'fsrs', 'manual', 'google', 'mcp', 'missed', 'capacity', 'event_deleted')),
  updated_at     timestamptz not null default now()
);
create index review_schedules_next_idx on intervals.review_schedules (next_review_at);

-- ---------------------------------------------------------------- review history
create table intervals.review_logs (
  id                 uuid primary key default gen_random_uuid(),
  topic_id           uuid not null references intervals.topics (id) on delete cascade,
  -- Idempotency key: the same submission can never be stored twice.
  operation_id       uuid not null unique,
  grade              smallint not null check (grade between 1 and 4),
  reviewed_at        timestamptz not null,
  time_spent_seconds integer check (time_spent_seconds between 0 and 86400),
  scheduled_for      timestamptz,
  next_review_at     timestamptz not null,
  retrievability     double precision check (retrievability between 0 and 1),
  state_before       jsonb not null,
  state_after        jsonb not null,
  desired_retention  double precision not null,
  maximum_interval   integer not null,
  algorithm_version  text not null,
  source             text not null check (source in ('app', 'offline', 'mcp')),
  created_at         timestamptz not null default now()
);
create index review_logs_topic_idx on intervals.review_logs (topic_id, reviewed_at);
create index review_logs_time_idx on intervals.review_logs (reviewed_at desc);

-- ---------------------------------------------------------------- triggers
create trigger settings_touch   before update on intervals.settings         for each row execute function intervals.touch_updated_at();
create trigger categories_touch before update on intervals.categories       for each row execute function intervals.touch_updated_at();
create trigger tags_touch       before update on intervals.tags             for each row execute function intervals.touch_updated_at();
create trigger states_touch     before update on intervals.fsrs_states      for each row execute function intervals.touch_updated_at();
create trigger schedules_touch  before update on intervals.review_schedules for each row execute function intervals.touch_updated_at();
create trigger topics_version   before update on intervals.topics           for each row execute function intervals.bump_version();

-- A committed topic always has exactly one memory state and one schedule.
create function intervals.assert_topic_complete() returns trigger
  language plpgsql set search_path = ''
as $$
begin
  if exists (select 1 from intervals.topics where id = new.id)
     and (not exists (select 1 from intervals.fsrs_states where topic_id = new.id)
       or not exists (select 1 from intervals.review_schedules where topic_id = new.id)) then
    raise exception 'topic % must have a memory state and a schedule', new.id using errcode = '23514';
  end if;
  return null;
end $$;
create constraint trigger topics_complete after insert on intervals.topics
  deferrable initially deferred for each row execute function intervals.assert_topic_complete();

-- ---------------------------------------------------------------- RLS: the owner, and nobody else
do $$
declare t text;
begin
  foreach t in array array['settings','categories','tags','topics','topic_tags','topic_notes','fsrs_states','review_schedules','review_logs'] loop
    execute format('alter table intervals.%I enable row level security', t);
    execute format('create policy owner_all on intervals.%I for all to authenticated using ((select intervals.is_owner())) with check ((select intervals.is_owner()))', t);
    execute format('revoke all on intervals.%I from public, anon', t);
    execute format('grant select, insert, update, delete on intervals.%I to authenticated', t);
  end loop;
end $$;

-- No policy and no grant: only the server's own database role can read this.
alter table intervals.app_owner enable row level security;
revoke all on intervals.app_owner from public, anon, authenticated;
