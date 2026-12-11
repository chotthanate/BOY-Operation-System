-- Applied production migration: 20261211192012.
set local lock_timeout='3s';
-- A read-only preview. Official daily accounting/dashboard is unchanged.
create function boy_central_private.operation_home_live_sales(
 company_ uuid, branch_ uuid, code_ text, mode_ text, day_ date, status_ text
) returns table(amount numeric,source text,sale_at timestamptz)
language sql stable set search_path='' as $$
 with current_gpos as (
  select net_sales,captured_at from boy_central.gpos_dashboard_snapshots
  where branch_code=code_ and code_='BIGC-CENTRAL-PATTAYA' and business_date=day_
   and status_ in ('awaiting_manual','no_sales')
   and exists(select 1 from boy_central.companies c where c.id=company_ and c.code='BOY')
   and boy_central_private.has_branch_access(branch_,array['admin','manager','staff'])
   and not exists(select 1 from boy_central.bigc_workflows w where w.branch_id=branch_
    and w.business_date=day_ and w.workflow_type='return' and w.status='submitted')
 ), closed as (
  select exists(select 1 from boy_central.financial_closes c where c.branch_id=branch_
   and c.company_id=company_ and c.business_date=day_ and c.source_type='pos_shift') as shift_close
 ), orders as (
  select sum(o.total_amount) total,max(o.ordered_at) latest
  from boy_central.pos_orders o left join boy_central.pos_shifts s
   on s.id=o.shift_id and s.branch_id=o.branch_id
  where o.company_id=company_ and o.branch_id=branch_ and o.voided_at is null
   and o.ordered_at>=day_::timestamp at time zone 'Asia/Bangkok'
   and o.ordered_at<(day_+1)::timestamp at time zone 'Asia/Bangkok'
   and (o.payment_status in ('completed','paid') or (code_='GRILL' and o.source_system='grill_pos' and o.payment_method='employee_tab' and o.payment_status='pending'))
   and (
    status_ in ('awaiting_shift','awaiting_manual','no_sales')
    or (status_='recorded' and mode_='pos_shift' and code_<>'BIGC-SOUTH-PATTAYA' and not (select shift_close from closed))
    or (status_='recorded' and mode_='pos_shift' and s.id is not null
     and not (code_='GRILL' and o.source_system='grill_pos' and o.payment_method='employee_tab')
     and not exists(select 1 from boy_central.financial_closes c where c.branch_id=branch_
      and c.business_date=day_ and c.source_type='pos_shift' and c.source_key=s.external_id)
     and (select shift_close from closed)
     and s.opened_at>=day_::timestamp at time zone 'Asia/Bangkok'
     and s.opened_at<(day_+1)::timestamp at time zone 'Asia/Bangkok')
   )
   and not exists(select 1 from current_gpos)
   and not (code_='BIGC-CENTRAL-PATTAYA' and exists(select 1 from boy_central.bigc_workflows w where w.branch_id=branch_
    and w.business_date=day_ and w.workflow_type='return' and w.status='submitted'))
 )
 select net_sales,'gpos'::text,captured_at from current_gpos
 union all
 select total,case when status_='recorded' and (select shift_close from closed) then 'pos_open' else 'pos' end,latest
 from orders where total is not null
$$;
revoke all on function boy_central_private.operation_home_live_sales(uuid,uuid,text,text,date,text) from public,anon,authenticated;

do $patch$
declare definition text:=pg_get_functiondef('boy_central_private.get_operation_home()'::regprocedure);
 old_fields text:='case when d.sales_status = ''recorded'' then d.income end as sales,'||chr(10)||'      d.sales_status,d.can_enter_expenses,';
 old_join text:='from daily d'||chr(10)||'    left join lateral (';
