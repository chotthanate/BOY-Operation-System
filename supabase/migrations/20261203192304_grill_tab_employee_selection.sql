create table boy_central_private.grill_tab_employee_access (
  id uuid primary key default gen_random_uuid(),
  branch_id uuid not null references boy_central.branches(id),
  employee_id text not null check (length(employee_id) between 1 and 80),
  enabled_at timestamptz not null,
  enabled_by uuid not null,
  disabled_at timestamptz,
  disabled_by uuid,
  check (disabled_at is null or disabled_at >= enabled_at)
);
alter table boy_central_private.grill_tab_employee_access enable row level security;
revoke all on boy_central_private.grill_tab_employee_access from public, anon, authenticated;
create unique index grill_tab_employee_access_active
  on boy_central_private.grill_tab_employee_access(branch_id,employee_id) where disabled_at is null;
create index grill_tab_employee_access_history
  on boy_central_private.grill_tab_employee_access(branch_id,employee_id,enabled_at);

create function boy_central_private.grill_tab_candidates(company uuid, branch uuid)
returns table(id text, name text, home text)
language sql stable set search_path = '' as $$
  select distinct on (btrim(e.row_data->>'employee_id'))
    btrim(e.row_data->>'employee_id'),
    coalesce(nullif(btrim(e.row_data->>'ชื่อเล่น'),''),nullif(btrim(e.row_data->>'ชื่อจริง'),'')),
    upper(btrim(br.row_data->>'รหัสสาขา'))
  from boy_central.master_catalog_sheets es
  join boy_central.master_catalog_rows e on e.sheet_id=es.id and e.company_id=es.company_id and e.active
  join boy_central.branches b on b.id=branch and b.company_id=es.company_id and b.code='GRILL' and b.active
  join boy_central.master_catalog_sheets bs on bs.company_id=es.company_id and bs.sheet_name='M_สาขา' and bs.active
  join boy_central.master_catalog_rows br on br.sheet_id=bs.id and br.company_id=bs.company_id and br.active
    and br.row_data->>'branch_id'=e.row_data->>'branch_id'
  where es.company_id=company and es.sheet_name='M_พนักงาน' and es.active
    and upper(btrim(br.row_data->>'รหัสสาขา')) in ('GRILL','TAWANA')
    and length(btrim(e.row_data->>'employee_id')) between 1 and 80
    and coalesce(nullif(btrim(e.row_data->>'ชื่อเล่น'),''),nullif(btrim(e.row_data->>'ชื่อจริง'),'')) is not null
    and lower(btrim(coalesce(e.row_data->>'เปิดใช้งาน','true'))) not in ('false','0','no')
    and btrim(coalesce(e.row_data->>'สถานะการจ้าง','')) not in ('พักงาน','ลาออก')
  order by btrim(e.row_data->>'employee_id'),e.row_number,br.row_number
$$;
revoke all on function boy_central_private.grill_tab_candidates(uuid,uuid) from public, anon, authenticated;

create or replace function boy_central_private.grill_tab_roster(company uuid, branch uuid)
returns table(id text, name text)
language sql stable security definer set search_path = '' as $$
  select c.id,c.name
  from boy_central_private.grill_tab_candidates(company,branch) c
  join boy_central_private.grill_tab_employee_access a
    on a.branch_id=branch and a.employee_id=c.id and a.disabled_at is null
$$;

create function boy_central_private.grill_tab_sale_employee(company uuid, branch uuid, employee text, ordered_at timestamptz)
returns text
language sql stable set search_path = '' as $$
  select c.name from boy_central_private.grill_tab_candidates(company,branch) c
  where c.id=employee and exists (
    select 1 from boy_central_private.grill_tab_employee_access a
    where a.branch_id=branch and a.employee_id=c.id
      and (a.disabled_at is null or (ordered_at >= a.enabled_at and ordered_at < a.disabled_at))
  )
$$;
revoke all on function boy_central_private.grill_tab_sale_employee(uuid,uuid,text,timestamptz) from public, anon, authenticated;

do $migration$
declare
  definition text := pg_get_functiondef('boy_central.sync_pos_event(text,jsonb)'::regprocedure);
  anchor text := 'select r.name into tab_employee_name from boy_central_private.grill_tab_roster(d.company_id,d.branch_id) r'
    ||chr(10)||'      where r.id=tab_employee_id;';
begin
  if position(anchor in definition)=0 then raise exception 'unsupported employee tab sync'; end if;
  execute replace(definition,anchor,
    'tab_employee_name := boy_central_private.grill_tab_sale_employee(d.company_id,d.branch_id,tab_employee_id,at_time);');
end $migration$;

create function boy_central_private.grill_tab_owner_branch()
returns boy_central.branches
language plpgsql stable set search_path = '' as $$
declare branch boy_central.branches%rowtype;
begin
  select b.* into branch from boy_central.branches b
  join boy_central.profiles p on p.company_id=b.company_id and p.user_id=auth.uid() and p.active and p.company_role='admin'
  where b.code='GRILL' and b.active;
  if branch.id is null then raise exception 'GRILL owner access required' using errcode='42501'; end if;
  return branch;
end $$;
revoke all on function boy_central_private.grill_tab_owner_branch() from public, anon, authenticated;

create function public.grill_tab_employee_settings()
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare branch boy_central.branches := boy_central_private.grill_tab_owner_branch();
begin
  return (select coalesce(jsonb_agg(jsonb_build_object(
    'id',c.id,'name',c.name,'branch',c.home,'selected',a.id is not null
  ) order by c.home,c.name,c.id),'[]'::jsonb)
  from boy_central_private.grill_tab_candidates(branch.company_id,branch.id) c
  left join boy_central_private.grill_tab_employee_access a on a.branch_id=branch.id
    and a.employee_id=c.id and a.disabled_at is null);
end $$;
revoke all on function public.grill_tab_employee_settings() from public, anon, authenticated;
grant execute on function public.grill_tab_employee_settings() to authenticated;

create function public.save_grill_tab_employee_settings(enable_ids text[], disable_ids text[])
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  branch boy_central.branches := boy_central_private.grill_tab_owner_branch();
  changed_at timestamptz;
begin
  if enable_ids is null or disable_ids is null or cardinality(enable_ids)+cardinality(disable_ids)>1000
    or enable_ids && disable_ids or array_position(enable_ids,null) is not null or array_position(disable_ids,null) is not null
  then raise exception 'invalid employee selection' using errcode='22023'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('grill-tab-roster:'||branch.id,0));
  if exists (
    select 1 from unnest(enable_ids) requested(id)
    left join boy_central_private.grill_tab_candidates(branch.company_id,branch.id) c on c.id=requested.id
    where c.id is null
  ) then raise exception 'employee is not eligible' using errcode='22023'; end if;
  changed_at := clock_timestamp();
  update boy_central_private.grill_tab_employee_access set disabled_at=changed_at, disabled_by=auth.uid()
  where branch_id=branch.id and disabled_at is null and employee_id=any(disable_ids);
  insert into boy_central_private.grill_tab_employee_access(branch_id,employee_id,enabled_at,enabled_by)
  select branch.id,requested.id,changed_at,auth.uid() from (select distinct unnest(enable_ids) id) requested
  on conflict (branch_id,employee_id) where disabled_at is null do nothing;
  return public.grill_tab_employee_settings();
end $$;
revoke all on function public.save_grill_tab_employee_settings(text[],text[]) from public, anon, authenticated;
grant execute on function public.save_grill_tab_employee_settings(text[],text[]) to authenticated;

notify pgrst, 'reload schema';
