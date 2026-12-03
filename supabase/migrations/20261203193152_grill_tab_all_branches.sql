create or replace function boy_central_private.grill_tab_candidates(company uuid, branch uuid)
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
    and nullif(btrim(br.row_data->>'รหัสสาขา'),'') is not null
    and lower(btrim(coalesce(br.row_data->>'เปิดใช้งาน','true'))) not in ('false','0','no')
    and length(btrim(e.row_data->>'employee_id')) between 1 and 80
    and coalesce(nullif(btrim(e.row_data->>'ชื่อเล่น'),''),nullif(btrim(e.row_data->>'ชื่อจริง'),'')) is not null
    and lower(btrim(coalesce(e.row_data->>'เปิดใช้งาน','true'))) not in ('false','0','no')
    and btrim(coalesce(e.row_data->>'สถานะการจ้าง','')) not in ('พักงาน','ลาออก')
  order by btrim(e.row_data->>'employee_id'),e.row_number,br.row_number
$$;

create or replace function public.grill_tab_employee_settings()
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare branch boy_central.branches := boy_central_private.grill_tab_owner_branch();
begin
  return (
    with branch_names as (
      select distinct on (upper(btrim(br.row_data->>'รหัสสาขา')))
        upper(btrim(br.row_data->>'รหัสสาขา')) code, nullif(btrim(br.row_data->>'ชื่อสาขา'),'') name
      from boy_central.master_catalog_sheets s
      join boy_central.master_catalog_rows br on br.sheet_id=s.id and br.company_id=s.company_id and br.active
      where s.company_id=branch.company_id and s.sheet_name='M_สาขา' and s.active
      order by upper(btrim(br.row_data->>'รหัสสาขา')),br.row_number
    )
    select coalesce(jsonb_agg(jsonb_build_object(
      'id',c.id,'name',c.name,'branch',c.home,'branchName',coalesce(n.name,c.home),'selected',a.id is not null
    ) order by coalesce(n.name,c.home),c.name,c.id),'[]'::jsonb)
    from boy_central_private.grill_tab_candidates(branch.company_id,branch.id) c
    left join branch_names n on n.code=c.home
    left join boy_central_private.grill_tab_employee_access a on a.branch_id=branch.id
      and a.employee_id=c.id and a.disabled_at is null
  );
end $$;
notify pgrst, 'reload schema';
