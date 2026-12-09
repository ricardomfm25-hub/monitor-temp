-- REVERSÃO de 2026-12-08-rls-performance-staging.sql (STS Staging, owikbpytbatzxrgohizw).
-- Definições exatas das políticas antes da alteração, lidas de pg_policies em 2026-12-08.
begin;

drop policy if exists sts_readings_scoped_read on public.readings;
drop policy if exists sts_readings_tenant_guard on public.readings;
drop policy if exists sts_alerts_scoped_read on public.alerts;
drop policy if exists sts_alerts_tenant_guard on public.alerts;
drop policy if exists ingestion_batches_device_read on public.ingestion_batches;
drop policy if exists sensors_device_read on public.sensors;
drop policy if exists sensor_readings_device_read on public.sensor_readings;

create policy alerts_select_by_access on public.alerts as PERMISSIVE for SELECT to authenticated using ((EXISTS ( SELECT 1
   FROM device_access da
  WHERE ((da.device_id = alerts.device_id) AND (da.user_id = auth.uid()) AND (da.can_view = true)))));
create policy alerts_super_admin_select on public.alerts as PERMISSIVE for SELECT to authenticated using (is_super_admin());
create policy sts_alerts_scoped_read on public.alerts as PERMISSIVE for SELECT to authenticated using (sts_can_access_device_code(device_id));
create policy sts_alerts_tenant_guard on public.alerts as RESTRICTIVE for SELECT to authenticated using (sts_can_access_device_code(device_id));
create policy ingestion_batches_device_read on public.ingestion_batches as PERMISSIVE for SELECT to authenticated using (sts_can_access_device_uuid(device_id));
create policy readings_select_by_access on public.readings as PERMISSIVE for SELECT to authenticated using ((EXISTS ( SELECT 1
   FROM device_access da
  WHERE ((da.device_id = readings.device_id) AND (da.user_id = auth.uid()) AND (da.can_view = true)))));
create policy readings_super_admin_select on public.readings as PERMISSIVE for SELECT to authenticated using (is_super_admin());
create policy sts_readings_scoped_read on public.readings as PERMISSIVE for SELECT to authenticated using (sts_can_access_device_code(device_id));
create policy sts_readings_tenant_guard on public.readings as RESTRICTIVE for SELECT to authenticated using (sts_can_access_device_code(device_id));
create policy sensor_readings_device_read on public.sensor_readings as PERMISSIVE for SELECT to authenticated using ((EXISTS ( SELECT 1
   FROM sensors s
  WHERE ((s.id = sensor_readings.sensor_id) AND sts_can_access_device_uuid(s.device_id)))));
create policy sensors_device_read on public.sensors as PERMISSIVE for SELECT to authenticated using (sts_can_access_device_uuid(device_id));

drop function if exists public.sts_accessible_device_codes();
drop function if exists public.sts_accessible_device_uuids();

commit;
