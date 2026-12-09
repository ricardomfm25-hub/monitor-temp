-- STS Core: desired vs reported device configuration (Fase 3).
-- Desired state stays in devices.config / devices.config_version (written by
-- users through the dashboard). Reported state is what the device confirms it
-- applied; only Core (service_role) writes it. The existing guard trigger
-- already blocks non-admin users from changing these columns.
-- Rollback:
--   drop trigger if exists zz_core_config_updated_at on public.devices;
--   drop function if exists sts_private.stamp_config_update();
--   alter table public.devices drop column if exists reported_config,
--     drop column if exists reported_config_version,
--     drop column if exists reported_config_at,
--     drop column if exists config_updated_at;

alter table public.devices
  add column if not exists reported_config jsonb,
  add column if not exists reported_config_version integer,
  add column if not exists reported_config_at timestamptz,
  add column if not exists config_updated_at timestamptz;

comment on column public.devices.reported_config is
  'Last configuration the device confirmed: {applied, rejected[], firmware_version}. Written by Core only.';
comment on column public.devices.reported_config_version is
  'config_version the device confirmed it processed. Equal to config_version = in sync.';
comment on column public.devices.config_updated_at is
  'When config_version (desired state) last changed. Used to show how long a change is pending.';

-- Runs after z_core_device_update_guard (alphabetical order), so it sees the
-- config_version that the guard computed.
create or replace function sts_private.stamp_config_update()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.config_version is distinct from old.config_version then
    new.config_updated_at := clock_timestamp();
  end if;
  return new;
end $$;
revoke all on function sts_private.stamp_config_update() from public;

drop trigger if exists zz_core_config_updated_at on public.devices;
create trigger zz_core_config_updated_at before update on public.devices
  for each row execute function sts_private.stamp_config_update();
