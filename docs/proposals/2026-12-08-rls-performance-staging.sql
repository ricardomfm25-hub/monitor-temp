-- PROPOSTA — NÃO APLICADA. Rever e aprovar antes de aplicar, primeiro só em STS Staging (owikbpytbatzxrgohizw).
-- Problema: /api/sts/device/[id]/overview e /history falham com 57014 (statement timeout, 8 s para "authenticated").
-- Causa: as políticas RLS de SELECT chamam sts_can_access_device_code()/sts_can_access_device_uuid() POR LINHA
--        (3 políticas permissivas + 1 restritiva em readings/alerts; 2 níveis em sensor_readings_context).
--        Medido em Staging (super_admin, readings, 30 dias, ~4 900 linhas): 7 612 ms.
--        Mesma consulta com o conjunto de dispositivos calculado uma vez: 3,5 ms (simulação sem DDL).
-- Semântica: o acesso efetivo hoje é sts_can_access_device_code() (a política restritiva *_tenant_guard
--        obriga-a sempre). Esta proposta mantém exatamente essa regra, só a calcula uma vez por consulta.

begin;

-- 1) Conjuntos de dispositivos acessíveis ao utilizador atual (mesma lógica de sts_can_access_device_uuid).
create or replace function public.sts_accessible_device_uuids()
returns setof uuid
language sql stable security definer
set search_path = ''
as $$
  select d.id from public.devices d where public.sts_is_admin()
  union
  select d.id
    from public.devices d
    join public.spaces sp on sp.id = d.space_id
    join public.sites si on si.id = sp.site_id
    join public.client_users cu on cu.client_id = si.client_id
   where cu.user_id = (select auth.uid()) and cu.active
  union
  select d.id
    from public.devices d
    join public.device_access da on da.device_id = d.device_id
   where da.user_id = (select auth.uid()) and coalesce(da.can_view, true)
$$;

create or replace function public.sts_accessible_device_codes()
returns setof text
language sql stable security definer
set search_path = ''
as $$
  select d.device_id from public.devices d
   where d.id in (select public.sts_accessible_device_uuids())
$$;

revoke all on function public.sts_accessible_device_uuids() from public, anon;
revoke all on function public.sts_accessible_device_codes() from public, anon;
grant execute on function public.sts_accessible_device_uuids() to authenticated;
grant execute on function public.sts_accessible_device_codes() to authenticated;

-- 2) readings: 3 permissivas + 1 restritiva -> 1 permissiva + 1 restritiva, avaliadas uma vez por consulta.
drop policy if exists readings_select_by_access on public.readings;
drop policy if exists readings_super_admin_select on public.readings;
drop policy if exists sts_readings_scoped_read on public.readings;
drop policy if exists sts_readings_tenant_guard on public.readings;
create policy sts_readings_scoped_read on public.readings
  for select to authenticated
  using (device_id in (select public.sts_accessible_device_codes()));
create policy sts_readings_tenant_guard on public.readings
  as restrictive for select to authenticated
  using (device_id in (select public.sts_accessible_device_codes()));

-- 3) alerts: igual a readings (só SELECT; políticas de escrita ficam como estão).
drop policy if exists alerts_select_by_access on public.alerts;
drop policy if exists alerts_super_admin_select on public.alerts;
drop policy if exists sts_alerts_scoped_read on public.alerts;
drop policy if exists sts_alerts_tenant_guard on public.alerts;
create policy sts_alerts_scoped_read on public.alerts
  for select to authenticated
  using (device_id in (select public.sts_accessible_device_codes()));
create policy sts_alerts_tenant_guard on public.alerts
  as restrictive for select to authenticated
  using (device_id in (select public.sts_accessible_device_codes()));

-- 4) Tabelas por trás da vista sensor_readings_context (security_invoker=true).
drop policy if exists ingestion_batches_device_read on public.ingestion_batches;
create policy ingestion_batches_device_read on public.ingestion_batches
  for select to authenticated
  using (device_id in (select public.sts_accessible_device_uuids()));

drop policy if exists sensors_device_read on public.sensors;
create policy sensors_device_read on public.sensors
  for select to authenticated
  using (device_id in (select public.sts_accessible_device_uuids()));

drop policy if exists sensor_readings_device_read on public.sensor_readings;
create policy sensor_readings_device_read on public.sensor_readings
  for select to authenticated
  using (sensor_id in (
    select s.id from public.sensors s
     where s.device_id in (select public.sts_accessible_device_uuids())
  ));

commit;

-- Validação depois de aplicar (Staging):
--  a) Testes de isolamento: utilizador sem acesso vê 0 linhas; client_user só vê os dispositivos do cliente;
--     device_access com can_view=false não vê; super_admin vê tudo (supabase/tests).
--  b) EXPLAIN ANALYZE como authenticated: readings 30 d < 100 ms; sensor_readings_context 24 h < 100 ms.
--  c) Dashboard: abrir STS Cold Staging Bench 01 e confirmar overview 200 e gráficos de 7 dias.
--  d) get_runtime_errors no Vercel sem novos 57014.
-- Reverter: repor as definições anteriores das políticas (guardadas em pg_policies antes de aplicar).
