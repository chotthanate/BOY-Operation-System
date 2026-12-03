create table boy_central.grill_employee_tabs (
  order_id uuid primary key references boy_central.pos_orders(id),
  branch_id uuid not null references boy_central.branches(id),
  employee_id text not null check (length(employee_id) between 1 and 80),
  employee_name text not null,
  note text
);
alter table boy_central.grill_employee_tabs enable row level security;
revoke all on boy_central.grill_employee_tabs from public, anon, authenticated;
create index grill_employee_tabs_branch on boy_central.grill_employee_tabs(branch_id, employee_id);
create index grill_employee_tab_sales_by_date on boy_central.pos_orders(branch_id, ordered_at)
  where payment_method = 'employee_tab' and voided_at is null;
create unique index grill_employee_tab_payment_request on boy_central.payments(transaction_id, reference_no)
  where reference_no like 'grill-tab:%';

create function boy_central_private.grill_tab_roster(company uuid, branch uuid)
returns table(id text, name text)
language sql stable security definer set search_path = '' as $$
  select distinct on (btrim(e.row_data->>'employee_id'))
    btrim(e.row_data->>'employee_id'),
    coalesce(nullif(btrim(e.row_data->>'ชื่อเล่น'),''), nullif(btrim(e.row_data->>'ชื่อจริง'),''))
  from boy_central.master_catalog_sheets es
  join boy_central.master_catalog_rows e on e.sheet_id = es.id and e.company_id = es.company_id and e.active
  join boy_central.branches b on b.id = branch and b.company_id = es.company_id and b.code = 'GRILL' and b.active
  where es.company_id = company and es.sheet_name = 'M_พนักงาน' and es.active
    and exists (
      select 1 from boy_central.master_catalog_sheets bs
      join boy_central.master_catalog_rows br on br.sheet_id = bs.id and br.company_id = bs.company_id and br.active
      where bs.company_id = company and bs.sheet_name = 'M_สาขา' and bs.active
        and upper(btrim(br.row_data->>'รหัสสาขา')) = b.code
        and br.row_data->>'branch_id' = e.row_data->>'branch_id'
    )
    and length(btrim(e.row_data->>'employee_id')) between 1 and 80
    and coalesce(nullif(btrim(e.row_data->>'ชื่อเล่น'),''), nullif(btrim(e.row_data->>'ชื่อจริง'),'')) is not null
    and lower(btrim(coalesce(e.row_data->>'เปิดใช้งาน','true'))) not in ('false','0','no')
    and btrim(coalesce(e.row_data->>'สถานะการจ้าง','')) not in ('พักงาน','ลาออก')
  order by btrim(e.row_data->>'employee_id'), e.row_number
$$;
revoke all on function boy_central_private.grill_tab_roster(uuid,uuid) from public, anon, authenticated;

create function public.grill_tab_employees(device_token text)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare device boy_central.pos_devices%rowtype;
begin
  select * into device from boy_central_private.pos_device_for_token(device_token);
  if device.id is null or not exists (
    select 1 from boy_central.branches b where b.id = device.branch_id and b.code = 'GRILL' and b.active
  ) then raise exception 'device access denied' using errcode = '42501'; end if;
  return (select coalesce(jsonb_agg(to_jsonb(r) order by r.name, r.id), '[]'::jsonb)
    from boy_central_private.grill_tab_roster(device.company_id,device.branch_id) r);
end $$;
revoke all on function public.grill_tab_employees(text) from public, anon, authenticated;
grant execute on function public.grill_tab_employees(text) to anon, authenticated;

