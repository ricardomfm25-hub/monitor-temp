-- Prepared, NOT executed in this task. Disposable DB only, after all migrations.
-- No real devices or recipients. Rollback keeps all fixtures local to this transaction.
begin;
do $$
declare
 u uuid:=gen_random_uuid(); d uuid:=gen_random_uuid(); b uuid:=gen_random_uuid();
 job public.core_ingestion_jobs; cmd public.device_commands; count_before integer;
 old_version integer; affected integer; claim_count integer;
begin
 if exists(select 1 from public.core_notification_jobs) then
   raise exception 'reliability_test_requires_empty_notification_queue_and_stopped_workers';
 end if;
 insert into auth.users(id,instance_id,aud,role,email,encrypted_password,raw_app_meta_data,raw_user_meta_data)
 values(u,'00000000-0000-0000-0000-000000000000','authenticated','authenticated',
 'core-v1-test@example.invalid','','{}','{}');
 insert into public.profiles(id,email,role,is_active) values(u,'core-v1-test@example.invalid','viewer',true)
 on conflict(id) do update set role='viewer',is_active=true;
 insert into public.devices(id,device_id,config,status,last_seen,updated_at) values
 (d,'CORE-V1-TEST-A','{"temp_low_c":18,"temp_high_c":25,"hum_low":30,"hum_high":60,"alert_state":{"offline_active":false}}','NORMAL',now()-interval '1 hour',now()),
 (b,'CORE-V1-TEST-B','{}','NORMAL',now(),now());
 insert into public.device_access(user_id,device_id,can_view,can_edit) values(u,'CORE-V1-TEST-A',true,true);

 perform set_config('request.jwt.claim.sub',u::text,true);
 perform set_config('request.jwt.claim.role','authenticated',true);
 execute 'set local role authenticated';
 if not (public.sts_device_permissions('CORE-V1-TEST-A')->>'can_edit')::boolean then raise exception 'edit_missing'; end if;
 if (public.sts_device_permissions('CORE-V1-TEST-B')->>'can_view')::boolean then raise exception 'cross_device_leak'; end if;
 begin
   update public.devices set config=config||'{"client_can_edit_technical":true}' where id=d;
   raise exception 'technical_bypass_allowed';
 exception when insufficient_privilege then null;
 end;
 update public.devices set config=config||'{"temp_low_c":19}' where id=d;
 get diagnostics affected = row_count;
 if affected<>1 then raise exception 'authorized_update_silently_denied'; end if;
 select config_version into old_version from public.devices where id=d;
 update public.devices set config_version=999999 where id=d;
 if (select config_version from public.devices where id=d) is distinct from old_version then raise exception 'forged_config_version'; end if;
 update public.devices set name='forbidden' where id=b;
 get diagnostics affected = row_count;
 if affected<>0 then raise exception 'cross_device_update'; end if;
 begin
   perform public.sts_claim_notifications();
   raise exception 'user_claimed_private_queue';
 exception when insufficient_privilege then null;
 end;
 execute 'reset role';
 perform set_config('request.jwt.claim.sub','',true);
 perform set_config('request.jwt.claim.role','service_role',true);
 update public.profiles set is_active=false where id=u;
 perform set_config('request.jwt.claim.sub',u::text,true);
 perform set_config('request.jwt.claim.role','authenticated',true);
 execute 'set local role authenticated';
 if (public.sts_device_permissions('CORE-V1-TEST-A')->>'can_view')::boolean then raise exception 'inactive_access'; end if;
 execute 'reset role';
 perform set_config('request.jwt.claim.sub','',true);
 perform set_config('request.jwt.claim.role','service_role',true);

 execute 'set local role service_role';
 job:=public.sts_enqueue_ingestion(d,'seq:1','hash-a','{"temperature":null}',now(),null);
 if job.raw_payload->'temperature' is distinct from 'null'::jsonb then raise exception 'null_corrupted'; end if;
 if (public.sts_enqueue_ingestion(d,'seq:1','hash-a','{"temperature":null}',now(),null)).id is distinct from job.id then raise exception 'duplicate_job'; end if;
 begin
   perform public.sts_enqueue_ingestion(d,'seq:1','hash-b','{"temperature":20}',now(),null);
   raise exception 'conflict_accepted';
 exception when unique_violation then null;
 end;
 select count(*) into count_before from public.alerts where device_id='CORE-V1-TEST-A';
 perform public.sts_transition_communication('CORE-V1-TEST-A',true,(select last_seen from public.devices where id=d));
 perform public.sts_transition_communication('CORE-V1-TEST-A',true,(select last_seen from public.devices where id=d));
 perform public.sts_transition_communication('CORE-V1-TEST-A',false,(select last_seen from public.devices where id=d));
 if (select count(*) from public.alerts where device_id='CORE-V1-TEST-A')<>count_before+2 then raise exception 'duplicate_or_missing_transition'; end if;
 if (select count(*) from public.core_notification_jobs where device_id=d)<>2 then raise exception 'notification_not_durable'; end if;
 select count(*) into claim_count from public.sts_claim_notifications();
 if claim_count<>2 then raise exception 'notification_claim_missing'; end if;
 if exists(select 1 from public.sts_claim_notifications()) then raise exception 'live_lease_reclaimed'; end if;
 update public.core_notification_jobs set lease_until=now()-interval '1 second' where device_id=d;
 select count(*) into claim_count from public.sts_claim_notifications();
 if claim_count<>2 then raise exception 'expired_lease_not_recovered'; end if;

 update public.devices set config=config||'{"remote_ack_token":"test-command-unique"}' where id=d;
 cmd:=public.sts_complete_command('CORE-V1-TEST-A','test-command-unique','executed','{"observed":true}');
 if cmd.state<>'executed' then raise exception 'command_not_complete'; end if;
 perform public.sts_complete_command('CORE-V1-TEST-A','test-command-unique','executed','{"observed":true}');
 begin
   perform public.sts_complete_command('CORE-V1-TEST-A','test-command-unique','failed','{}');
   raise exception 'conflicting_result_accepted';
 exception when raise_exception then
   if sqlerrm<>'command_result_conflict' then raise; end if;
 end;
 begin
   perform public.sts_complete_command('CORE-V1-TEST-B','test-command-unique','executed','{}');
   raise exception 'cross_device_command';
 exception when raise_exception then
   if sqlerrm<>'unknown_command' then raise; end if;
 end;
 execute 'reset role';
end $$;
rollback;
