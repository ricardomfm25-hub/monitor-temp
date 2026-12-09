-- STS weekly email report: aggregate in the database.
-- The old report fetched raw readings through the API, which returns at most
-- 1000 rows, so a week at one reading per minute was cut to ~16 hours.
-- Read-only, service_role only.
-- Rollback:
--   drop function if exists public.sts_weekly_report_daily(timestamptz, timestamptz, text);
--   drop function if exists public.sts_weekly_report_alerts(timestamptz, timestamptz);

create or replace function public.sts_weekly_report_daily(
  p_since timestamptz,
  p_until timestamptz,
  p_tz text default 'Europe/Lisbon'
)
returns table (
  device_id text,
  day date,
  readings bigint,
  temp_min real,
  temp_max real,
  temp_avg double precision,
  hum_min real,
  hum_max real,
  hum_avg double precision,
  out_of_range bigint
)
language sql stable security invoker set search_path = '' as $$
  select
    r.device_id,
    (r.created_at at time zone p_tz)::date as day,
    count(*) as readings,
    min(r.temperature) as temp_min,
    max(r.temperature) as temp_max,
    avg(r.temperature) as temp_avg,
    min(r.humidity) as hum_min,
    max(r.humidity) as hum_max,
    avg(r.humidity) as hum_avg,
    count(*) filter (
      where r.temperature < nullif(d.config->>'temp_low_c', '')::real
         or r.temperature > nullif(d.config->>'temp_high_c', '')::real
         or r.humidity < nullif(d.config->>'hum_low', '')::real
         or r.humidity > nullif(d.config->>'hum_high', '')::real
    ) as out_of_range
  from public.readings r
  left join public.devices d on d.device_id = r.device_id
  where r.created_at >= p_since and r.created_at < p_until
  group by r.device_id, (r.created_at at time zone p_tz)::date
  order by r.device_id, day;
$$;

create or replace function public.sts_weekly_report_alerts(
  p_since timestamptz,
  p_until timestamptz
)
returns table (device_id text, type text, event text, total bigint)
language sql stable security invoker set search_path = '' as $$
  select a.device_id, a.type, a.event, count(*) as total
  from public.alerts a
  where a.sent_at >= p_since and a.sent_at < p_until
  group by a.device_id, a.type, a.event;
$$;

revoke all on function public.sts_weekly_report_daily(timestamptz, timestamptz, text) from public, anon, authenticated;
revoke all on function public.sts_weekly_report_alerts(timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.sts_weekly_report_daily(timestamptz, timestamptz, text) to service_role;
grant execute on function public.sts_weekly_report_alerts(timestamptz, timestamptz) to service_role;
