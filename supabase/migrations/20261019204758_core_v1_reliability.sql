-- STS Core V1: additive reliability foundation. LOCAL ONLY; apply after approval.
begin;
create schema if not exists sts_private;
revoke all on schema sts_private from public;
grant usage on schema sts_private to authenticated, service_role;

create or replace function sts_private.active_user()
returns boolean language sql stable security definer set search_path = '' as $$
 select exists(select 1 from public.profiles where id=auth.uid() and is_active=true);
$$;
revoke all on function sts_private.active_user() from public;
grant execute on function sts_private.active_user() to authenticated, service_role;

-- Global administrator is super_admin; client owner/admin are tenant-scoped.
create or replace function public.sts_is_admin()
returns boolean language sql stable security definer set search_path = '' as $$
 select exists(select 1 from public.profiles where id=auth.uid()
   and is_active=true and role='super_admin');
$$;
create or replace function public.sts_can_access_client(p_client_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
 select sts_private.active_user() and (public.sts_is_admin() or exists(
 select 1 from public.client_users where client_id=p_client_id and user_id=auth.uid() and active));
$$;
create or replace function public.sts_can_manage_client(p_client_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
 select sts_private.active_user() and (public.sts_is_admin() or exists(
 select 1 from public.client_users where client_id=p_client_id and user_id=auth.uid()
 and active and role in ('owner','admin')));
$$;
create or replace function public.sts_can_access_device_uuid(p_device_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
 select sts_private.active_user() and (public.sts_is_admin() or exists(
 select 1 from public.devices d join public.spaces sp on sp.id=d.space_id
 join public.sites si on si.id=sp.site_id join public.client_users cu on cu.client_id=si.client_id
 where d.id=p_device_id and cu.user_id=auth.uid() and cu.active) or exists(
 select 1 from public.devices d join public.device_access da on da.device_id=d.device_id
 where d.id=p_device_id and da.user_id=auth.uid() and da.can_view));
$$;
create or replace function sts_private.can_edit_device(p_device_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
 select sts_private.active_user() and (public.sts_is_admin() or exists(
 select 1 from public.devices d join public.spaces sp on sp.id=d.space_id
 join public.sites si on si.id=sp.site_id join public.client_users cu on cu.client_id=si.client_id
 where d.id=p_device_id and cu.user_id=auth.uid() and cu.active and cu.role in ('owner','admin'))
 or exists(select 1 from public.devices d join public.device_access da on da.device_id=d.device_id
 where d.id=p_device_id and da.user_id=auth.uid() and da.can_view and da.can_edit));
$$;
revoke all on function sts_private.can_edit_device(uuid) from public;
grant execute on function sts_private.can_edit_device(uuid) to authenticated, service_role;
create or replace function public.sts_device_permissions(p_device_code text)
returns jsonb language sql stable security invoker set search_path = '' as $$
 select coalesce((select jsonb_build_object(
 'can_view',public.sts_can_access_device_uuid(id),
 'can_edit',sts_private.can_edit_device(id))
 from public.devices where device_id=p_device_code), '{"can_view":false,"can_edit":false}'::jsonb);
$$;
revoke all on function public.sts_device_permissions(text) from public, anon;
grant execute on function public.sts_device_permissions(text) to authenticated;
-- Restrictive guard also covers legacy permissive policies.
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
   execute format('create policy core_active_actor on public.%I as restrictive for all to authenticated using ((select sts_private.active_user())) with check ((select sts_private.active_user()))',t);
 end loop;
end $$;
drop policy if exists core_devices_edit on public.devices;
create policy core_devices_edit on public.devices for update to authenticated
 using(sts_private.can_edit_device(id)) with check(sts_private.can_edit_device(id));
drop policy if exists core_devices_edit_guard on public.devices;
create policy core_devices_edit_guard on public.devices as restrictive for update to authenticated
 using(sts_private.can_edit_device(id)) with check(sts_private.can_edit_device(id));
grant update on public.devices to authenticated;

-- Preserve missing measurements; no rewrite of historical values.
alter table public.readings alter column temperature drop not null;
alter table public.readings alter column humidity drop not null;
alter table public.readings add column if not exists sensor_semantics_version integer;
create or replace view public.sts_primary_readings with(security_invoker=true) as
 select v.*, case when b.raw_payload->>'sensor_semantics_version' in ('2','2.0') then 2 else 1 end as sensor_semantics_version,
 case when b.raw_payload->>'sensor_semantics_version' in ('2','2.0')
 then v.sensor_key in ('ambient_temperature','ambient_humidity')
 else v.sensor_key in ('interior_temperature','interior_humidity') end as is_primary
 from public.sensor_readings_context v join public.ingestion_batches b on b.id=v.ingestion_batch_id;
grant select on public.sts_primary_readings to authenticated, service_role;

create table if not exists public.core_ingestion_jobs(
 id uuid primary key default gen_random_uuid(),
 device_id uuid not null references public.devices(id) on delete restrict,
 idempotency_key text not null, content_hash text not null,
 raw_payload jsonb not null, recorded_at timestamptz not null,
 component_health jsonb, received_at timestamptz not null default now(),
 state text not null default 'pending' check(state in ('pending','complete','conflict')),
 attempts integer not null default 0, next_attempt_at timestamptz not null default now(),
 last_error text, completed_at timestamptz, unique(device_id,idempotency_key)
);
alter table public.core_ingestion_jobs enable row level security;
revoke all on public.core_ingestion_jobs from public, anon, authenticated;
grant select,insert,update on public.core_ingestion_jobs to service_role;
create index if not exists core_ingestion_jobs_pending_idx on public.core_ingestion_jobs(next_attempt_at) where state='pending';
create or replace function public.sts_enqueue_ingestion(p_device_id uuid,p_key text,p_hash text,p_payload jsonb,p_recorded_at timestamptz,p_health jsonb)
returns public.core_ingestion_jobs language plpgsql security invoker set search_path='' as $$
declare job public.core_ingestion_jobs;
begin
 insert into public.core_ingestion_jobs(device_id,idempotency_key,content_hash,raw_payload,recorded_at,component_health)
 values(p_device_id,p_key,p_hash,p_payload,p_recorded_at,p_health)
 on conflict(device_id,idempotency_key) do nothing;
 select * into job from public.core_ingestion_jobs where device_id=p_device_id and idempotency_key=p_key;
 if job.content_hash<>p_hash then raise exception 'telemetry_identity_conflict' using errcode='23505'; end if;
 return job;
end $$;
revoke all on function public.sts_enqueue_ingestion(uuid,text,text,jsonb,timestamptz,jsonb) from public,anon,authenticated;
grant execute on function public.sts_enqueue_ingestion(uuid,text,text,jsonb,timestamptz,jsonb) to service_role;

create table if not exists public.device_commands(
 id uuid primary key default gen_random_uuid(), device_id uuid not null references public.devices(id) on delete restrict,
 token text not null unique, command_type text not null check(command_type='remote_ack'),
 requested_by uuid references auth.users(id), requested_at timestamptz not null default now(),
 expires_at timestamptz not null default now()+interval '10 minutes',
 state text not null default 'pending' check(state in ('pending','delivered','executed','failed','expired','superseded')),
 delivered_at timestamptz, completed_at timestamptz, result jsonb
);
alter table public.device_commands enable row level security;
revoke all on public.device_commands from public,anon,authenticated;
grant select on public.device_commands to authenticated;
grant select,insert,update on public.device_commands to service_role;
create policy commands_read on public.device_commands for select to authenticated
 using(public.sts_can_access_device_uuid(device_id));
create unique index if not exists commands_one_active on public.device_commands(device_id)
 where state in ('pending','delivered');

create or replace function sts_private.guard_device_update()
returns trigger language plpgsql security definer set search_path='' as $$
declare allowed text[] := array['temp_low_c','temp_high_c','hum_low','hum_high','buzzer_enabled',
 'remote_ack_token','remote_ack_requested_at','remote_ack_requested_by'];
begin
 if auth.uid() is not null then
   if not sts_private.active_user() then raise exception 'inactive_user' using errcode='42501'; end if;
   if not public.sts_is_admin() then
     if not sts_private.can_edit_device(old.id) then raise exception 'device_edit_denied' using errcode='42501'; end if;
     if coalesce((old.config->>'client_can_edit_technical')::boolean,false) then
       allowed := allowed || array['hyst_c','hyst_hum','send_interval_s','offline_alert_after_min','display_standby_min'];
     end if;
     if (to_jsonb(new)-array['config','config_version','name','location','updated_at'])
       is distinct from (to_jsonb(old)-array['config','config_version','name','location','updated_at'])
       or (coalesce(new.config,'{}')-allowed) is distinct from (coalesce(old.config,'{}')-allowed) then
       raise exception 'protected_device_fields' using errcode='42501';
     end if;
   end if;
   if new.config is distinct from old.config then
     new.config_version := coalesce(old.config_version,0)+1;
   else
     -- A caller cannot forge a version without a configuration mutation.
     new.config_version := old.config_version;
   end if;
 end if;
 -- Force monotonic CAS token, including writes made by old clients.
 new.updated_at := greatest(clock_timestamp(),coalesce(old.updated_at,'epoch')+interval '1 microsecond');
 return new;
end $$;
revoke all on function sts_private.guard_device_update() from public;
drop trigger if exists z_core_device_update_guard on public.devices;
create trigger z_core_device_update_guard before update on public.devices
 for each row execute function sts_private.guard_device_update();

create or replace function sts_private.record_device_command()
returns trigger language plpgsql security definer set search_path='' as $$
declare token_value text := new.config->>'remote_ack_token';
begin
 if token_value is not null and token_value<>'' and token_value is distinct from old.config->>'remote_ack_token' then
   update public.device_commands set state='superseded',completed_at=now()
     where device_id=new.id and state in ('pending','delivered');
   insert into public.device_commands(device_id,token,command_type,requested_by)
     values(new.id,token_value,'remote_ack',auth.uid());
 end if;
 return new;
end $$;
revoke all on function sts_private.record_device_command() from public;
drop trigger if exists core_record_device_command on public.devices;
create trigger core_record_device_command after update on public.devices
 for each row execute function sts_private.record_device_command();

-- Result is authenticated by the backend's per-device token. Legacy counters are NOT execution proof.
create or replace function public.sts_complete_command(p_device_code text,p_token text,p_state text,p_result jsonb)
returns public.device_commands language plpgsql security invoker set search_path='' as $$
declare cmd public.device_commands;
begin
 if p_state not in ('executed','failed') then raise exception 'invalid_command_result'; end if;
 select c.* into cmd from public.device_commands c join public.devices d on d.id=c.device_id
 where d.device_id=p_device_code and c.token=p_token for update of c;
 if not found then raise exception 'unknown_command'; end if;
 if cmd.state in ('executed','failed') then
   if cmd.state<>p_state or cmd.result is distinct from p_result then raise exception 'command_result_conflict'; end if;
   return cmd;
 end if;
 if cmd.state not in ('pending','delivered') or cmd.expires_at<=now() then raise exception 'command_expired_or_closed'; end if;
 update public.device_commands set state=p_state,result=p_result,completed_at=now()
 where id=cmd.id returning * into cmd;
 return cmd;
end $$;
revoke all on function public.sts_complete_command(text,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.sts_complete_command(text,text,text,jsonb) to service_role;

-- User-facing config mutations receive an append-only audit record.
create or replace function sts_private.audit_device_update()
returns trigger language plpgsql security definer set search_path='' as $$
begin
 if auth.uid() is not null and (new.config is distinct from old.config or new.name is distinct from old.name or new.location is distinct from old.location) then
   insert into public.audit_logs(actor_user_id,actor_type,action,target_type,target_id,device_id,before_summary,after_summary,source,result)
   values(auth.uid(),'user','device.config.update','device',new.id::text,new.id,
     jsonb_build_object('config_version',old.config_version),
     jsonb_build_object('config_version',new.config_version),'core_device_trigger','success');
 end if;
 return new;
end $$;
revoke all on function sts_private.audit_device_update() from public;
drop trigger if exists core_audit_device_update on public.devices;
create trigger core_audit_device_update after update on public.devices for each row execute function sts_private.audit_device_update();

create table public.core_notification_jobs (
 id uuid primary key default gen_random_uuid(), device_id uuid not null references public.devices(id),
 kind text not null check(kind in ('offline','online')), snapshot jsonb not null,
 state text not null default 'pending' check(state in ('pending','sending','sent')),
 lease_until timestamptz, lease_id uuid, attempts integer not null default 0,
 next_attempt_at timestamptz not null default now(), last_error text, created_at timestamptz not null default now()
);
alter table public.core_notification_jobs enable row level security;
revoke all on public.core_notification_jobs from public,anon,authenticated;
grant select,insert,update on public.core_notification_jobs to service_role;
create or replace function public.sts_claim_notifications()
returns setof public.core_notification_jobs language sql security invoker set search_path='' as $$
 update public.core_notification_jobs j set state='sending', lease_id=gen_random_uuid(),
 lease_until=now()+interval '2 minutes', attempts=attempts+1
 where id in(select id from public.core_notification_jobs where
 (state='pending' and next_attempt_at<=now()) or (state='sending' and lease_until<now())
 order by created_at limit 10 for update skip locked) returning j.*;
$$;
revoke all on function public.sts_claim_notifications() from public,anon,authenticated;
grant execute on function public.sts_claim_notifications() to service_role;
create or replace function public.sts_transition_communication(p_code text,p_offline boolean,p_expected_seen timestamptz)
returns boolean language plpgsql security invoker set search_path='' as $$
declare d public.devices; ctx record; changed_at timestamptz:=clock_timestamp(); c jsonb;
begin
 select * into d from public.devices where device_id=p_code for update;
 if not found or d.last_seen is distinct from p_expected_seen then return false; end if;
 if coalesce((d.config#>>'{alert_state,offline_active}')::boolean,false)=p_offline then return false; end if;
 c:=coalesce(d.config,'{}');
 c:=jsonb_set(c,'{alert_state}',coalesce(c->'alert_state','{}') || jsonb_build_object(
 'offline_active',p_offline,
 case when p_offline then 'offline_last_triggered_at' else 'offline_last_resolved_at' end,changed_at));
 update public.devices set config=c, status=case when p_offline then 'OFFLINE' else status end where id=d.id;
 insert into public.device_state_snapshots(device_id,operational_state,component_health_state,
   communication_state,maintenance_state,observed_at,source,evidence)
 values(d.id,'UNKNOWN','UNKNOWN',case when p_offline then 'OFFLINE' else 'ONLINE' end,
   case when (c#>>'{maintenance,active_until}')::timestamptz>changed_at then 'ACTIVE' else 'INACTIVE' end,
   changed_at,'communication_transition',jsonb_build_object('last_seen',d.last_seen));
 insert into public.alerts(device_id,type,event,title,message,sent_at,alert_status)
 values(d.device_id,'offline',case when p_offline then 'triggered' else 'resolved' end,
 case when p_offline then 'Dispositivo offline' else 'Dispositivo novamente online' end,
 'Transição de comunicação registada pelo STS Core.',changed_at,case when p_offline then 'OPEN' else 'RESOLVED' end);
 select sp.id as space_id,si.id as site_id,si.client_id into ctx
 from public.spaces sp join public.sites si on si.id=sp.site_id where sp.id=d.space_id;
 if found then
 insert into public.events(client_id,site_id,space_id,device_id,event_type,start_time,severity,source,description)
 values(ctx.client_id,ctx.site_id,ctx.space_id,d.id,case when p_offline then 'device_offline' else 'device_online' end,
 changed_at,case when p_offline then 'warning' else 'info' end,'system','Transição de comunicação Core');
 end if;
 insert into public.core_notification_jobs(device_id,kind,snapshot)
 values(d.id,case when p_offline then 'offline' else 'online' end,to_jsonb(d));
 return true;
end $$;
revoke all on function public.sts_transition_communication(text,boolean,timestamptz) from public,anon,authenticated;
grant execute on function public.sts_transition_communication(text,boolean,timestamptz) to service_role;


create policy core_alerts_admin_insert on public.alerts for insert to authenticated
 with check(public.sts_is_admin());
grant insert on public.alerts to authenticated;
grant usage,select on sequence public.alerts_id_seq to authenticated;
create or replace function public.sts_regularize_alerts(p_code text,p_note text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare d public.devices; c jsonb; state jsonb; ts timestamptz:=clock_timestamp();
begin
 if not public.sts_is_admin() then raise exception 'admin_required' using errcode='42501'; end if;
 select * into d from public.devices where device_id=p_code for update;
 if not found then raise exception 'unknown_device'; end if;
 c:=coalesce(d.config,'{}');
 if d.last_seen is null or d.last_seen < ts-make_interval(secs=>greatest(180,
 coalesce((c->>'offline_alert_after_min')::integer,6)*60,coalesce((c->>'send_interval_s')::integer,60)*2.5)::double precision)
 or d.last_temperature is null or d.last_humidity is null
 or d.last_temperature not between coalesce((c->>'temp_low_c')::numeric,18) and coalesce((c->>'temp_high_c')::numeric,25)
 or d.last_humidity not between coalesce((c->>'hum_low')::numeric,30) and coalesce((c->>'hum_high')::numeric,60)
 then raise exception 'unsafe_regularization'; end if;
 state:=coalesce(c->'alert_state','{}') || jsonb_build_object('temp_active',false,'hum_active',false,
 'offline_active',false,'temp_last_resolved_at',ts,'hum_last_resolved_at',ts,'offline_last_resolved_at',ts);
 update public.devices set config=jsonb_set(c,'{alert_state}',state),status='NORMAL' where id=d.id;
 insert into public.alerts(device_id,type,event,title,message,temperature,humidity,sent_at,alert_status)
 values(d.device_id,'system','resolved','Alertas regularizados manualmente',left(p_note,240),
 d.last_temperature,d.last_humidity,ts,'RESOLVED');
 return jsonb_build_object('alert_state',state,'status','NORMAL','message','Alertas regularizados com sucesso.');
end $$;
revoke all on function public.sts_regularize_alerts(text,text) from public,anon;
grant execute on function public.sts_regularize_alerts(text,text) to authenticated;

commit;

