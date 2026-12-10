-- Run as part of a rollback-only migration rehearsal against the real schema.
-- The caller MUST wrap this fixture in BEGIN ... ROLLBACK. Never commit it.
create function boy_central_private.qa_bigc_cost_retry()
returns trigger language plpgsql set search_path='' as $$
begin
  if new.workflow_id::text=current_setting('boy.test.fail_cost_workflow',true) then
    raise exception 'Simulated costing failure';
  end if;
  return new;
end $$;
create trigger qa_bigc_cost_retry before update on boy_central.branch_cost_allocations
  for each row execute function boy_central_private.qa_bigc_cost_retry();

do $test$
declare
  tawana boy_central.branches%rowtype; bigc uuid; actor uuid; category uuid; unit uuid; unit_name text;
  item uuid; location uuid; receipt uuid; other_receipt uuid; returned uuid;
  posting_day date:='2098-07-15'; fixture_month date:='2098-07-01';
  lines jsonb; payload jsonb; first_result jsonb; retry_result jsonb; tid uuid;
  started timestamptz; elapsed_ms numeric; jobs_done integer; got_receive numeric; got_return numeric; failures text;
begin
  select * into strict tawana from boy_central.branches where code='TAWANA' and active;
  select id into strict bigc from boy_central.branches where company_id=tawana.company_id and code='BIGC-CENTRAL-PATTAYA';
  select user_id into actor from boy_central.profiles where company_id=tawana.company_id and active and company_role='admin' limit 1;
  if actor is null then raise exception 'Test needs an active admin fixture'; end if;
  perform set_config('request.jwt.claim.sub',actor::text,true);
  select id into category from boy_central.categories where company_id=tawana.company_id and category_type='item' and parent_id is null and active limit 1;
  select id,name into unit,unit_name from boy_central.units where company_id=tawana.company_id and active limit 1;
  insert into boy_central.items(company_id,code,name,item_type,base_unit_id,category_id,track_stock,purchaseable)
    select tawana.company_id,'QA-'||gen_random_uuid(),'Cost queue rollback test',i.item_type,unit,category,true,true
    from boy_central.items i where i.company_id=tawana.company_id and i.track_stock limit 1 returning id into item;
  insert into boy_central.inventory_locations(company_id,branch_id,code,name)
    values(tawana.company_id,tawana.id,'QA-'||gen_random_uuid(),'Cost queue rollback test') returning id into location;
  insert into boy_central.branch_items(company_id,branch_id,item_id,default_location_id)
    values(tawana.company_id,tawana.id,item,location);
  insert into boy_central.item_units(company_id,item_id,unit_id,conversion_to_base,is_base_unit,allow_purchase)
    values(tawana.company_id,item,unit,1,true,true);
  insert into boy_central.bigc_workflows(company_id,branch_id,business_date,workflow_type)
    values(tawana.company_id,bigc,posting_day,'receive') returning id into receipt;
  insert into boy_central.bigc_workflows(company_id,branch_id,business_date,workflow_type)
    values(tawana.company_id,bigc,posting_day+1,'receive') returning id into other_receipt;
  insert into boy_central.bigc_workflows(company_id,branch_id,business_date,workflow_type)
    values(tawana.company_id,bigc,posting_day,'return') returning id into returned;
  insert into boy_central.bigc_workflow_lines(company_id,workflow_id,line_key,item_id,item_name,unit_name,quantity,handling_type)
    values(tawana.company_id,receipt,'qa',item,'Test item',unit_name,3,'standard'),
      (tawana.company_id,other_receipt,'qa',null,'Unrelated item',unit_name,3,'standard'),
      (tawana.company_id,returned,'qa',item,'Test return',unit_name,1,'standard');
  insert into boy_central.branch_cost_allocations(company_id,source_branch_id,target_branch_id,workflow_id,line_key,allocation_type,cost_status,pending_reason,valuation_month)
    values(tawana.company_id,tawana.id,bigc,receipt,'qa','receive','pending','fixture',fixture_month),
      (tawana.company_id,tawana.id,bigc,other_receipt,'qa','receive','pending','fixture',fixture_month),
      (tawana.company_id,tawana.id,bigc,returned,'qa','return','pending','fixture',fixture_month);
  select jsonb_agg(jsonb_build_object('description','Rollback line '||n,'category_id',category,
    'line_total',10,'payment_method','cash','receiving_mode','immediate') ||
    case when n<=22 then jsonb_build_object('item_id',item,'unit_id',unit,'quantity',2)
      else jsonb_build_object('custom_expense',true) end order by n)
    into lines from generate_series(1,53) n;
  payload:=jsonb_build_object('branch_code','TAWANA','date',posting_day,'request_id',gen_random_uuid(),
    'expected_revision',boy_central.get_finance_entry_workspace('TAWANA')->'revision','lines',lines);
  started:=clock_timestamp();
  first_result:=boy_central.record_finance_expenses(payload);
  elapsed_ms:=round(extract(epoch from clock_timestamp()-started)*1000,1);
  if elapsed_ms>=8000 then raise exception '53-line write exceeded 8 seconds: % ms',elapsed_ms; end if;
  tid:=(first_result#>>'{transaction_ids,0}')::uuid;
  if first_result->>'status' is distinct from 'Success' or first_result->>'cost_update_queued' is distinct from 'true'
    or (select total_amount from boy_central.transactions where id=tid) is distinct from 530::numeric
    or (select count(*) from boy_central.transaction_lines where transaction_id=tid)<>53
    or (select count(*) from boy_central.stock_movements where transaction_id=tid)<>22
    or (select quantity_on_hand from boy_central.inventory_balances where location_id=location and item_id=item) is distinct from 44::numeric
    or (select count(*) from boy_central_private.bigc_purchase_cost_scopes where company_id=tawana.company_id and purchase_month=fixture_month)<>1
    or (select cost_status from boy_central.branch_cost_allocations where workflow_id=receipt)<>'pending'
  then raise exception '53-line save, stock posting or deferral mismatch'; end if;
  retry_result:=boy_central.record_finance_expenses(payload);
  if retry_result->>'duplicate' is distinct from 'true' or retry_result->'transaction_ids' is distinct from first_result->'transaction_ids'
    or (select count(*) from boy_central.transactions where branch_id=tawana.id and transaction_date=posting_day)<>1
    or (select count(*) from boy_central.transaction_lines where transaction_id=tid)<>53
    or (select count(*) from boy_central.stock_movements where transaction_id=tid)<>22
    or (select quantity_on_hand from boy_central.inventory_balances where location_id=location and item_id=item) is distinct from 44::numeric
  then raise exception 'Identical request duplicated expenses or stock'; end if;
  if boy_central_private.expand_bigc_purchase_cost_scopes()<>2
    or exists(select 1 from boy_central_private.bigc_purchase_cost_work where workflow_id=other_receipt)
  then raise exception 'Cost queue did not select exactly the affected receipt and return'; end if;
  perform set_config('boy.test.fail_cost_workflow',receipt::text,true);
  jobs_done:=boy_central_private.process_bigc_purchase_cost_work();
  if jobs_done<>1 or not exists(select 1 from boy_central_private.bigc_purchase_cost_work
    where workflow_id=receipt and attempts=1 and last_error_code='P0001' and available_at>now())
    or (select cost_status from boy_central.branch_cost_allocations where workflow_id=receipt)<>'pending'
  then raise exception 'Failed costing job did not retry independently'; end if;
  perform set_config('boy.test.fail_cost_workflow','',true);
  update boy_central_private.bigc_purchase_cost_work set available_at=now() where workflow_id=receipt;
  jobs_done:=boy_central_private.process_bigc_purchase_cost_work();
  select target_branch_cost_delta into got_receive from boy_central.branch_cost_allocations where workflow_id=receipt;
  select target_branch_cost_delta into got_return from boy_central.branch_cost_allocations where workflow_id=returned;
  select string_agg(allocation_type||':'||last_error_code,',') into failures from boy_central_private.bigc_purchase_cost_work where workflow_id in (receipt,returned);
  if jobs_done<>1
    or got_receive is distinct from 15::numeric
    or got_return is distinct from -5::numeric
    or (select cost_status from boy_central.branch_cost_allocations where workflow_id=other_receipt)<>'pending'
    or exists(select 1 from boy_central_private.bigc_purchase_cost_work where workflow_id in (receipt,returned))
  then raise exception 'Asynchronous cost results mismatch: jobs %, receive %, return %, fail %', jobs_done,got_receive,got_return,failures; end if;
  if has_table_privilege('authenticated','boy_central_private.bigc_purchase_cost_work','select')
    or has_function_privilege('authenticated','boy_central_private.process_bigc_purchase_cost_work(integer)','execute')
    or has_function_privilege('anon','boy_central_private.expand_bigc_purchase_cost_scopes()','execute')
  then raise exception 'Queue not private'; end if;
  perform set_config('boy.test.cost_queue_result',jsonb_build_object('lines',53,'stock_movements',22,
    'stock_qty',44,'duplicate',true,'bigc_workflows_updated',2,'cost_retry_passed',true,'expense_save_ms',elapsed_ms)::text,true);
end $test$;
select current_setting('boy.test.cost_queue_result')::jsonb as result;
