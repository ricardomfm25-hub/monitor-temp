-- Rollback of 20261019204758_core_v1_reliability on STS Staging (owikbpytbatzxrgohizw).
-- Definitions below were read from Staging on 2026-12-09, before the migration was applied.
-- Run only together with a Core/dashboard release that does not use these objects
-- (sts_device_permissions, sts_primary_readings, device_commands, core_*_jobs).
-- Queued jobs and command history in the dropped tables are lost: export them first if needed.
-- readings.temperature/humidity NOT NULL is restored only if no NULL rows were stored.
begin;

drop trigger if exists z_core_device_update_guard on public.devices;
drop trigger if exists core_record_device_command on public.devices;
drop trigger if exists core_audit_device_update on public.devices;

drop policy if exists core_devices_edit on public.devices;
drop policy if exists core_devices_edit_guard on public.devices;
drop policy if exists core_alerts_admin_insert on public.alerts;
do $$
declare t text;
begin
 foreach t in array array['devices','device_access','readings','alerts','profiles',
 'clients','client_users','sites','spaces','sensors','events','event_outcomes',
 'device_components','component_health_events','device_state_snapshots',
 'maintenance_sessions','audit_logs','device_lifecycle_events','device_configurations',
 'sensor_calibrations','ingestion_batches','sensor_readings','device_alert_recipients']
 loop
   execute format('drop policy if exists core_active_actor on public.%I',t);
 end loop;
end $$;
-- authenticated already had UPDATE on devices, INSERT on alerts and USAGE/SELECT
-- on alerts_id_seq before the migration (checked 2026-12-09): grants are kept.

drop function if exists public.sts_regularize_alerts(text,text);
drop function if exists public.sts_transition_communication(text,boolean,timestamptz);
drop function if exists public.sts_claim_notifications();
drop function if exists public.sts_complete_command(text,text,text,jsonb);
drop function if exists public.sts_enqueue_ingestion(uuid,text,text,jsonb,timestamptz,jsonb);
drop function if exists public.sts_device_permissions(text);
drop view if exists public.sts_primary_readings;
drop table if exists public.core_notification_jobs;
drop table if exists public.device_commands;
drop table if exists public.core_ingestion_jobs;

CREATE OR REPLACE FUNCTION public.sts_is_admin()
 RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
  select exists (
    select 1 from public.profiles
    where id = auth.uid()
      and is_active = true
      and role in ('admin', 'super_admin')
  );
$function$;

CREATE OR REPLACE FUNCTION public.sts_can_access_client(p_client_id uuid)
 RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
  select public.sts_is_admin() or exists (
    select 1 from public.client_users cu
    where cu.client_id = p_client_id
      and cu.user_id = auth.uid()
      and cu.active
  );
$function$;

CREATE OR REPLACE FUNCTION public.sts_can_manage_client(p_client_id uuid)
 RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
  select public.sts_is_admin() or exists (
    select 1 from public.client_users cu
    where cu.client_id = p_client_id
      and cu.user_id = auth.uid()
      and cu.active
      and cu.role in ('owner', 'admin')
  );
$function$;

CREATE OR REPLACE FUNCTION public.sts_can_access_device_uuid(p_device_id uuid)
 RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
  select public.sts_is_admin()
    or exists (
      select 1
      from public.devices d
      join public.spaces sp on sp.id = d.space_id
      join public.sites si on si.id = sp.site_id
      join public.client_users cu on cu.client_id = si.client_id
      where d.id = p_device_id
        and cu.user_id = auth.uid()
        and cu.active
    )
    or exists (
      select 1
      from public.devices d
      join public.device_access da on da.device_id = d.device_id
      where d.id = p_device_id
        and da.user_id = auth.uid()
        and coalesce(da.can_view, true)
    );
$function$;

drop function if exists sts_private.audit_device_update();
drop function if exists sts_private.record_device_command();
drop function if exists sts_private.guard_device_update();
drop function if exists sts_private.can_edit_device(uuid);
drop function if exists sts_private.active_user();
drop schema if exists sts_private;

alter table public.readings drop column if exists sensor_semantics_version;
do $$
begin
  if not exists (select 1 from public.readings where temperature is null or humidity is null) then
    alter table public.readings alter column temperature set not null;
    alter table public.readings alter column humidity set not null;
  end if;
end $$;

commit;
