-- Outbound Aura by text and email (2026-12-29). Additive only, safe to run twice. Needs 2026-12-28-outbound.sql first.
-- Nothing existing is renamed, dropped or rewritten; existing rows get NULLs or defaults that mean "as before".

-- Conversation lookups and follow-ups on the assignment.
alter table outbound_assignments add column if not exists email_lc text;
alter table outbound_assignments add column if not exists next_followup_at timestamptz;
alter table outbound_assignments add column if not exists lock_until timestamptz;   -- one Aura turn at a time per lead
create index if not exists outbound_assignments_email on outbound_assignments (email_lc);
create index if not exists outbound_assignments_followup on outbound_assignments (next_followup_at) where next_followup_at is not null;

-- Who wrote an outbound message (aura | shine; NULL = written before this, by the app or Shine) and the provider's id.
alter table messages add column if not exists sent_by text;
alter table messages add column if not exists provider_id text;
create index if not exists messages_provider on messages (provider_id) where provider_id is not null;

-- Every send Aura or Shine makes from Outbound, keyed so the same message can never go twice.
create table if not exists outbound_sends (
  key text primary key,
  assignment_id uuid not null references outbound_assignments(id) on delete cascade,
  channel text not null,                 -- sms | email
  status text not null default 'sending',-- sending | sent | delivered | failed | unknown | cancelled
  provider_id text,                      -- Twilio SID / Resend id
  error text,
  created_at timestamptz not null default now()
);
create index if not exists outbound_sends_assignment on outbound_sends (assignment_id, created_at);
create index if not exists outbound_sends_provider on outbound_sends (provider_id) where provider_id is not null;

-- Provider events already handled (Twilio MessageSid, email Message-ID): a repeated webhook does nothing.
create table if not exists outbound_inbox (
  key text primary key,
  at timestamptz not null default now()
);

-- Messages waiting for Shine (approval mode, or held because they broke a rule).
create table if not exists outbound_drafts (
  id uuid primary key default gen_random_uuid(),
  assignment_id uuid not null references outbound_assignments(id) on delete cascade,
  channel text not null,
  text text not null,
  trigger text,
  status text not null default 'pending', -- pending | sent | rejected
  problems jsonb,
  tools jsonb,
  created_at timestamptz not null default now()
);
create index if not exists outbound_drafts_pending on outbound_drafts (assignment_id) where status = 'pending';

alter table outbound_sends enable row level security;
alter table outbound_inbox enable row level security;
alter table outbound_drafts enable row level security;
