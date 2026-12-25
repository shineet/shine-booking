-- Aura 2.0 (2026-12-25). Additive only: new tables and new nullable columns. Nothing is dropped or renamed,
-- and every existing row and workflow keeps working. Safe to run twice (IF NOT EXISTS everywhere).
-- Run in the Supabase SQL editor for project MyCRM, BEFORE deploying the aura-2 code.

-- 1. Quotes: the only thing a booking link points at. Price and deposit live here, never in the URL.
create table if not exists quotes (
  id            uuid primary key default gen_random_uuid(),   -- opaque, unguessable, goes in the link as ?q=
  client_id     uuid references clients(id) on delete set null,
  package       text not null,                                -- deluxe | deluxe30 | signature | premium
  price         integer not null check (price > 0),
  deposit       integer not null check (deposit > 0),
  minutes       integer,
  event_type    text,
  event_date    date,
  start_time    text,                                         -- "19:00" when known
  city          text,
  guest_of_honor text,
  status        text not null default 'open',                 -- open | checkout | paid | booked | expired | void | failed
  created_by    text not null default 'aura',                 -- aura | shine
  call_id       text,
  expires_at    timestamptz not null,
  hold_until    timestamptz,                                  -- set while a checkout is open; blocks the date for others
  stripe_session_id text unique,                              -- unique: one checkout session can only ever pay one quote
  stripe_session_url text,                                    -- reused if the same person clicks pay twice during the hold
  booking_id    uuid,
  policy_version text,
  sms_consent   boolean not null default false,                -- caller said yes to the text; only then automatic follow-ups
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
alter table quotes add column if not exists sms_consent boolean not null default false;
create index if not exists quotes_event_date_idx on quotes (event_date) where status in ('open', 'checkout', 'paid', 'booked');
create index if not exists quotes_client_idx on quotes (client_id);

-- One automated booking in flight per date: a checkout hold, or a payment not yet turned into a booking. Two customers
-- can never both be paying for, or being booked into, the same day. (Time-aware sharing of a date is handled in code;
-- this database guard is deliberately the conservative one.)
drop index if exists quotes_one_hold_per_date;
create unique index if not exists quotes_one_inflight_per_date
  on quotes (event_date) where status in ('checkout', 'paid');

-- 2. Follow-ups: texts sent by the hourly cron in api/voice.js?step=followups, and Shine's reminders.
-- A row is written BEFORE the text goes out, so a retried run hits the unique key and sends nothing twice.
create table if not exists followups (
  id          uuid primary key default gen_random_uuid(),
  client_id   uuid references clients(id) on delete cascade,
  quote_id    uuid references quotes(id) on delete cascade,
  kind        text not null,                                  -- link24 | link72 | remind-<status>-<date>
  status      text not null default 'sending',                -- sending | sent | failed
  content     text,
  sent_at     timestamptz,
  created_at  timestamptz not null default now()
);
create unique index if not exists followups_once_per_quote  on followups (quote_id, kind)  where quote_id is not null;
create unique index if not exists followups_once_per_client on followups (client_id, kind) where quote_id is null;

-- 3. Callback requests. No time is ever stored as confirmed unless a configured window was really reserved.
create table if not exists callbacks (
  id               uuid primary key default gen_random_uuid(),
  client_id        uuid references clients(id) on delete cascade,
  call_id          text,
  requested_window text,                                      -- what the caller said, e.g. "tomorrow afternoon"
  topic            text,
  phone            text,
  slot_start       timestamptz,                               -- only when a configured window was reserved
  status           text not null default 'requested',         -- requested | scheduled | done | cancelled
  kind             text not null default 'callback',          -- callback | premium | travel | corporate: what Shine must do
  created_at       timestamptz not null default now(),
  updated_at       timestamptz
);
alter table callbacks add column if not exists kind text not null default 'callback';
alter table callbacks add column if not exists updated_at timestamptz;
create unique index if not exists callbacks_one_per_slot on callbacks (slot_start) where status = 'scheduled';
-- One request per call and kind: a repeated tool call updates it; Shine is alerted once.
create unique index if not exists callbacks_one_per_call_kind on callbacks (call_id, kind) where call_id is not null;
create index if not exists callbacks_open_idx on callbacks (created_at) where status = 'requested';

-- 4. One row per call Aura handled: analytics and the quality review (advice only; never changes the prompt).
create table if not exists aura_calls (
  call_id        text primary key,                            -- Retell call id
  client_id      uuid references clients(id) on delete set null,
  from_number    text,
  handled_by     text,                                        -- aura | fallback
  mode           text,                                        -- available | busy | dnd
  outcome        text,                                        -- link_sent | premium | corporate | callback | undecided | declined | info | silent
  lead_status    text,
  package_quoted text,
  premium        boolean default false,
  corporate      boolean default false,
  callback       boolean default false,
  link_sent      boolean default false,
  duration_sec   integer,
  latency_ms     integer,
  tool_failures  integer default 0,
  disconnection  text,
  flags          text[],                                      -- deterministic checks (lib/call-quality.js)
  quality        jsonb,                                       -- the model review: scores, evidence, recommendations
  quality_score  integer,
  needs_review   boolean default false,
  policy_version text,
  started_at     timestamptz,
  summary        text,
  transcript     text,                                        -- cleared after the retention period when Shine turns that on
  transcript_purged_at timestamptz,
  reviewed_at    timestamptz,                                 -- Shine marked a flagged call as reviewed
  created_at     timestamptz not null default now()
);
alter table aura_calls add column if not exists summary text;
alter table aura_calls add column if not exists transcript text;
alter table aura_calls add column if not exists transcript_purged_at timestamptz;
alter table aura_calls add column if not exists reviewed_at timestamptz;
create index if not exists aura_calls_created_idx on aura_calls (created_at);

-- 5. Structured lead fields on clients (all nullable; free-text notes stay as they are).
alter table clients add column if not exists lead_status         text;   -- see lib/lead-status.js
alter table clients add column if not exists recommended_package text;
alter table clients add column if not exists quoted_package      text;
alter table clients add column if not exists quoted_price        integer;
alter table clients add column if not exists interest            text;   -- high | medium | low
alter table clients add column if not exists event_time          text;
alter table clients add column if not exists objections          text[];
alter table clients add column if not exists last_contact_at     timestamptz;
alter table clients add column if not exists next_action         text;
alter table clients add column if not exists next_action_at      timestamptz;
alter table clients add column if not exists owner               text;   -- aura | shine
alter table clients add column if not exists outcome             text;
alter table clients add column if not exists lost_reason         text;
alter table clients add column if not exists lost_reason_source  text;   -- observed | inferred
alter table clients add column if not exists followup_optout     boolean default false;
alter table clients add column if not exists lead_class          text;   -- private | travel | premium | corporate; only moves up

-- 6. Call handling settings on the existing settings row.
alter table app_settings add column if not exists line_mode          text default 'available';
alter table app_settings add column if not exists line_ring_seconds  integer default 15;
alter table app_settings add column if not exists line_schedule      jsonb;   -- optional: [{days:[1..7], from:"21:00", to:"08:00", mode:"dnd"}]
-- Automation switches, all OFF until Shine turns them on in the app.
alter table app_settings add column if not exists followups_enabled         boolean default false;
alter table app_settings add column if not exists transcript_retention_days integer default 90;
alter table app_settings add column if not exists transcript_purge_enabled  boolean default false;

-- 7. Stripe idempotency for the legacy (non-quote) payment path.
create table if not exists fulfillments (
  -- One row per paid Stripe Checkout session (lib/payments.js): the idempotency key, the progress marker and the
  -- review queue for payments that did not confirm automatically.
  session_id   text primary key,
  kind         text not null,                                 -- quote | link | invoice | other
  status       text not null default 'processing',            -- processing | done | needs_review | failed | resolved
  reason       text,
  client_id    text,
  booking_id   text,
  quote_id     text,
  amount_cents integer not null default 0,
  currency     text,
  detail       jsonb not null default '{}'::jsonb,            -- the session metadata our server wrote
  attempts     integer not null default 1,
  resolution   text,                                          -- confirmed | refunded | dismiss
  resolved_at  timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists fulfillments_open_idx on fulfillments (status, updated_at) where status in ('processing', 'needs_review', 'failed');

-- 8. Row level security on every new table, with no policies: only the server (service key) can read or write them.
-- Without this, Supabase would expose quotes, calls and follow-ups to anyone holding the public (publishable) key.
alter table quotes             enable row level security;
alter table followups          enable row level security;
alter table callbacks          enable row level security;
alter table aura_calls         enable row level security;
alter table fulfillments       enable row level security;
