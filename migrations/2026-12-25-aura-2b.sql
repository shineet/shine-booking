-- Aura 2.0, part b (2026-12-25). Follow-up texts start only for links made AFTER Shine switches them on.
-- Additive and safe to run twice. Run after 2026-12-25-aura-2.sql.
alter table app_settings add column if not exists followups_enabled_at timestamptz;

create or replace function app_settings_followups_stamp() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.followups_enabled is true and coalesce(old.followups_enabled, false) is false then
    new.followups_enabled_at := now();
  elsif new.followups_enabled is not true then
    new.followups_enabled_at := null;
  end if;
  return new;
end $$;

drop trigger if exists app_settings_followups_stamp on app_settings;
create trigger app_settings_followups_stamp before update on app_settings
  for each row execute function app_settings_followups_stamp();
