-- Applied migration version: 20261211201319.
-- Payment belongs to the bill, not the line. Changing the method edits the
-- existing payment only, so reimbursement shows the original bill and lines.
create or replace function boy_central_private.correct_expense_line(payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare line_ boy_central.transaction_lines%rowtype; txn boy_central.transactions%rowtype; payment boy_central.payments%rowtype;
 id_ uuid:=(payload->>'line_id')::uuid; request_ uuid:=(payload->>'request_id')::uuid;
 title_ text:=trim(coalesce(payload->>'description','')); reason_ text:=trim(coalesce(payload->>'reason',''));
 amount_ numeric:=(payload->>'amount')::numeric; old_amount numeric:=(payload->>'expected_amount')::numeric;
 method_ text:=payload->>'payment_method'; change_payment boolean:=false; change_measure boolean:=false;
 delta numeric; payment_count integer; latest jsonb; result jsonb; before_ jsonb; expected_ jsonb:=payload->'expected_details';
 note_ text; supplier_ text; supplier_id_ uuid; category_ uuid; sub_ uuid; quantity_ numeric; unit_ uuid; factor_ numeric; base_ numeric;
 choices jsonb;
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
 before_:=jsonb_build_object('description',line_.description,'amount',line_.line_total,
  'note',line_.note,'supplier_id',line_.supplier_id,'supplier_name_raw',line_.supplier_name_raw,
  'category_id',line_.category_id,'subcategory_id',line_.subcategory_id,'quantity',line_.quantity,'unit_id',line_.unit_id);
 if (payload ?| array['note','supplier_name','category_id','subcategory_id','quantity','unit_id'])
  and (jsonb_typeof(expected_) is distinct from 'object'
   or (before_-'description'-'amount') is distinct from expected_) then
  raise exception 'รายละเอียดรายการถูกแก้แล้ว กรุณาโหลดใหม่';
 end if;
 delta:=amount_-line_.line_total;
 note_:=case when payload?'note' then nullif(trim(payload->>'note'),'') else line_.note end;
 supplier_:=case when payload?'supplier_name' then nullif(trim(payload->>'supplier_name'),'') else line_.supplier_name_raw end;
 supplier_id_:=line_.supplier_id;
 if length(note_)>1000 or length(supplier_)>250 then raise exception 'ชื่อผู้ขายหรือหมายเหตุยาวเกินกำหนด';end if;
 if payload?'supplier_name' then
  select case when count(*)=1 then (array_agg(s.id))[1] end into supplier_id_ from boy_central.suppliers s
   where s.company_id=txn.company_id and s.active and lower(trim(s.name))=lower(supplier_);
  if supplier_id_ is not null then supplier_:=null;end if;
 end if;
 category_:=case when payload?'category_id' then nullif(payload->>'category_id','')::uuid else line_.category_id end;
 sub_:=case when payload?'subcategory_id' then nullif(payload->>'subcategory_id','')::uuid else line_.subcategory_id end;
 if (category_,sub_) is distinct from (line_.category_id,line_.subcategory_id) then
  if txn.accounting_class is distinct from 'operating' then raise exception 'ประเภทเงินลงทุนแก้จากช่องนี้ไม่ได้';end if;
  select boy_central.get_expense_category_options(b.code) into choices from boy_central.branches b where b.id=txn.branch_id;
  if not exists(select 1 from jsonb_array_elements(choices)x where x->>'id'=category_::text and x->>'parent_id' is null and x->>'category_type'='item')
   or (sub_ is not null and not exists(select 1 from jsonb_array_elements(choices)x where x->>'id'=sub_::text and x->>'parent_id'=category_::text and x->>'category_type'='item'))
  then raise exception 'เลือกประเภทหลักและประเภทย่อยให้ตรงกับสาขา';end if;
 end if;
 quantity_:=case when payload?'quantity' then (payload->>'quantity')::numeric else line_.quantity end;
 unit_:=case when payload?'unit_id' then nullif(payload->>'unit_id','')::uuid else line_.unit_id end;
 change_measure:=(quantity_,unit_) is distinct from (line_.quantity,line_.unit_id);
 factor_:=line_.conversion_to_base;base_:=line_.base_quantity;
 if change_measure then
  if quantity_ is null or not(quantity_ between 0 and 999999999999.999999) or quantity_<>round(quantity_,6) then raise exception 'ตรวจจำนวนที่กรอก';end if;
  if txn.accounting_class is distinct from 'operating' or line_.item_id is not null
   or line_.purchased_item_id is not null or line_.expense_item_id is not null or txn.affects_stock
   or exists(select 1 from boy_central.stock_movements where transaction_id=txn.id)
   or exists(select 1 from boy_central.purchase_receipts where transaction_id=txn.id)
  then raise exception 'จำนวนและหน่วยของสินค้าที่ผูกไว้ต้องแก้ผ่านรายการปรับสต็อก';end if;
  if unit_ is not null and not exists(select 1 from boy_central.units u where u.id=unit_ and u.company_id=txn.company_id and u.active)
  then raise exception 'เลือกหน่วยที่เปิดใช้งาน';end if;
  factor_:=1;base_:=quantity_;
 end if;
 if method_ is not null or delta<>0 then
  -- Settlement also locks payment and bill. Avoid waiting on an in-flight settlement while holding the bill.
  begin
   perform 1 from boy_central.payments where transaction_id=txn.id order by id for update nowait;
  exception when lock_not_available then
   raise exception 'บิลนี้กำลังถูกแก้ไขหรือเคลียร์เบิก กรุณาลองใหม่';
  end;
  select count(*) into payment_count from boy_central.payments where transaction_id=txn.id;
  select * into payment from boy_central.payments where transaction_id=txn.id limit 1;
 end if;
 if method_ is not null then
  if payment_count<>1 or method_ not in ('cash','transfer','credit_card','reimbursement_pending')
   or payment.method not in ('cash','transfer','credit_card','reimbursement_pending')
   or payment.amount<>txn.total_amount or payment.status not in ('pending','paid')
   or (payment.method='reimbursement_pending' and payment.status<>'pending')
  then raise exception 'เปลี่ยนช่องทางไม่ได้: บิลมีหลายช่องทางหรือเคลียร์เบิกแล้ว';end if;
  if payment.method is distinct from payload->>'expected_payment_method' or payment.status is distinct from payload->>'expected_payment_status'
   or payment.amount is distinct from (payload->>'expected_payment_amount')::numeric
  then raise exception 'ช่องทางหรือยอดชำระเปลี่ยนแล้ว กรุณาโหลดใหม่';end if;
  change_payment:=method_<>payment.method;
  if change_payment and (select count(*) from boy_central.transaction_lines where transaction_id=txn.id)>1
   and payload->'confirm_whole_bill' is distinct from 'true'::jsonb
  then raise exception 'ยืนยันเปลี่ยนช่องทางชำระเงินทั้งบิลก่อนบันทึก';end if;
 end if;
 if delta<>0 and (txn.affects_stock or txn.accounting_class is distinct from 'operating'
  or payment_count<>1 or txn.discount<>0 or txn.tax<>0 or line_.discount<>0 or line_.tax<>0
  or txn.total_amount is distinct from (select sum(line_total) from boy_central.transaction_lines where transaction_id=txn.id)
  or exists(select 1 from boy_central.stock_movements where transaction_id=txn.id)
  or exists(select 1 from boy_central.purchase_receipts where transaction_id=txn.id)
  or (payment.method='reimbursement_pending' and payment.status<>'pending')
  or payment.status not in ('pending','paid') or payment.amount<>txn.total_amount)
 then raise exception 'ยอดบิลนี้ต้องใช้รายการปรับปรุง เพราะมีสต็อก การรับสินค้า หรือการชำระที่แก้ตรงไม่ได้';end if;

 update boy_central.transaction_lines set description=title_,note=note_,supplier_id=supplier_id_,supplier_name_raw=supplier_
 where id=id_ and (description,note,supplier_id,supplier_name_raw) is distinct from (title_,note_,supplier_id_,supplier_);
 if (category_,sub_) is distinct from (line_.category_id,line_.subcategory_id) then
  update boy_central.transaction_lines set category_id=category_,subcategory_id=sub_ where id=id_;
 end if;
 if delta<>0 or change_measure then
  update boy_central.transaction_lines set line_total=amount_,quantity=quantity_,unit_id=unit_,conversion_to_base=factor_,base_quantity=base_,
   unit_price=case when quantity_>0 then round(amount_/quantity_,4) when change_measure then 0 else unit_price end,
   unit_cost_base=case when base_>0 then round(amount_/base_,6) when change_measure then null else unit_cost_base end
  where id=id_;
 end if;
 if delta<>0 then
  update boy_central.transactions set total_amount=total_amount+delta,subtotal=subtotal+delta,updated_by=auth.uid() where id=txn.id;
 end if;
 if change_payment then
  update boy_central.payments set method=method_,amount=amount+delta,
   status=case when method_='reimbursement_pending' then 'pending' else 'paid' end,
   paid_at=case when method_='reimbursement_pending' then null else coalesce(paid_at,transaction_timestamp()) end
  where id=payment.id;
 elsif delta<>0 then
  update boy_central.payments set amount=amount+delta where id=payment.id;
 end if;
 perform boy_central_private.queue_mirror(txn.company_id,txn.branch_id,'transaction',txn.id,'expense-correction:'||request_);
 result:=jsonb_build_object('status','success','line_id',id_,'payment_changed',change_payment);
 insert into boy_central.audit_log(company_id,branch_id,actor_user_id,action,entity_type,entity_id,source_system,request_id,before_data,after_data)
 values(txn.company_id,txn.branch_id,auth.uid(),'correct_expense_line','transaction_line',id_::text,'boy_expense_entry',
  request_::text,before_||jsonb_build_object('payment_method',payment.method,'payment_status',payment.status),
  jsonb_build_object('description',title_,'amount',amount_,'reason',reason_,'request',payload,'result',result,
   'note',note_,'supplier_id',supplier_id_,'supplier_name_raw',supplier_,'category_id',category_,'subcategory_id',sub_,
   'quantity',quantity_,'unit_id',unit_,'payment_method',case when change_payment then method_ else payment.method end));
 return result;
end $$;

do $patch$
declare d text:=pg_get_functiondef('boy_central_private.get_branch_finance_day(text,date)'::regprocedure);
 marker text:=$old$'supplier',coalesce(s.name,l.supplier_name_raw))$old$;
 payment_marker text:=$old$(select string_agg(distinct p.method,',') from boy_central.payments p where p.transaction_id=t.id) payment_method,$old$;