do $migration$
declare original text; updated text; anchor text; patch text;
begin
  original := pg_get_functiondef('boy_central.sync_pos_event(text,jsonb)'::regprocedure);
  updated := original;
  if position('then ''grill_pos''' in updated) = 0 then
    updated := replace(updated,
      'case when d.device_code like ''BURGER%'' then ''burger_pos'' else ''water_pos'' end',
      'case when exists (select 1 from boy_central.branches b where b.id=d.branch_id and b.code=''GRILL'') then ''grill_pos'' when d.device_code like ''BURGER%'' then ''burger_pos'' else ''water_pos'' end');
    updated := replace(updated,'company_id,branch_id,device_id,event_type,external_id,payload,occurred_at',
      'company_id,branch_id,device_id,source_system,event_type,external_id,payload,occurred_at');
    updated := replace(updated,'values(d.company_id,d.branch_id,d.id,event_name,ext_id,event,at_time)',
      'values(d.company_id,d.branch_id,d.id,source_name,event_name,ext_id,event,at_time)');
    updated := replace(updated,'then ''BPOS-'' else ''WPOS-'' end||ext_id',
      'then ''BPOS-'' when source_name=''grill_pos'' then ''GPOS-'' else ''WPOS-'' end||ext_id');
  end if;
  anchor := 'method_name text; source_name text;';
  patch := 'method_name text; source_name text; is_employee_tab boolean := false; tab_employee_id text; tab_employee_name text;';
  if position(anchor in updated) = 0 then raise exception 'unsupported POS sync declarations'; end if;
  updated := replace(updated,anchor,patch);
  anchor := 'elsif event_name=''ORDER'' then';
  patch := $patch$elsif event_name='ORDER' then
    is_employee_tab := coalesce(event->'data'->>'payment' = 'employee_tab',false);
    if is_employee_tab then
      if source_name <> 'grill_pos' or lower(coalesce(event->'data'->>'salesChannel','')) <> 'store'
        or not exists (select 1 from boy_central.branches b where b.id=d.branch_id and b.code='GRILL' and b.active)
      then raise exception 'employee tab is only available at the GRILL counter' using errcode='42501'; end if;
      tab_employee_id := btrim(event->'data'->>'employeeId');
      select r.name into tab_employee_name from boy_central_private.grill_tab_roster(d.company_id,d.branch_id) r
      where r.id=tab_employee_id;
      if tab_employee_name is null then raise exception 'active GRILL employee required'; end if;
      if jsonb_array_length(coalesce(event->'data'->'items','[]'::jsonb)) = 0
        or not ((event->'data'->>'total')::numeric > 0 and (event->'data'->>'total')::numeric < 1e12)
        or (event->'data'->>'total') is null
        or (event->'data'->>'total')::numeric <> round((event->'data'->>'total')::numeric,2)
        or (event->'data'->>'total')::numeric is distinct from
          (select sum((x.value->>'total')::numeric) from jsonb_array_elements(event->'data'->'items') x)
        or (jsonb_array_length(coalesce(event->'stock_deltas','[]'::jsonb)) > 0 and not exists (
          select 1 from jsonb_array_elements(event->'data'->'items') x where x.value->'trackStock' is distinct from 'false'::jsonb
        ))
        or exists (select 1 from jsonb_array_elements(coalesce(event->'stock_deltas','[]'::jsonb)) x
          where nullif(x.value->>'central_item_id','') is null
             or not coalesce((x.value->>'quantity_delta')::numeric < 0,false))
      then raise exception 'invalid employee tab amount or stock'; end if;
    end if;
