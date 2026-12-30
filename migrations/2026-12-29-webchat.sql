-- Website chat (Aura on texasmentalist.com). Shine 2026-12-29: "a configuration that I can enable or disable the aura
-- giving pricing info". pricing true = the chat follows the phone line's price rules; false = no prices, ranges or
-- booking links in the chat, Aura offers Shine instead. Default ON (Law 8). Set in the ShineBooking app.
alter table app_settings add column if not exists webchat_settings jsonb not null default '{"pricing": true}'::jsonb;
