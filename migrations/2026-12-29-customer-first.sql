-- Customer-first inbound (Aura 3.0.0, 2026-12-29). Additive only: new columns on aura_calls, a default for the line
-- mode. Safe to run twice. Until it runs, the server skips these writes and the analytics block quietly.
-- Rollback: nothing to undo for the code (the old code never reads these columns); to remove them,
--   alter table aura_calls drop column if exists interaction_pref, ... (each column below).

alter table aura_calls add column if not exists interaction_pref text;        -- personal_callback | details_for_callback | ai_information | ai_booking | undecided | unknown
alter table aura_calls add column if not exists assist_offered boolean;      -- Aura offered help with packages or booking now
alter table aura_calls add column if not exists assist_accepted boolean;     -- true accepted, false declined, null not offered
alter table aura_calls add column if not exists prefers_human boolean;       -- said they would rather speak with Shine
alter table aura_calls add column if not exists ai_discomfort boolean;       -- said they do not want to talk to an A.I. (a callback alone is not this)
alter table aura_calls add column if not exists callback_requested boolean;  -- request_callback succeeded in this call
alter table aura_calls add column if not exists followup_permission text;    -- text | email | call | none | unknown (apart from the callback)

-- Aura-first is the default phone mode for a settings row that has none. A mode already saved is left as it is.
alter table app_settings alter column line_mode set default 'busy';
