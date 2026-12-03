create function public.settle_grill_employee_tabs(entries jsonb, method text, request_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  branch uuid := boy_central_private.grill_tab_manager_branch();
  entry record;
  line_result jsonb;
  count_entries int;
  matched bigint;
  employees bigint;
begin
  if jsonb_typeof(entries) is distinct from 'array' or request_id is null or method is null or method not in ('cash','transfer') then
    raise exception 'invalid batch settlement' using errcode='22023';
  end if;
  count_entries := jsonb_array_length(entries);
  if count_entries not between 1 and 500 then raise exception 'invalid batch size' using errcode='22023'; end if;
  select count(distinct t.order_id),count(distinct t.employee_id) into matched,employees
  from jsonb_to_recordset(entries) e(tab_id uuid,amount numeric)
  join boy_central.grill_employee_tabs t on t.order_id=e.tab_id and t.branch_id=branch;
  if matched<>count_entries or employees<>1 then raise exception 'choose distinct bills from one employee' using errcode='22023'; end if;
  for entry in select * from jsonb_to_recordset(entries) e(tab_id uuid,amount numeric) order by e.tab_id loop
    line_result := public.settle_grill_employee_tab(entry.tab_id,entry.amount,method,request_id);
    if (line_result->>'balance')::numeric<>0 then
      raise exception 'bill balance changed; refresh and choose again' using errcode='22023';
    end if;
  end loop;
  return jsonb_build_object('status','saved','balance',0,'count',count_entries);
end $$;
revoke all on function public.settle_grill_employee_tabs(jsonb,text,uuid) from public,anon,authenticated;
grant execute on function public.settle_grill_employee_tabs(jsonb,text,uuid) to authenticated;

create table boy_central_private.grill_tab_pin_history (
  branch_id uuid not null,
  employee_id text not null,
  retired_at timestamptz not null default clock_timestamp(),
  pin_hash text not null
);
alter table boy_central_private.grill_tab_pin_history enable row level security;
revoke all on boy_central_private.grill_tab_pin_history from public,anon,authenticated;
create index grill_tab_pin_history_lookup on boy_central_private.grill_tab_pin_history(branch_id,employee_id,retired_at);

create function boy_central_private.archive_grill_tab_pin()
returns trigger language plpgsql set search_path='' as $$
begin
  if tg_op='DELETE' or old.pin_hash is distinct from new.pin_hash then
    insert into boy_central_private.grill_tab_pin_history(branch_id,employee_id,pin_hash)
    values(old.branch_id,old.employee_id,old.pin_hash);
  end if;
  return null;
end $$;
revoke all on function boy_central_private.archive_grill_tab_pin() from public,anon,authenticated;
create trigger archive_grill_tab_pin after update of pin_hash or delete on boy_central_private.grill_tab_pins
for each row execute function boy_central_private.archive_grill_tab_pin();

create function boy_central_private.grill_tab_offline_pin_ok(branch uuid, employee text, bill text, sale_time timestamptz, proof text)
returns boolean language sql stable set search_path='' as $$
  select proof is not null and exists (
    select 1 from (
      select p.pin_hash from boy_central_private.grill_tab_pins p
      where p.branch_id=branch and p.employee_id=employee
      union all
      select h.pin_hash from boy_central_private.grill_tab_pin_history h
      where h.branch_id=branch and h.employee_id=employee and sale_time<=h.retired_at
    ) pins
    where encode(extensions.digest(pins.pin_hash||':'||bill,'sha256'),'hex')=proof
  )
$$;
revoke all on function boy_central_private.grill_tab_offline_pin_ok(uuid,text,text,timestamptz,text) from public,anon,authenticated;

do $migration$
declare definition text; anchor text;
begin
  definition:=pg_get_functiondef('public.grill_tab_employees(text)'::regprocedure);
  anchor:='''pinRequired'',p.employee_id is not null';
  if position(anchor in definition)=0 then raise exception 'unsupported device employee roster'; end if;
  execute replace(definition,anchor,anchor||',''pinVerifier'',p.pin_hash');
  definition:=pg_get_functiondef('boy_central.sync_pos_event(text,jsonb)'::regprocedure);
  anchor:='tab_employee_name text;';
  if position(anchor in definition)=0 then raise exception 'unsupported sync variables'; end if;
  definition:=replace(definition,anchor,anchor||' offline_pin_proof text;');
  anchor:='  insert into boy_central.pos_sync_events';
  if position(anchor in definition)=0 then raise exception 'unsupported sync event insert'; end if;
  definition:=replace(definition,anchor,$patch$  offline_pin_proof := event#>>'{data,offlinePinProof}';
  event := event #- '{data,offlinePinProof}';
$patch$||anchor);
  anchor:='then raise exception ''employee PIN verification required''';
  if position(anchor in definition)=0 then raise exception 'unsupported sync PIN check'; end if;
  execute replace(definition,anchor,$patch$and not boy_central_private.grill_tab_offline_pin_ok(d.branch_id,tab_employee_id,ext_id,at_time,offline_pin_proof)
      $patch$||anchor);
end $migration$;

create or replace function boy_central_private.grill_tab_void_guard()
returns trigger language plpgsql set search_path='' as $$
declare admin_branch boy_central.branches;
begin
  if new.payment_method is distinct from old.payment_method then raise exception 'cannot change employee tab payment method'; end if;
  if new.payment_status in ('voided','refunded') or new.voided_at is not null then
    admin_branch := boy_central_private.grill_tab_owner_branch();
    if admin_branch.id is distinct from old.branch_id or old.payment_status <> 'pending'
      or new.payment_status <> 'voided' or new.voided_at is null or exists(
        select 1 from boy_central.payments p where p.transaction_id=old.transaction_id and p.status='paid'
      ) then raise exception 'only an unpaid employee tab can be voided'; end if;
  end if;
  return new;
end $$;

do $migration$
declare definition text; anchor text;
begin
  definition:=pg_get_functiondef('boy_central_private.apply_grill_pos_void()'::regprocedure);
  anchor:='original_order.payment_status <> ''completed''';
  if position(anchor in definition)=0 then raise exception 'unsupported GRILL void source'; end if;
  execute replace(definition,anchor,$patch$(original_order.payment_status <> 'completed' and
    not (original_order.payment_method='employee_tab' and original_order.payment_status='pending'))$patch$);
  definition:=pg_get_functiondef('public.grill_employee_tabs()'::regprocedure);
  anchor:='where t.branch_id=branch';
  if position(anchor in definition)=0 then raise exception 'unsupported GRILL employee ledger'; end if;
  execute replace(definition,anchor,anchor||' and o.voided_at is null');
end $migration$;
notify pgrst, 'reload schema';