$patch$;
  if position(anchor in updated) = 0 then raise exception 'unsupported POS ORDER branch'; end if;
  updated := replace(updated,anchor,patch);
  anchor := '''completed'',at_time,event->''data'')';
  if position(anchor in updated) = 0 then raise exception 'unsupported POS payment status'; end if;
  updated := replace(updated,anchor,'case when is_employee_tab then ''pending'' else ''completed'' end,at_time,event->''data'')');
  anchor := '      method_name:=case';
  if position(anchor in updated) = 0 then raise exception 'unsupported POS payment write'; end if;
  updated := replace(updated,anchor,$patch$      if is_employee_tab then
        insert into boy_central.grill_employee_tabs(order_id,branch_id,employee_id,employee_name,note)
        values(target_order_id,d.branch_id,tab_employee_id,tab_employee_name,left(nullif(btrim(event->'data'->>'note'),''),240));
      else
      method_name:=case$patch$);
  anchor := '      for delta in select value from jsonb_array_elements(coalesce(event->''stock_deltas'',''[]''::jsonb)) loop';
  if position(anchor in updated) = 0 then raise exception 'unsupported POS stock loop'; end if;
  updated := replace(updated,anchor,'      end if;'||chr(10)||anchor);
  execute updated;
end $migration$;

create function boy_central_private.grill_tab_void_guard()
returns trigger language plpgsql set search_path = '' as $$
begin
  if old.payment_method = 'employee_tab'
    and (new.payment_status in ('voided','refunded') or new.voided_at is not null
      or new.payment_method is distinct from old.payment_method)
  then raise exception 'employee tab cannot be voided from POS'; end if;
  return new;
end $$;
revoke all on function boy_central_private.grill_tab_void_guard() from public, anon, authenticated;
create trigger grill_tab_void_guard before update on boy_central.pos_orders
for each row when (old.payment_method = 'employee_tab') execute function boy_central_private.grill_tab_void_guard();

create function boy_central_private.grill_tab_manager_branch()
returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare result uuid;
begin
  select b.id into result from boy_central.branches b
  join boy_central.profiles p on p.company_id=b.company_id and p.user_id=auth.uid() and p.active
  where b.code='GRILL' and b.active and boy_central_private.has_branch_access(b.id,array['admin','manager']);
  if result is null then raise exception 'GRILL manager access required' using errcode='42501'; end if;
  return result;
end $$;
revoke all on function boy_central_private.grill_tab_manager_branch() from public, anon, authenticated;

create function public.grill_employee_tabs()
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare branch uuid := boy_central_private.grill_tab_manager_branch();
begin
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', o.id, 'employeeId', t.employee_id, 'employeeName', t.employee_name,
      'orderNo', o.order_no, 'orderedAt', o.ordered_at, 'total', o.total_amount,
      'paid', receipts.paid, 'balance', o.total_amount-receipts.paid, 'note', t.note,
      'items', coalesce((select jsonb_agg(jsonb_build_object('name',l.item_name,'quantity',l.quantity,'total',l.line_total)
        order by l.external_id) from boy_central.pos_order_lines l where l.pos_order_id=o.id),'[]'::jsonb),
      'payments', receipts.history
    ) order by o.ordered_at desc,o.id), '[]'::jsonb)
    from boy_central.grill_employee_tabs t
    join boy_central.pos_orders o on o.id=t.order_id and o.branch_id=t.branch_id
    cross join lateral (
      select coalesce(sum(p.amount),0) paid, coalesce(jsonb_agg(jsonb_build_object(
        'amount',p.amount,'method',p.method,'paidAt',p.paid_at) order by p.paid_at),'[]'::jsonb) history
      from boy_central.payments p where p.transaction_id=o.transaction_id and p.status='paid'
        and p.reference_no like 'grill-tab:%'
    ) receipts
    where t.branch_id=branch
  );
end $$;
revoke all on function public.grill_employee_tabs() from public, anon, authenticated;
grant execute on function public.grill_employee_tabs() to authenticated;

create function public.settle_grill_employee_tab(tab_id uuid, amount numeric, method text, request_id uuid)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  branch uuid := boy_central_private.grill_tab_manager_branch();
  sale boy_central.pos_orders%rowtype;
  existing boy_central.payments%rowtype;
  reference_key text := 'grill-tab:'||request_id::text;
  remaining numeric;
begin
  if request_id is null or amount is null or amount<=0 or amount>=1e12 or amount<>round(amount,2)
    or method is null or method not in ('cash','transfer') then
    raise exception 'invalid settlement details' using errcode='22023';
  end if;
  select o.* into sale from boy_central.grill_employee_tabs t
  join boy_central.pos_orders o on o.id=t.order_id and o.branch_id=t.branch_id
  where t.branch_id=branch and t.order_id=tab_id and o.voided_at is null
    and o.payment_status in ('pending','completed') for update of o;
  if sale.id is null or sale.transaction_id is null then raise exception 'employee tab not found'; end if;
  select sale.total_amount-coalesce(sum(p.amount),0) into remaining
  from boy_central.payments p where p.transaction_id=sale.transaction_id and p.status='paid'
    and p.reference_no like 'grill-tab:%';
  select p.* into existing from boy_central.payments p
  where p.transaction_id=sale.transaction_id and p.reference_no=reference_key;
  if existing.id is not null then
    if existing.amount<>amount or existing.method<>method or existing.status<>'paid' then
      raise exception 'settlement request conflict' using errcode='22023';
    end if;
    return jsonb_build_object('status','duplicate','balance',remaining);
  end if;
  if amount>remaining then raise exception 'settlement exceeds remaining balance' using errcode='22023'; end if;
  insert into boy_central.payments(company_id,transaction_id,method,amount,reference_no,paid_at,status,created_by,note)
  values(sale.company_id,sale.transaction_id,method,amount,reference_key,now(),'paid',auth.uid(),'รับชำระยอดเซ็นพนักงาน');
  remaining := remaining-amount;
  if remaining=0 then
    update boy_central.pos_orders set payment_status='completed',updated_at=now() where id=sale.id;
  end if;
  return jsonb_build_object('status','saved','balance',remaining);
end $$;
revoke all on function public.settle_grill_employee_tab(uuid,numeric,text,uuid) from public, anon, authenticated;
grant execute on function public.settle_grill_employee_tab(uuid,numeric,text,uuid) to authenticated;

do $migration$
declare fn regprocedure; updated text; filter text := 'o.payment_status in (''completed'',''paid'')';
begin
  foreach fn in array array[
    'boy_central_private.get_branch_dashboard_before_bigc_allocations(text,date,date)'::regprocedure,
    'boy_central.get_dashboard_daily_before_bigc_revenue(date)'::regprocedure,
    'boy_central.get_dashboard_monthly_before_bigc_revenue(integer,integer)'::regprocedure,
    'boy_central_private.get_operation_home()'::regprocedure
  ] loop
    updated := pg_get_functiondef(fn);
    if position(filter in updated)=0 then raise exception 'unsupported sales status filter in %',fn; end if;
    updated := replace(updated,filter,
      '('||filter||' or (o.payment_status=''pending'' and o.source_system=''grill_pos'' and o.payment_method=''employee_tab''))');
    if fn='boy_central_private.get_branch_dashboard_before_bigc_allocations(text,date,date)'::regprocedure then
      if position('from paid_orders group by 1'||chr(10)||'  ),'||chr(10)||'  channel_rows as (' in updated)=0 then
        raise exception 'unsupported POS payment breakdown';
      end if;
      updated := replace(updated,
        'from paid_orders group by 1'||chr(10)||'  ),'||chr(10)||'  channel_rows as (',
        'from paid_orders where payment_method is distinct from ''employee_tab'' group by 1'||chr(10)||'  ),'||chr(10)||'  channel_rows as (');
    elsif fn='boy_central.get_dashboard_daily_before_bigc_revenue(date)'::regprocedure then
      if position('not in (''cash'',''transfer'',''thai_chuay_thai'',''thai_co_pay'',''government'')' in updated)=0 then raise exception 'unsupported daily payment breakdown'; end if;
      updated := replace(updated,'not in (''cash'',''transfer'',''thai_chuay_thai'',''thai_co_pay'',''government'')',
        'not in (''cash'',''transfer'',''thai_chuay_thai'',''thai_co_pay'',''government'',''employee_tab'')');
    end if;
    execute updated;
  end loop;
end $migration$;

create function boy_central_private.grill_tab_sales(target_branch uuid, start_day date, end_day date)
returns table(day date, amount numeric, orders bigint)
language sql stable security definer set search_path = '' as $$
  select (o.ordered_at at time zone 'Asia/Bangkok')::date, sum(o.total_amount), count(*)
  from boy_central.pos_orders o
  where o.branch_id=target_branch and o.source_system='grill_pos' and o.payment_method='employee_tab'
    and o.payment_status in ('pending','completed') and o.voided_at is null
    and o.ordered_at >= start_day::timestamp at time zone 'Asia/Bangkok'
    and o.ordered_at < (end_day+1)::timestamp at time zone 'Asia/Bangkok'
  group by 1
$$;
revoke all on function boy_central_private.grill_tab_sales(uuid,date,date) from public, anon, authenticated;

alter function boy_central.get_branch_dashboard(text,date,date) rename to get_branch_dashboard_before_grill_tabs;
revoke all on function boy_central.get_branch_dashboard_before_grill_tabs(text,date,date) from public, anon, authenticated;
create function boy_central.get_branch_dashboard(target_branch_code text,date_from date,date_to date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  result jsonb := boy_central.get_branch_dashboard_before_grill_tabs(target_branch_code,date_from,date_to);
  branch uuid := (result#>>'{branch,id}')::uuid;
  cutover date;
  days jsonb;
  extra_sales numeric;
  extra_orders bigint;
  tab_sales numeric;
  revenue numeric;
  orders bigint;
begin
  if result#>>'{branch,code}' is distinct from 'GRILL' then return result; end if;
  if boy_central.daily_finance_active() then
    select effective_date into cutover from boy_central.branch_revenue_policies where branch_id=branch;
  end if;
  select coalesce(jsonb_agg(d||jsonb_build_object(
    'employeeTab',coalesce(t.amount,0),
    'orders',(d->>'orders')::bigint+delta.orders,
    'revenue',(d->>'revenue')::numeric+delta.amount,
    'net',(d->>'net')::numeric+delta.amount
  ) order by d->>'date'),'[]'::jsonb),
  coalesce(sum(delta.amount),0), coalesce(sum(delta.orders),0), coalesce(sum(t.amount),0)
  into days,extra_sales,extra_orders,tab_sales
  from jsonb_array_elements(result->'daily') d
  left join boy_central_private.grill_tab_sales(branch,date_from,date_to) t on t.day=(d->>'date')::date
  cross join lateral (select
    case when t.day>=cutover then t.amount else 0 end amount,
    case when t.day>=cutover then t.orders else 0 end orders
  ) delta;
  revenue := (result#>>'{totals,revenue}')::numeric + extra_sales;
  orders := (result#>>'{totals,orders}')::bigint + extra_orders;
  return result||jsonb_build_object('daily',days,'totals',(result->'totals')||jsonb_build_object(
    'employeeTab',tab_sales,'revenue',revenue,'orders',orders,'net',(result#>>'{totals,net}')::numeric+extra_sales,
    'averageOrder',case when orders>0 then revenue/orders else 0 end
  ));
end $$;
revoke all on function boy_central.get_branch_dashboard(text,date,date) from public, anon, authenticated;
grant execute on function boy_central.get_branch_dashboard(text,date,date) to authenticated;

alter function boy_central.get_dashboard_daily(date) rename to get_dashboard_daily_before_grill_tabs;
revoke all on function boy_central.get_dashboard_daily_before_grill_tabs(date) from public, anon, authenticated;
create function boy_central.get_dashboard_daily(target_date date default current_date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  result jsonb := boy_central.get_dashboard_daily_before_grill_tabs(target_date);
  branch jsonb;
  rows jsonb := '[]'::jsonb;
  amount numeric;
  extra numeric := 0;
begin
  for branch in select value from jsonb_array_elements(result->'branches') loop
    if branch->>'code' = 'GRILL' then
      select coalesce(sum(s.amount),0) into amount
      from boy_central_private.grill_tab_sales((branch->>'id')::uuid,target_date,target_date) s;
      if amount>0 then
        branch := branch||jsonb_build_object('employeeTab',amount,'details',
          coalesce(branch->'details','[]'::jsonb)||jsonb_build_array(jsonb_build_object('label','พนักงานเซ็น','amount',amount)));
        if branch->>'income_source'='confirmed_close' then
          extra := extra+amount;
          branch := branch||jsonb_build_object('income',(branch->>'income')::numeric+amount,'net',(branch->>'net')::numeric+amount);
        end if;
      end if;
    end if;
    rows := rows||jsonb_build_array(branch);
  end loop;
  return result||jsonb_build_object('branches',rows,'totals',(result->'totals')||jsonb_build_object(
    'income',(result#>>'{totals,income}')::numeric+extra,'net',(result#>>'{totals,net}')::numeric+extra
  ));
end $$;
revoke all on function boy_central.get_dashboard_daily(date) from public, anon, authenticated;
grant execute on function boy_central.get_dashboard_daily(date) to authenticated;

notify pgrst, 'reload schema';
