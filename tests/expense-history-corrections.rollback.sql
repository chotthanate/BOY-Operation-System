-- Run between BEGIN and ROLLBACK. Uses existing catalog but creates no lasting business rows.
do $test$
declare b boy_central.branches%rowtype; sku boy_central.items%rowtype; actor uuid; day_ date:='2099-12-29';
 c uuid; sub uuid; purchase_category uuid; unit_ uuid; work jsonb; result jsonb; cash_bill uuid; stock_bill uuid;
 line_ uuid; stock_line uuid; pay uuid; stock_pay uuid; old_stock numeric; before_line jsonb; req jsonb; stock_req jsonb;
begin
 select * into strict b from boy_central.branches where code='BURGER' and active;
 select user_id into strict actor from boy_central.profiles where company_id=b.company_id and company_role='admin' and active;
 perform set_config('request.jwt.claim.sub',actor::text,true);
 select (x->>'id')::uuid,(x->>'parent_id')::uuid into strict sub,c from jsonb_array_elements(boy_central.get_expense_category_options(b.code))x
  where x->>'category_type'='item' and x->>'parent_id' is not null limit 1;
 select * into strict sku from boy_central.items where company_id=b.company_id and code='ITEM-0311' and track_stock;
 select coalesce(parent_id,id) into strict purchase_category from boy_central.categories where id=sku.category_id;
 select id into strict unit_ from boy_central.units where company_id=b.company_id and code='UNIT-006';
 work:=jsonb_build_object('branch_code',b.code,'date',day_,'draft_scope','day','request_id',gen_random_uuid(),
   'expected_revision',boy_central.get_finance_entry_workspace(b.code,day_)->'revision',
   'lines',jsonb_build_array(
     jsonb_build_object('description','QA plain 1','category_id',c,'line_total',100,'custom_expense',true,'payment_method','cash'),
     jsonb_build_object('description','QA plain 2','category_id',c,'line_total',50,'custom_expense',true,'payment_method','cash'),
     jsonb_build_object('description','QA purchased','category_id',purchase_category,'item_id',sku.id,'unit_id',sku.base_unit_id,
       'quantity',4,'line_total',356,'payment_method','transfer','receiving_mode','immediate')
   ));
 result:=boy_central.record_finance_expenses(work);
 select id,transaction_id into strict line_,cash_bill from boy_central.transaction_lines
  where transaction_id in(select value::uuid from jsonb_array_elements_text(result->'transaction_ids')) and description='QA plain 1';
 select id,transaction_id into strict stock_line,stock_bill from boy_central.transaction_lines
  where transaction_id in(select value::uuid from jsonb_array_elements_text(result->'transaction_ids')) and description='QA purchased';
 select id into strict pay from boy_central.payments where transaction_id=cash_bill;
 select id into strict stock_pay from boy_central.payments where transaction_id=stock_bill;
 select sum(quantity_on_hand) into old_stock from boy_central.inventory_balances where branch_id=b.id and item_id=sku.id;
 select l.value->'edit' into strict before_line from jsonb_array_elements(boy_central.get_branch_finance_day(b.code,day_)->'expenses') bill,
  lateral jsonb_array_elements(bill->'lines') l where l.value->>'id'=line_::text;
 req:=jsonb_build_object('line_id',line_,'request_id',gen_random_uuid(),'description','QA corrected',
  'amount',100,'expected_amount',100,'expected_description','QA plain 1','expected_details',before_line,
  'note','QA note','supplier_name','QA supplier','subcategory_id',sub,'quantity',2,'unit_id',unit_,
  'payment_method','reimbursement_pending','expected_payment_method','cash','expected_payment_status','paid','expected_payment_amount',150);
 begin
  perform boy_central.correct_expense_line(req);
  raise exception 'Whole-bill confirmation was bypassed';
 exception when raise_exception then if sqlerrm not like 'ยืนยันเปลี่ยนช่องทาง%' then raise;end if;end;
 req:=req||'{"confirm_whole_bill":true}'::jsonb;
 execute 'set local role authenticated';
 if boy_central.correct_expense_line(req)->>'status'<>'success' or boy_central.correct_expense_line(req)->>'status'<>'success' then
  raise exception 'Expense correction or replay failed';
 end if;
 execute 'reset role';
 if not exists(select 1 from boy_central.payments where id=pay and method='reimbursement_pending' and status='pending' and amount=150 and paid_at is null)
  or (select count(*) from boy_central.payments where transaction_id=cash_bill)<>1
  or (select count(*) from boy_central.audit_log where entity_id=line_::text and action='correct_expense_line')<>1
  or not exists(select 1 from boy_central.audit_log where entity_id=line_::text and action='correct_expense_line'
   and actor_user_id=actor and after_data->>'reason' is null and after_data->>'payment_method'='reimbursement_pending')
  or not exists(select 1 from boy_central.transaction_lines where id=line_ and description='QA corrected' and note='QA note'
   and supplier_name_raw='QA supplier' and subcategory_id=sub and quantity=2 and unit_id=unit_)
  or not exists(select 1 from boy_central.transaction_lines where transaction_id=cash_bill and description='QA plain 2' and line_total=50)
  or not exists(select 1 from jsonb_array_elements(boy_central.get_reimbursements()->'rows') x
    where x->>'id'=pay::text and (x->>'total_amount')::numeric=150 and jsonb_array_length(x->'lines')=2)
 then raise exception 'Bill did not move into reimbursement exactly once';end if;
 stock_req:=jsonb_build_object('line_id',stock_line,'request_id',gen_random_uuid(),'description','QA purchased','expected_description','QA purchased',
  'reason','  ','amount',356,'expected_amount',356,'payment_method','reimbursement_pending',
  'expected_payment_method','transfer','expected_payment_status','paid','expected_payment_amount',356);
 perform boy_central.correct_expense_line(stock_req);
 if not exists(select 1 from boy_central.payments where id=stock_pay and method='reimbursement_pending' and status='pending' and amount=356)
  or (select sum(quantity_on_hand) from boy_central.inventory_balances where branch_id=b.id and item_id=sku.id) is distinct from old_stock
 then raise exception 'Payment-only edit changed stock or failed to reclassify';end if;
 perform boy_central.settle_reimbursements(jsonb_build_object('payment_ids',jsonb_build_array(pay)));
 begin
  perform boy_central.correct_expense_line(jsonb_build_object('line_id',line_,'request_id',gen_random_uuid(),
   'description','QA corrected','expected_description','QA corrected','amount',100,'expected_amount',100,'reason','QA settled guard',
   'payment_method','cash','expected_payment_method','reimbursement_pending','expected_payment_status','paid','expected_payment_amount',150,'confirm_whole_bill',true));
  raise exception 'Settled reimbursement reopened';
 exception when raise_exception then if sqlerrm not like 'เปลี่ยนช่องทางไม่ได้:%' then raise;end if;end;
end $test$;
