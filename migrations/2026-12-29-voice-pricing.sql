alter table app_settings add column if not exists voice_settings jsonb not null default '{"pricing": true}'::jsonb;
