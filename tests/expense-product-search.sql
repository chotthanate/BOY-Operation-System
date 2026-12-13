-- Run in a transaction and roll back. No fixtures are committed.
do $test$
declare
  actor uuid; company uuid; grill uuid; catalog jsonb; burger jsonb;
  ribeye jsonb; original jsonb; pack uuid; day date:='2099-12-13';
  workspace jsonb; payload jsonb; result jsonb; txn uuid; receipt uuid;
  qa_token text:=gen_random_uuid()::text; before_stock numeric;
begin
  select company_id,id into strict company,grill from boy_central.branches where code='GRILL' and active;
  select user_id into strict actor from boy_central.profiles where company_id=company and active and company_role='admin' limit 1;
  perform set_config('request.jwt.claim.sub',actor::text,true);
  catalog:=boy_central.get_daily_catalog('GRILL','obsolete-client-cache');
  burger:=boy_central.get_daily_catalog('BURGER',null);
  select x into strict ribeye from jsonb_array_elements(catalog->'items') x where x->>'code'='ITEM-0327';
  select x into strict original from jsonb_array_elements(catalog->'items') x where x->>'code'='ITEM-0331';
  if ribeye->>'main' is distinct from 'วัตถุดิบ' or ribeye->>'sub' is distinct from 'เนื้อวัว'
     or ribeye->>'is_physical' is distinct from 'true' or ribeye->>'stock_target_item_id' is distinct from ribeye->>'id'
     or original->>'legacy_name' is distinct from 'ต้นตำหรับ'
     or (select count(*) from jsonb_array_elements(catalog->'items') x
         where x->>'code' in('ITEM-0327','ITEM-0331','ITEM-0332','ITEM-0333','ITEM-0334','ITEM-0335'))<>6
     or (select count(*) from jsonb_array_elements(burger->'items') x
         where x->>'code' in('ITEM-0318','ITEM-0320','ITEM-0321'))<>3
     or exists(select 1 from jsonb_array_elements(boy_central.get_daily_catalog('TAWANA',null)->'items') x
               where x->>'code' in('ITEM-0327','ITEM-0331'))
     or (boy_central.get_daily_catalog('GRILL',catalog->>'version')->>'not_modified') is distinct from 'true'
  then raise exception 'Catalog scope, aliases or cache regression';end if;

  select id into strict pack from boy_central.units where company_id=company and code='UNIT-002' and active;
  select coalesce(sum(quantity_on_hand),0) into before_stock from boy_central.inventory_balances
    where branch_id=grill and item_id=(ribeye->>'id')::uuid;
  workspace:=boy_central.get_finance_entry_workspace('GRILL',day);
  payload:=jsonb_build_object('branch_code','GRILL','date',day,'draft_scope','day',
    'request_id',gen_random_uuid(),'expected_revision',workspace->'revision','lines',
    jsonb_build_array(jsonb_build_object('description',ribeye->>'name','item_id',ribeye->>'id',
      'category_id',ribeye->>'category_id','subcategory_id',ribeye->>'subcategory_id',
      'unit_id',pack,'quantity',3,'line_total',1500,'payment_method','cash','receiving_mode','delivery')));
  result:=boy_central.record_finance_expenses(payload);
  txn:=(result#>>'{transaction_ids,0}')::uuid;
  select id into strict receipt from boy_central.purchase_receipts where transaction_id=txn and branch_id=grill and status='pending';
  if not exists(select 1 from boy_central.purchase_receipt_lines where receipt_id=receipt
    and item_id=(ribeye->>'id')::uuid and quantity_expected=150)
    or (select coalesce(sum(quantity_on_hand),0) from boy_central.inventory_balances
        where branch_id=grill and item_id=(ribeye->>'id')::uuid)<>before_stock
  then raise exception 'Ribeye delivery failed to queue or added stock early';end if;

  insert into boy_central.pos_devices(company_id,branch_id,device_code,device_name,status,access_token_hash)
    values(company,grill,'QA-'||gen_random_uuid(),'Rollback ribeye fixture','active',encode(extensions.digest(qa_token,'sha256'),'hex'));
  if not exists(select 1 from jsonb_array_elements(public.grill_purchase_receipts(qa_token)) x
      where x->>'receipt_id'=receipt::text)
     or not exists(select 1 from jsonb_array_elements(boy_central.get_branch_pending_receipts('GRILL')) x
      where x->>'receipt_id'=receipt::text and x->>'status'='pending')
  then raise exception 'Ribeye missing from GRILL receiving';end if;
end $test$;
select 'Scoped catalog, alias, cache, and ribeye pending in web and GRILL POS passed' as result;