begin
 if strpos(definition,old_fields)=0 or strpos(definition,old_join)=0 then raise exception 'Unexpected home sales projection';end if;
 definition:=replace(definition,old_fields,$new$
      case when live.amount is not null then live.amount + case when live.source='pos_open' then coalesce(d.income,0) else 0 end
           when d.sales_status='recorded' then d.income end as sales,
      case when live.amount is not null then 'provisional' else d.sales_status end as sales_status,
      case when live.source='pos_open' then 'pos' else live.source end as sales_source,live.sale_at as sales_at,d.can_enter_expenses,$new$);
 execute replace(definition,old_join,$new$from daily d
    left join lateral boy_central_private.operation_home_live_sales(actor_company,d.id,d.code,d.mode,day,d.sales_status) live on true
    left join lateral ($new$);
end $patch$;
-- Correct wording independently. Money changes are limited to ordinary,
-- single-payment bills with no inventory/receiving or settled-claim history.
create function boy_central_private.correct_expense_line(payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare line_ boy_central.transaction_lines%rowtype; txn boy_central.transactions%rowtype;
 id_ uuid:=(payload->>'line_id')::uuid; request_ uuid:=(payload->>'request_id')::uuid;
 title_ text:=trim(coalesce(payload->>'description','')); reason_ text:=trim(coalesce(payload->>'reason',''));
 amount_ numeric:=(payload->>'amount')::numeric; old_amount numeric:=(payload->>'expected_amount')::numeric;
 delta numeric; payment_count integer; latest jsonb; result jsonb;
begin
 if auth.uid() is null then raise exception 'กรุณาเข้าสู่ระบบออนไลน์' using errcode='42501';end if;
 if id_ is null or request_ is null or length(title_) not between 1 and 250 or length(reason_) not between 1 and 250
  or amount_ is null or amount_::text in ('NaN','Infinity','-Infinity') or amount_<=0 or amount_>=1000000000000 or scale(amount_)>2
 then raise exception 'ตรวจชื่อ ยอดรวม และเหตุผลที่แก้ไข';end if;
 select t.* into txn from boy_central.transaction_lines l join boy_central.transactions t on t.id=l.transaction_id
 where l.id=id_ and t.transaction_type='expense' and t.status='confirmed'
  and boy_central_private.has_branch_access(t.branch_id,array['admin','manager']) for update of t;
 if txn.id is null then raise exception 'ไม่พบรายจ่ายที่แก้ไขได้ หรือไม่มีสิทธิ์' using errcode='42501';end if;
 select after_data into latest from boy_central.audit_log
  where company_id=txn.company_id and branch_id=txn.branch_id and actor_user_id=auth.uid()
   and action='correct_expense_line' and entity_id=id_::text and request_id=request_::text limit 1;
 if latest is not null then
  if latest->'request' is distinct from payload then raise exception 'รหัสคำขอเดิมแต่ข้อมูลไม่ตรง';end if;
  return latest->'result';
 end if;
 select * into strict line_ from boy_central.transaction_lines where id=id_ for update;
 if line_.line_total is distinct from old_amount or line_.description is distinct from payload->>'expected_description'
 then raise exception 'รายการถูกแก้แล้ว กรุณาโหลดใหม่';end if;
 delta:=amount_-line_.line_total;
 if delta<>0 then
  perform 1 from boy_central.payments where transaction_id=txn.id order by id for update;
  select count(*) into payment_count from boy_central.payments where transaction_id=txn.id;
  if txn.affects_stock or txn.accounting_class is distinct from 'operating'
   or payment_count<>1 or txn.discount<>0 or txn.tax<>0 or line_.discount<>0 or line_.tax<>0
   or txn.total_amount is distinct from (select sum(line_total) from boy_central.transaction_lines where transaction_id=txn.id)
   or exists(select 1 from boy_central.stock_movements where transaction_id=txn.id)
   or exists(select 1 from boy_central.purchase_receipts where transaction_id=txn.id)
   or exists(select 1 from boy_central.payments where transaction_id=txn.id and (
    (method='reimbursement_pending' and status<>'pending') or status not in ('pending','paid') or amount<>txn.total_amount))
  then raise exception 'ยอดบิลนี้ต้องใช้รายการปรับปรุง เพราะมีสต็อก การรับสินค้า หรือการชำระที่แก้ตรงไม่ได้';end if;
 end if;
 update boy_central.transaction_lines set description=title_,line_total=amount_,
  unit_price=case when delta<>0 and quantity>0 then round(amount_/quantity,4) else unit_price end,
  unit_cost_base=case when delta<>0 and base_quantity>0 then round(amount_/base_quantity,6) else unit_cost_base end
 where id=id_;
 if delta<>0 then
  update boy_central.transactions set total_amount=total_amount+delta,subtotal=subtotal+delta,updated_by=auth.uid() where id=txn.id;
  update boy_central.payments set amount=amount+delta where transaction_id=txn.id;
 end if;
 perform boy_central_private.queue_mirror(txn.company_id,txn.branch_id,'transaction',txn.id,'expense-correction:'||request_);
 result:=jsonb_build_object('status','success','line_id',id_);
 insert into boy_central.audit_log(company_id,branch_id,actor_user_id,action,entity_type,entity_id,source_system,request_id,before_data,after_data)
 values(txn.company_id,txn.branch_id,auth.uid(),'correct_expense_line','transaction_line',id_::text,'boy_expense_entry',
  request_::text,jsonb_build_object('description',line_.description,'amount',line_.line_total),
  jsonb_build_object('description',title_,'amount',amount_,'reason',reason_,'request',payload,'result',result));
 return result;
end $$;

create function boy_central.correct_expense_line(payload jsonb)
returns jsonb language sql set search_path='' as $$select boy_central_private.correct_expense_line(payload)$$;
revoke all on function boy_central_private.correct_expense_line(jsonb),boy_central.correct_expense_line(jsonb) from public,anon;
grant execute on function boy_central_private.correct_expense_line(jsonb),boy_central.correct_expense_line(jsonb) to authenticated;

do $patch$
declare definition text:=pg_get_functiondef('boy_central_private.get_branch_finance_day(text,date)'::regprocedure);
begin
 if strpos(definition,'jsonb_build_object(''description'',l.description')=0 then raise exception 'Unexpected expense history';end if;
 definition:=replace(definition,'jsonb_build_object(''description'',l.description','jsonb_build_object(''id'',l.id,''description'',l.description');
 definition:=replace(definition,'''expenses'',coalesce','''can_correct_expenses'',boy_central_private.has_branch_access(b.id,array[''admin'',''manager'']),''expenses'',coalesce');
 definition:=replace(definition,'t.accounting_class,',$new$t.accounting_class,
    (not t.affects_stock and t.accounting_class='operating' and t.discount=0 and t.tax=0
     and not exists(select 1 from boy_central.stock_movements m where m.transaction_id=t.id)
     and not exists(select 1 from boy_central.purchase_receipts r where r.transaction_id=t.id)
     and (select count(*) from boy_central.payments p where p.transaction_id=t.id)=1
     and not exists(select 1 from boy_central.payments p where p.transaction_id=t.id and (
       (p.method='reimbursement_pending' and p.status<>'pending') or p.status not in ('pending','paid') or p.amount<>t.total_amount))
    ) can_correct_amount,$new$);
 execute definition;
end $patch$;
notify pgrst,'reload schema';
-- Publish supplier changes from the existing admin form into the operational
-- catalog in the same transaction. No alternate supplier creation RPC.
create function boy_central_private.sync_master_supplier_to_expenses()
returns trigger language plpgsql security definer set search_path='' as $$
declare old_id uuid; supplier_name text:=nullif(trim(new.row_data->>'ชื่อผู้ขาย'),'');
 enabled boolean:=lower(coalesce(nullif(trim(new.row_data->>'เปิดใช้งาน'),''),'true')) not in ('false','0','no','ปิด');
begin
 if not exists(select 1 from boy_central.master_catalog_sheets where id=new.sheet_id
  and company_id=new.company_id and sheet_name='M_ผู้ขาย') then return new;end if;
 if auth.uid() is not null and not boy_central_private.is_company_admin(new.company_id) then
  raise exception 'เฉพาะผู้ดูแลข้อมูลกลาง' using errcode='42501';end if;
 if supplier_name is null or nullif(new.record_key,'') is null then return new;end if;
 if tg_op='UPDATE' and new.record_key is distinct from old.record_key then
  raise exception 'ไม่สามารถเปลี่ยนรหัสซัพพลายเออร์ที่มีอยู่';end if;
 select id into old_id from boy_central.suppliers where company_id=new.company_id and code=new.record_key;
 if old_id is null and exists(select 1 from boy_central.suppliers
  where company_id=new.company_id and lower(trim(name))=lower(supplier_name)) then
  if tg_op='INSERT' then raise exception 'ชื่อซัพพลายเออร์นี้มีอยู่แล้ว กรุณาเลือกหรือแก้รายการเดิม';end if;
  return new;
 end if;
 insert into boy_central.suppliers(company_id,code,name,tax_id,phone,email,address,payment_terms,active)
 values(new.company_id,new.record_key,supplier_name,nullif(new.row_data->>'เลขประจำตัวผู้เสียภาษี',''),
  nullif(new.row_data->>'โทรศัพท์',''),nullif(new.row_data->>'อีเมล',''),nullif(new.row_data->>'ที่อยู่',''),
  nullif(new.row_data->>'เงื่อนไขชำระเงิน',''),enabled)
 on conflict(company_id,code) do update set name=excluded.name,tax_id=excluded.tax_id,phone=excluded.phone,
  email=excluded.email,address=excluded.address,payment_terms=excluded.payment_terms,active=excluded.active,updated_at=clock_timestamp();
 return new;
end $$;
revoke all on function boy_central_private.sync_master_supplier_to_expenses() from public,anon,authenticated;
create trigger sync_master_supplier_to_expenses after insert or update of row_data on boy_central.master_catalog_rows
for each row execute function boy_central_private.sync_master_supplier_to_expenses();
