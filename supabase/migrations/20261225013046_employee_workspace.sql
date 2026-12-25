create table boy_central_private.employee_leave (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null,
  employee_id text not null,
  branch_id uuid not null references boy_central.branches(id),
  leave_day date not null,
  hours numeric check (hours > 0 and hours <= 24),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  cancelled_by uuid,
  cancelled_at timestamptz
);
alter table boy_central_private.employee_leave enable row level security;
revoke all on boy_central_private.employee_leave from public, anon, authenticated;
create unique index employee_active_day on boy_central_private.employee_leave(company_id,employee_id,leave_day)
  where cancelled_at is null;

create function boy_central_private.employee_workspace(payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid := auth.uid();
  company uuid;
  action text := coalesce(payload->>'action','read');
  day_key date := (payload->>'date')::date;
  month_start date := date_trunc('month',day_key)::date;
  roster jsonb;
  member jsonb;
  item jsonb;
begin
  select p.company_id into strict company from boy_central.profiles p
    where p.user_id=actor and p.active and p.company_role='admin';
  if day_key is null or not isfinite(day_key) then raise exception 'กรุณาเลือกวันที่'; end if;
  select jsonb_agg(jsonb_build_object(
    'id',trim(e.row_data->>'employee_id'),'name',coalesce(nullif(trim(e.row_data->>'ชื่อเล่น'),''),e.row_data->>'ชื่อจริง',e.record_key),
    'branch',b.code,'store',b.name,'position',e.row_data->>'ตำแหน่ง',
    'daily',e.row_data->>'ค่าแรงต่อวัน','monthly',e.row_data->>'ค่าแรงต่อเดือน',
    'type',e.row_data->>'รูปแบบค่าแรง','shift',e.row_data->>'ชั่วโมง/วัน'
  ) order by b.name,e.row_number) into roster
  from boy_central.master_catalog_sheets s
  join boy_central.master_catalog_rows e on e.sheet_id=s.id and e.company_id=company and e.active
  join boy_central.master_catalog_sheets bs on bs.company_id=company and bs.sheet_name='M_สาขา' and bs.active
  join boy_central.master_catalog_rows br on br.sheet_id=bs.id and br.company_id=company and br.active
    and br.row_data->>'branch_id'=e.row_data->>'branch_id'
  join boy_central.branches b on b.company_id=company and b.active and b.code=upper(trim(br.row_data->>'รหัสสาขา'))
  where s.company_id=company and s.active and s.sheet_name='M_พนักงาน'
    and trim(e.row_data->>'employee_id')<>''
    and lower(trim(coalesce(e.row_data->>'เปิดใช้งาน','true'))) not in ('false','0','no')
    and trim(coalesce(e.row_data->>'สถานะการจ้าง','')) <> 'ลาออก';
  if action='save' then
    if coalesce(jsonb_array_length(payload->'items'),0)=0 then raise exception 'กรุณาเลือกพนักงาน'; end if;
    for item in select value from jsonb_array_elements(payload->'items') loop
      select value into strict member from jsonb_array_elements(roster) where value->>'id'=item->>'id';
      if member->>'branch' is distinct from item->>'branch' then raise exception 'สาขาเปลี่ยนแล้ว กรุณาโหลดใหม่'; end if;
      insert into boy_central_private.employee_leave(company_id,employee_id,branch_id,leave_day,hours,created_by)
      values(company,member->>'id',(select b.id from boy_central.branches b where b.company_id=company and b.code=member->>'branch' and b.active),
        day_key,(item->>'hours')::numeric,actor);
    end loop;
  elsif action='cancel' then
    update boy_central_private.employee_leave set cancelled_at=now(),cancelled_by=actor
      where company_id=company and id=(payload->>'leave')::uuid and leave_day=day_key
        and employee_id=payload->>'employee' and cancelled_at is null;
    if not found then raise exception 'ไม่พบวันลาที่ยังใช้งาน กรุณาโหลดใหม่'; end if;
  elsif action<>'read' then raise exception 'คำสั่งไม่ถูกต้อง'; end if;
  return jsonb_build_object('staff',coalesce(roster,'[]'),'leaves',coalesce((
    select jsonb_agg(jsonb_build_object('id',l.id,'employee',l.employee_id,'date',l.leave_day,'hours',l.hours,'store',b.name) order by l.leave_day)
    from boy_central_private.employee_leave l join boy_central.branches b on b.id=l.branch_id
    where l.company_id=company and l.cancelled_at is null and l.leave_day>=month_start and l.leave_day<month_start+interval '1 month'
  ),'[]'));
exception when unique_violation then raise exception 'มีวันลาซ้ำ กรุณาโหลดใหม่เพื่อตรวจสอบ';
end $$;

create function boy_central.employee_workspace(payload jsonb)
returns jsonb language sql security invoker set search_path='' as $$
  select boy_central_private.employee_workspace(payload)
$$;
revoke all on function boy_central_private.employee_workspace(jsonb), boy_central.employee_workspace(jsonb) from public,anon;
grant execute on function boy_central_private.employee_workspace(jsonb), boy_central.employee_workspace(jsonb) to authenticated;