begin
 if strpos(d,marker)=0 or strpos(d,payment_marker)=0 then raise exception 'Expense history structure changed';end if;
 d:=replace(d,marker,$new$'supplier',coalesce(s.name,l.supplier_name_raw),'edit',jsonb_build_object(
  'note',l.note,'supplier_id',l.supplier_id,'supplier_name_raw',l.supplier_name_raw,'category_id',l.category_id,
  'subcategory_id',l.subcategory_id,'quantity',l.quantity,'unit_id',l.unit_id),
  'linked_item',l.item_id is not null or l.purchased_item_id is not null or l.expense_item_id is not null)$new$);
 d:=replace(d,payment_marker,$new$(select string_agg(distinct p.method,',') from boy_central.payments p where p.transaction_id=t.id) payment_method,
   (select case when count(*)=1 and bool_and(p.method in ('cash','transfer','credit_card','reimbursement_pending')
     and p.amount=t.total_amount and p.status in ('pending','paid') and (p.method<>'reimbursement_pending' or p.status='pending'))
    then jsonb_build_object('method',min(p.method),'status',min(p.status),'amount',min(p.amount)) end
    from boy_central.payments p where p.transaction_id=t.id) editable_payment,
   (not t.affects_stock and t.accounting_class='operating' and not exists(select 1 from boy_central.stock_movements m where m.transaction_id=t.id)
      and not exists(select 1 from boy_central.purchase_receipts r where r.transaction_id=t.id)) can_correct_quantity,$new$);
 execute d;
end $patch$;
notify pgrst,'reload schema';
