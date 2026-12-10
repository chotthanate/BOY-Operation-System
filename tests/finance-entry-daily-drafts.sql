-- Run inside BEGIN ... ROLLBACK only; never commit fixtures.
do $test$
declare branch_ record; actor uuid; category uuid; legacy jsonb; a jsonb; b jsonb; result jsonb;
 day_a date:='2097-11-30'; day_b date:='2097-12-01'; lines jsonb; more jsonb; input jsonb; old_id uuid;
begin
 for branch_ in select id,code,company_id from boy_central.branches
  where code in ('TAWANA','BURGER','GRILL','BIGC-CENTRAL-PATTAYA','BIGC-SOUTH-PATTAYA')
 loop
  select user_id into actor from boy_central.profiles where company_id=branch_.company_id and active and company_role='admin' limit 1;
  perform set_config('request.jwt.claim.sub',actor::text,true);
  select id into category from boy_central.categories where company_id=branch_.company_id and category_type='item' and parent_id is null and active limit 1;
  legacy:=boy_central.get_finance_entry_workspace(branch_.code);
  lines:=jsonb_build_array(jsonb_build_object('description','First entry','category_id',category,'custom_expense',true,'line_total',10));
  more:=jsonb_build_array(jsonb_build_object('description','Second entry','category_id',category,'custom_expense',true,'line_total',20),
                        jsonb_build_object('description','Third entry','category_id',category,'custom_expense',true,'line_total',30));
  a:=boy_central.save_finance_entry_day_draft(jsonb_build_object('branch_code',branch_.code,'target_date',day_a,
    'expected_revision',0,'data',jsonb_build_object('date',day_a,'lines',lines)));
  b:=boy_central.save_finance_entry_day_draft(jsonb_build_object('branch_code',branch_.code,'target_date',day_b,
    'expected_revision',0,'data',jsonb_build_object('date',day_b,'lines',more)));
  if boy_central.get_finance_entry_workspace(branch_.code,day_a)#>'{data,lines}' is distinct from lines
   or boy_central.get_finance_entry_workspace(branch_.code,day_b)#>'{data,lines}' is distinct from more
   or not ((boy_central.get_finance_entry_workspace(branch_.code,null)->'draft_dates') @> jsonb_build_array(day_a,day_b))
   or boy_central.get_finance_entry_workspace(branch_.code) is distinct from legacy then
    raise exception 'Dated drafts not isolated: %',branch_.code;
  end if;
  input:=jsonb_build_object('branch_code',branch_.code,'date',day_a,'request_id',gen_random_uuid(),'draft_scope','day',
   'expected_revision',a->'revision','lines',lines);
  result:=boy_central.record_finance_expenses(input);old_id:=(result#>>'{transaction_ids,0}')::uuid;
  if boy_central.get_finance_entry_workspace(branch_.code,day_b)#>'{data,lines}' is distinct from more
   or boy_central.get_finance_entry_workspace(branch_.code) is distinct from legacy then
    raise exception 'Save changed a different workspace: %',branch_.code;
  end if;
  input:=input||jsonb_build_object('expected_revision',result->'draft_revision','request_id',gen_random_uuid(),'lines',more);
  result:=boy_central.record_finance_expenses(input);
  if boy_central.record_finance_expenses(input)->>'duplicate' is distinct from 'true'
   or (select count(*) from boy_central.transaction_lines l join boy_central.transactions t on t.id=l.transaction_id
       where t.branch_id=branch_.id and t.transaction_date=day_a and t.transaction_type='expense')<>3
   or (select line_total from boy_central.transaction_lines where transaction_id=old_id) is distinct from 10::numeric
   or boy_central.get_finance_entry_workspace(branch_.code,day_a)->'data' is distinct from '{}'::jsonb
   or boy_central.get_finance_entry_workspace(branch_.code,day_b)#>'{data,lines}' is distinct from more
   or boy_central.get_finance_entry_workspace(branch_.code) is distinct from legacy then
    raise exception 'Append, replay or scope mismatch: %',branch_.code;
  end if;
  if legacy->'data'->>'date' is not null
    and boy_central.get_finance_entry_workspace(branch_.code,(legacy->'data'->>'date')::date)->'data' is distinct from legacy->'data'
   then raise exception 'Migration hid the legacy draft: %',branch_.code;end if;
 end loop;
 if has_table_privilege('authenticated','boy_central_private.expense_entry_day_drafts','select')
   or has_function_privilege('anon','boy_central.get_finance_entry_workspace(text,date)','execute') then raise exception 'unexpected access';end if;
 if public.get_operation_home() is null then raise exception 'Home snapshot failed after draft scope change';end if;
end $test$;
select 'five branches: independent dates, draft compatibility, append-only history and exact retry passed' as result;
