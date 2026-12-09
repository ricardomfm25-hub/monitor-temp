-- STS Core: atomic top-level merge into devices.config.
-- Core (service role) sends only the keys it owns and changed (diagnostics,
-- alert_state, firmware_version, ...). The merge happens in one UPDATE, so a
-- concurrent dashboard change to user settings (limits, intervals, buzzer)
-- is never overwritten by a stale copy read earlier by Core.
-- Rollback: drop function public.sts_patch_device_config(text, jsonb);

create or replace function public.sts_patch_device_config(p_device_code text, p_patch jsonb)
returns void
language sql
security invoker
set search_path = ''
as $$
  update public.devices
     set config = coalesce(config, '{}'::jsonb) || coalesce(p_patch, '{}'::jsonb),
         updated_at = now()
   where device_id = p_device_code
     and jsonb_typeof(coalesce(p_patch, '{}'::jsonb)) = 'object';
$$;

revoke all on function public.sts_patch_device_config(text, jsonb) from public, anon, authenticated;
grant execute on function public.sts_patch_device_config(text, jsonb) to service_role;
