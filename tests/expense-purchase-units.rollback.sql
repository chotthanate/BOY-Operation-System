-- Run against a BOY environment with the standard seeded master catalog.
-- The caller MUST wrap this fixture in a transaction and ROLLBACK, including
-- on failure. No production expense, receipt, draft or unit should persist.
do $fixture$
declare b boy_central.branches%rowtype; p boy_central.profiles%rowtype;
 sku boy_central.items%rowtype; e boy_central.expense_items%rowtype;
 added jsonb; args jsonb; result jsonb; saved boy_central.transaction_lines%rowtype;
 unit_ uuid; receipt uuid; day_ date:=date '2099-10-15'; ty text; suffix text:=gen_random_uuid()::text;
 original_stock numeric; new_stock numeric; original_rate numeric; stock_unit uuid;
begin
 select * into b from boy_central.branches where code='TAWANA' and active;
 select * into p from boy_central.profiles where company_id=b.company_id and company_role='admin' and active;
 perform set_config('request.jwt.claim.sub',p.user_id::text,true);
 select ei.* into e from boy_central.expense_items ei join boy_central.items i on i.id=ei.item_id
 join boy_central.units u on u.id=i.base_unit_id and u.active
 where ei.company_id=b.company_id and ei.active and ei.affects_stock and i.active and i.track_stock
 and i.stock_target_item_id is null
 and exists(select 1 from boy_central.master_runtime_links l where l.item_id=i.id and l.status='ready')
 and exists(select 1 from boy_central.categories c where c.id=ei.category_id and c.active)
 order by ei.code limit 1;
 select * into sku from boy_central.items where id=e.item_id;
 if sku.id is null then raise exception 'No seeded purchase fixture';end if;
 stock_unit:=coalesce(e.purchase_unit_id,sku.base_unit_id);
 select conversion_to_base into original_rate from boy_central.item_units where item_id=sku.id and unit_id=stock_unit;
 select coalesce(sum(quantity_on_hand),0) into original_stock from boy_central.inventory_balances where branch_id=b.id and item_id=sku.id;
 args:=jsonb_build_object('branch_code',b.code,'item_id',sku.id,'base_unit_id',sku.base_unit_id,'unit_name','QA expense unit '||suffix,'conversion',12.5);
 execute 'set local role authenticated';
 added:=boy_central.add_expense_purchase_unit(args);unit_:=(added->>'id')::uuid;
 if (boy_central.add_expense_purchase_unit(args)->>'id')::uuid is distinct from unit_ then raise exception 'Unit retry duplicated';end if;
 begin
  perform boy_central.add_expense_purchase_unit(args||'{"conversion":100}'::jsonb);
  raise exception 'Test failed: changed conversion';
 exception when raise_exception then
  if sqlerrm not like 'หน่วยนี้มีอัตราแปลงอยู่แล้ว%' then raise;end if;
 end;
 execute 'reset role';
 if not exists(select 1 from boy_central.item_units where item_id=sku.id and unit_id=unit_ and active and allow_purchase and conversion_to_base=12.5 and not allow_issue) then
  raise exception 'Runtime purchase conversion missing';
 end if;
 if (select count(*) from boy_central.master_catalog_rows r join boy_central.master_catalog_sheets s on s.id=r.sheet_id
     join boy_central.units u on u.id=unit_ and u.company_id=r.company_id and u.code=r.row_data->>'unit_id'
     where s.sheet_name='M_หน่วยสินค้า' and r.active and r.row_data->>'item_id'=sku.code)<>1 then
  raise exception 'Duplicate or missing master unit link';
 end if;
 if (select conversion_to_base from boy_central.item_units where item_id=sku.id and unit_id=stock_unit) is distinct from original_rate then
  raise exception 'Previous conversion changed';
 end if;
 select coalesce(sum(quantity_on_hand),0) into new_stock from boy_central.inventory_balances where branch_id=b.id and item_id=sku.id;
 if new_stock<>original_stock then raise exception 'Adding unit affected stock';end if;
 args:=jsonb_build_object('branch_code',b.code,'date',day_,
  'expected_revision',boy_central.get_finance_entry_workspace(b.code,day_)->'revision',
  'draft_scope','day','request_id',gen_random_uuid(),
  'lines',jsonb_build_array(jsonb_build_object('description','QA expense conversion','expense_item_id',e.id,
    'category_id',(select coalesce(parent_id,id) from boy_central.categories where id=e.category_id),
    'quantity',5,'unit_id',unit_,'line_total',500,'payment_method','cash','receiving_mode','delivery')));
 execute 'set local role authenticated';
 result:=boy_central.record_finance_expenses(args);
 if (boy_central.record_finance_expenses(args)->>'duplicate') is distinct from 'true' then raise exception 'Expense retry duplicated';end if;
 execute 'reset role';
 select * into saved from boy_central.transaction_lines where transaction_id=(result#>>'{transaction_ids,0}')::uuid;
 if saved.id is null or saved.unit_id<>unit_ or saved.purchased_item_id<>sku.id or saved.base_quantity<>62.5 then
  raise exception 'Expected 5 x 12.5 base units in the saved expense';
 end if;
 select receipt_id into receipt from boy_central.purchase_receipt_lines where transaction_line_id=saved.id and quantity_expected=62.5 and status='pending';
 if receipt is null then raise exception 'Pending receipt missing correct expected quantity';end if;
 select coalesce(sum(quantity_on_hand),0) into new_stock from boy_central.inventory_balances where branch_id=b.id and item_id=sku.id;
 if new_stock<>original_stock then raise exception 'Delivery affected stock before receipt';end if;
 execute 'set local role authenticated';
 perform boy_central.receive_purchase_receipt(receipt);
 execute 'reset role';
 select coalesce(sum(quantity_on_hand),0) into new_stock from boy_central.inventory_balances where branch_id=b.id and item_id=sku.id;
 if new_stock-original_stock<>62.5 then raise exception 'Receiving did not add 62.5 base units';end if;
 -- A normal product (no legacy expense link) uses the same unit immediately.
 args:=args||jsonb_build_object('request_id',gen_random_uuid(),
  'expected_revision',result->'draft_revision',
  'lines',jsonb_build_array(((args#>'{lines,0}')-'expense_item_id')||jsonb_build_object('item_id',sku.id,'receiving_mode','immediate')));
 execute 'set local role authenticated';
 result:=boy_central.record_finance_expenses(args);
 execute 'reset role';
 select * into saved from boy_central.transaction_lines where transaction_id=(result#>>'{transaction_ids,0}')::uuid;
 select coalesce(sum(quantity_on_hand),0) into new_stock from boy_central.inventory_balances where branch_id=b.id and item_id=sku.id;
 if saved.id is null or saved.unit_id<>unit_ or saved.base_quantity<>62.5 or new_stock-original_stock<>125 then
  raise exception 'Direct purchase did not enter stock in the correct unit';
 end if;
 select user_id::text into ty from boy_central.profiles where company_id=b.company_id and company_role='staff' and active limit 1;
 if ty is not null then
  perform set_config('request.jwt.claim.sub',ty,true);
  execute 'set local role authenticated';
  begin
   perform boy_central.add_expense_purchase_unit(jsonb_build_object('branch_code',b.code,'item_id',sku.id,'unit_id',unit_,
    'base_unit_id',sku.base_unit_id,'conversion',12.5));
   raise exception 'Test failed: staff changed master purchase unit';
  exception when insufficient_privilege then null;
  end;
  execute 'reset role';
 end if;
end $fixture$;
