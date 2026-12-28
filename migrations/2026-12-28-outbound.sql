-- Outbound Aura (2026-12-28). Additive only, safe to run twice. Inbound tables are not changed except two new
-- nullable columns on quotes (assignment_id, authority_version, label, included) that inbound never sets.

create table if not exists outbound_assignments (
  id uuid primary key default gen_random_uuid(),
  status text not null default 'draft',
  data jsonb not null default '{}'::jsonb,          -- the assignment Shine set (customer, event, authority, consent, personal touch)
  state jsonb not null default '{}'::jsonb,         -- negotiation state written only by the server (offers, budget, agreed price)
  phone10 text,
  authority_version int not null default 1,
  authorized_by text,
  attempts int not null default 0,
  last_attempt_at timestamptz,
  funnel_highest text,
  welcome_task text not null default 'none',
  client_id uuid,
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists outbound_assignments_phone10 on outbound_assignments (phone10);
create index if not exists outbound_assignments_status on outbound_assignments (status);
create index if not exists outbound_assignments_created on outbound_assignments (created_at desc);

create table if not exists outbound_events (
  id bigserial primary key,
  assignment_id uuid not null references outbound_assignments(id) on delete cascade,
  at timestamptz not null default now(),
  kind text not null,
  actor text not null,                               -- shine | aura | customer | system
  text text,
  price int,
  data jsonb
);
create index if not exists outbound_events_assignment on outbound_events (assignment_id, at);

create table if not exists outbound_calls (
  id uuid primary key default gen_random_uuid(),
  assignment_id uuid not null references outbound_assignments(id) on delete cascade,
  call_id text unique,                               -- Retell call id
  twilio_sid text unique,
  status text not null default 'queued',
  answered_by text,
  phone10 text,
  test boolean not null default false,
  authority_version int,
  duration_sec int,
  outcome text,
  transcript jsonb,
  tools jsonb,
  flags text[],
  quality jsonb,
  analysis jsonb,
  analyzed boolean not null default false,
  created_at timestamptz not null default now()
);
-- One live call per assignment, enforced by the database (two taps at once cannot both dial).
create unique index if not exists outbound_calls_one_live on outbound_calls (assignment_id) where status in ('queued', 'ringing', 'in-progress', 'registered');
create index if not exists outbound_calls_created on outbound_calls (created_at desc);

create table if not exists outbound_suppression (
  phone10 text primary key,
  reason text,
  source text,
  created_at timestamptz not null default now()
);

alter table quotes add column if not exists assignment_id uuid;
alter table quotes add column if not exists authority_version int;
alter table quotes add column if not exists label text;
alter table quotes add column if not exists included text;
-- One open booking link per assignment (a repeated tool call cannot make a second).
create unique index if not exists quotes_one_open_per_assignment on quotes (assignment_id) where assignment_id is not null and status in ('open', 'checkout');

alter table app_settings add column if not exists outbound_settings jsonb not null default '{"enabled": false, "live_calls": false}'::jsonb;

-- Server-only tables: no browser access (the service key bypasses RLS; anon has no policy).
alter table outbound_assignments enable row level security;
alter table outbound_events enable row level security;
alter table outbound_calls enable row level security;
alter table outbound_suppression enable row level security;
