create table boy_central_private.grill_tab_pins (
  branch_id uuid not null references boy_central.branches(id),
  employee_id text not null,
  pin_hash text not null,
  failures integer not null default 0,
  blocked_until timestamptz,
  primary key(branch_id,employee_id)
);
create table boy_central_private.grill_tab_pin_checks (
  branch_id uuid not null references boy_central.branches(id),
  device_id uuid not null references boy_central.pos_devices(id),
  external_id text not null,
  employee_id text not null,
  checked_at timestamptz not null default now(),
  primary key(branch_id,device_id,external_id,employee_id)
);
alter table boy_central_private.grill_tab_pins enable row level security;
alter table boy_central_private.grill_tab_pin_checks enable row level security;
revoke all on boy_central_private.grill_tab_pins,boy_central_private.grill_tab_pin_checks from public,anon,authenticated;

create function public.set_grill_tab_employee_pin(target_employee text,new_pin text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare branch boy_central.branches := boy_central_private.grill_tab_owner_branch();
begin
  if target_employee is null or not exists(
    select 1 from boy_central_private.grill_tab_candidates(branch.company_id,branch.id) c where c.id=target_employee
  ) or (new_pin is not null and new_pin !~ '^[0-9]{4}$') then
    raise exception 'invalid employee or PIN' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('grill-tab-pin:'||branch.id||':'||target_employee,0));
  if new_pin is null then
    delete from boy_central_private.grill_tab_pins where branch_id=branch.id and employee_id=target_employee;
  else
    insert into boy_central_private.grill_tab_pins(branch_id,employee_id,pin_hash)
    values(branch.id,target_employee,extensions.crypt(new_pin,extensions.gen_salt('bf',10)))
    on conflict(branch_id,employee_id) do update set pin_hash=excluded.pin_hash,failures=0,blocked_until=null;
  end if;
  return jsonb_build_object('pinRequired',new_pin is not null);
end $$;
revoke all on function public.set_grill_tab_employee_pin(text,text) from public,anon,authenticated;
grant execute on function public.set_grill_tab_employee_pin(text,text) to authenticated;

create function public.verify_grill_tab_employee_pin(device_token text,target_employee text,order_id text,entered_pin text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  device boy_central.pos_devices%rowtype;
  record_pin boy_central_private.grill_tab_pins%rowtype;
  attempt_time timestamptz:=clock_timestamp();
  failure_count integer;
begin
  select * into device from boy_central_private.pos_device_for_token(device_token);
  if device.id is null or order_id is null or order_id !~ '^ORD-[0-9a-f-]{36}$'
    or not exists(select 1 from boy_central_private.grill_tab_roster(device.company_id,device.branch_id) r where r.id=target_employee)
  then raise exception 'invalid device, order, or employee' using errcode='42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended('grill-tab-pin:'||device.branch_id||':'||target_employee,0));
  select * into record_pin from boy_central_private.grill_tab_pins
  where branch_id=device.branch_id and employee_id=target_employee;
  if record_pin.employee_id is null then return jsonb_build_object('status','ok'); end if;
  if record_pin.blocked_until>attempt_time then return jsonb_build_object('status','locked'); end if;
  if entered_pin is null then return jsonb_build_object('status','required'); end if;
  if entered_pin !~ '^[0-9]{4}$' or extensions.crypt(entered_pin,record_pin.pin_hash) <> record_pin.pin_hash then
    failure_count := case when record_pin.blocked_until is not null then 1 else record_pin.failures+1 end;
    update boy_central_private.grill_tab_pins set failures=failure_count,
      blocked_until=case when failure_count>=5 then attempt_time+interval '15 minutes' end
    where branch_id=device.branch_id and employee_id=target_employee;
    return jsonb_build_object('status',case when failure_count>=5 then 'locked' else 'incorrect' end);
  end if;
  update boy_central_private.grill_tab_pins set failures=0,blocked_until=null
  where branch_id=device.branch_id and employee_id=target_employee;
  insert into boy_central_private.grill_tab_pin_checks(branch_id,device_id,external_id,employee_id)
  values(device.branch_id,device.id,order_id,target_employee) on conflict do nothing;
  return jsonb_build_object('status','ok');
end $$;
revoke all on function public.verify_grill_tab_employee_pin(text,text,text,text) from public,anon,authenticated;
grant execute on function public.verify_grill_tab_employee_pin(text,text,text,text) to anon,authenticated;

create or replace function public.grill_tab_employees(device_token text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare device boy_central.pos_devices%rowtype;
begin
  select * into device from boy_central_private.pos_device_for_token(device_token);
  if device.id is null or not exists (
    select 1 from boy_central.branches b where b.id=device.branch_id and b.code='GRILL' and b.active
  ) then raise exception 'device access denied' using errcode='42501'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'name',r.name,'pinRequired',p.employee_id is not null)
    order by r.name,r.id),'[]'::jsonb)
    from boy_central_private.grill_tab_roster(device.company_id,device.branch_id) r
    left join boy_central_private.grill_tab_pins p on p.branch_id=device.branch_id and p.employee_id=r.id);
end $$;

do $migration$
declare
  definition text := pg_get_functiondef('boy_central.sync_pos_event(text,jsonb)'::regprocedure);
  anchor text := 'if tab_employee_name is null then raise exception ''active GRILL employee required''; end if;';
begin
  if position(anchor in definition)=0 then raise exception 'unsupported employee tab sync'; end if;
  execute replace(definition,anchor,anchor||$patch$
      if exists(select 1 from boy_central_private.grill_tab_pins p where p.branch_id=d.branch_id and p.employee_id=tab_employee_id)
        and not exists(select 1 from boy_central_private.grill_tab_pin_checks v
          where v.branch_id=d.branch_id and v.device_id=d.id and v.external_id=ext_id and v.employee_id=tab_employee_id)
      then raise exception 'employee PIN verification required' using errcode='42501'; end if;
$patch$);
  definition := pg_get_functiondef('public.grill_tab_employee_settings()'::regprocedure);
  anchor := '''selected'',a.id is not null';
  if position(anchor in definition)=0 then raise exception 'unsupported employee tab settings'; end if;
  execute replace(definition,anchor,anchor||$patch$,'pinRequired',exists (
    select 1 from boy_central_private.grill_tab_pins p where p.branch_id=branch.id and p.employee_id=c.id
  )$patch$);
end $migration$;

notify pgrst, 'reload schema';
