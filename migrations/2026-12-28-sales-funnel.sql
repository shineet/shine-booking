-- Aura 2.2: price acceptance and the sales funnel (2026-12-28). Additive, safe to run twice. Run after
-- 2026-12-27-lead-assessment.sql. Internal to Shine: never shown to callers or used by Aura.
alter table lead_assessments add column if not exists price_acceptance       text;   -- accepted | positive | hesitant | rejected | pending | unknown
alter table lead_assessments add column if not exists price_acceptance_basis text;   -- explicit (caller said so) | inferred (AI reading) | shine (corrected)
alter table lead_assessments add column if not exists price_evidence         text;   -- the caller's own words, short
alter table lead_assessments add column if not exists price_acceptance_note  text;   -- e.g. reaction was to another package
alter table lead_assessments add column if not exists indicative_range       text;   -- the range Aura gave, if any
alter table lead_assessments add column if not exists range_acceptance       text;   -- their reaction to the range (not to a package)
alter table lead_assessments add column if not exists funnel_stage           text;   -- inquiry .. converted (now)
alter table lead_assessments add column if not exists funnel_highest         text;   -- furthest verified stage (never goes down)
alter table lead_assessments add column if not exists lead_outcome           text;   -- active | deferred | declined | lost | unavailable | booked
alter table lead_assessments add column if not exists next_action            text;
create index if not exists lead_assessments_created_at on lead_assessments (created_at desc);
