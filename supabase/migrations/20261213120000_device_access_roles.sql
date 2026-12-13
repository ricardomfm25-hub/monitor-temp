-- STS Cold: acessos por dispositivo (13/12/2026)
-- Regras:
--   * 1 admin por dispositivo (predefinicao); o admin escolhe os viewers.
--   * Ate 5 viewers por dispositivo (o admin nao conta).
--   * Viewer = so leitura (can_edit = false). Admin = pode ver e editar.
--   * Membros de um cliente so veem TODOS os dispositivos do cliente se forem owner/admin
--     do cliente; os restantes veem apenas os dispositivos que lhes foram atribuidos.
-- Aditiva e reversivel (ver fim do ficheiro). Aplicar primeiro no Staging.

alter table public.device_access
  add column if not exists access_role text not null default 'viewer';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'device_access_role_check') then
    alter table public.device_access
      add constraint device_access_role_check check (access_role in ('admin', 'viewer'));
  end if;
end $$;

-- Dados existentes: 1 admin por dispositivo = a primeira linha com edicao; as outras ficam viewers.
with ranked as (
  select id, can_edit,
         row_number() over (partition by device_id order by can_edit desc, created_at, id) as rn
  from public.device_access
)
update public.device_access da
   set access_role = case when r.rn = 1 and r.can_edit then 'admin' else 'viewer' end
  from ranked r
 where r.id = da.id;

create unique index if not exists device_access_one_admin_per_device
  on public.device_access (device_id) where access_role = 'admin';
create unique index if not exists device_access_user_device_uniq
  on public.device_access (user_id, device_id);

-- Guarda: normaliza permissoes e impoe o limite de 5 viewers (com bloqueio contra corridas).
create or replace function sts_private.device_access_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(new.device_id, 0));
  if new.access_role = 'admin' then
    new.can_view := true;
    new.can_edit := true;
  else
    new.can_edit := false;
    if (select count(*) from public.device_access d
         where d.device_id = new.device_id and d.access_role = 'viewer'
           and d.id is distinct from new.id) >= 5 then
      raise exception 'Limite de 5 viewers por dispositivo atingido.'
        using errcode = 'check_violation';
    end if;
  end if;
  return new;
end $$;
revoke all on function sts_private.device_access_guard() from public;

drop trigger if exists device_access_guard on public.device_access;
create trigger device_access_guard
  before insert or update of access_role, device_id, can_edit, can_view on public.device_access
  for each row execute function sts_private.device_access_guard();

-- O utilizador autenticado e o admin deste dispositivo?
create or replace function sts_private.is_device_admin(p_device_code text)
returns boolean language sql stable security definer set search_path = '' as $$
  select sts_private.active_user() and exists (
    select 1 from public.device_access da
     where da.device_id = p_device_code and da.user_id = auth.uid()
       and da.access_role = 'admin' and da.can_view);
$$;
revoke all on function sts_private.is_device_admin(text) from public;
grant execute on function sts_private.is_device_admin(text) to authenticated, service_role;

create or replace function public.sts_is_device_admin(p_device_code text)
returns boolean language sql stable security invoker set search_path = '' as $$
  select sts_private.is_device_admin(p_device_code);
$$;
revoke all on function public.sts_is_device_admin(text) from public, anon;
grant execute on function public.sts_is_device_admin(text) to authenticated;

-- O admin do dispositivo ve a lista de quem tem acesso ao seu dispositivo.
drop policy if exists sts_device_access_scoped_read on public.device_access;
create policy sts_device_access_scoped_read on public.device_access for select to authenticated
  using (user_id = auth.uid() or public.sts_is_admin() or sts_private.is_device_admin(device_id));
drop policy if exists sts_device_access_tenant_guard on public.device_access;
create policy sts_device_access_tenant_guard on public.device_access as restrictive for select to authenticated
  using (user_id = auth.uid() or public.sts_is_admin() or sts_private.is_device_admin(device_id));

-- Visibilidade: membros simples do cliente deixam de ver todos os dispositivos do cliente.
create or replace function public.sts_can_access_device_uuid(p_device_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
 select sts_private.active_user() and (public.sts_is_admin() or exists(
 select 1 from public.devices d join public.spaces sp on sp.id=d.space_id
 join public.sites si on si.id=sp.site_id join public.client_users cu on cu.client_id=si.client_id
 where d.id=p_device_id and cu.user_id=auth.uid() and cu.active and cu.role in ('owner','admin')) or exists(
 select 1 from public.devices d join public.device_access da on da.device_id=d.device_id
 where d.id=p_device_id and da.user_id=auth.uid() and da.can_view));
$$;

-- REVERSAO (se necessario):
--   drop trigger device_access_guard on public.device_access;
--   drop function sts_private.device_access_guard(); drop function public.sts_is_device_admin(text);
--   drop function sts_private.is_device_admin(text);
--   drop index device_access_one_admin_per_device, device_access_user_device_uniq;
--   alter table public.device_access drop column access_role;
--   (recriar sts_can_access_device_uuid e as 2 policies de leitura como em 20261019204758 / 20260819_05)
