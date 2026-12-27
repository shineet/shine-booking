-- Aura 2.2: internal lead assessment (2026-12-27). Additive and safe to run twice. Run after 2026-12-25-aura-2b.sql.
-- Decision support for Shine only: nothing here is shown to callers or used by Aura to price or refuse anything.

-- Profitability settings (target hourly earnings, prep minutes, mileage rate, base location, weights, thresholds).
-- Empty means the defaults in lib/lead-score.js; the app saves the full set.
alter table app_settings add column if not exists profit_settings jsonb not null default '{}'::jsonb;

-- One assessment per lead, recalculated whenever its information changes. Deleting a lead removes its assessment.
create table if not exists lead_assessments (
  client_id             uuid primary key references clients(id) on delete cascade,
  sales_score           integer,          -- 0-100, null when unavailable
  sales_status          text,             -- assessed | preliminary | unavailable
  sales_confidence      numeric,          -- share of the weighted evidence that is known, 0-1
  commercial_score      integer,
  commercial_status     text,
  commercial_confidence numeric,
  classification        text,             -- high_priority | potential | low_priority | unqualified
  human_decision        boolean not null default false,
  human_reasons         text[],
  budget                numeric,          -- only a budget the caller volunteered (or Shine entered)
  quoted_package        text,
  quoted_price          numeric,
  price_status          text,             -- confirmed | quoted | range | unknown
  travel_miles          numeric,
  travel_minutes        integer,          -- round trip
  travel_source         text,             -- map | manual | estimated | unknown
  direct_expenses       numeric,
  total_minutes         integer,
  contribution          numeric,          -- price + confirmed reimbursements - direct expenses (before tax and overhead)
  hourly                numeric,          -- contribution per hour of total commitment
  economics             jsonb,            -- the full breakdown, each line marked confirmed or estimated
  components            jsonb,            -- the score components (null = unknown)
  signals               jsonb not null default '{}'::jsonb,   -- what the calls established (readiness, budget, ...)
  overrides             jsonb not null default '{}'::jsonb,   -- Shine's manual figures; they always win
  missing               text[],
  evidence              jsonb,
  recommendation        text,
  followup_permission   text,
  date_status           text,
  dismissed_at          timestamptz,      -- "done" on its Needs your attention item
  assessed_at           timestamptz not null default now(),
  created_at            timestamptz not null default now()
);
create index if not exists lead_assessments_assessed_at on lead_assessments (assessed_at desc);
create index if not exists lead_assessments_class on lead_assessments (classification);
alter table lead_assessments enable row level security;   -- no policies: only the server (service key) reads or writes it
