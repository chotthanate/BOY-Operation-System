-- Run in a transaction and roll back. No test expenses or catalog rows persist.
do $test$
declare company uuid; actor uuid; staff uuid; item jsonb; data jsonb; p jsonb; id uuid:=gen_random_uuid();
 name_ text:='QA household '||gen_random_uuid(); day_ date:='2099-08-20'; before_count integer;
begin
 select p.company_id,p.user_id into strict company,actor from boy_central.profiles p where active and company_role='admin' limit 1;
 select user_id into staff from boy_central.profiles where company_id=company and active and company_role='staff' limit 1;
 perform set_config('request.jwt.claim.sub',actor::text,true);
 select count(*) into before_count from boy_central.transactions t where company_id=company and transaction_date=day_;
 execute 'set local role authenticated';
 item:=boy_central.add_household_item(jsonb_build_object('name',name_));
 if item is distinct from boy_central.add_household_item(jsonb_build_object('name',name_)) then raise exception 'House catalog duplicated';end if;
 p:=jsonb_build_object('request_id',id,'expense_date',day_,'item_id',item->>'id','description',name_,
  'amount',350.50,'payment_method','credit_card','note','QA');
 if boy_central.record_household_expense(p)->>'status' is distinct from 'success' then raise exception 'Cannot record household expense';end if;
 perform boy_central.record_household_expense(p);
 begin
  perform boy_central.record_household_expense(p||'{"amount":351}'::jsonb);
  raise exception 'Mismatched retry accepted';
 exception when raise_exception then if sqlerrm not like 'รหัสบันทึกเดิม%' then raise;end if;end;
 data:=boy_central.get_household_expenses(day_);
 if (select count(*) from jsonb_array_elements(data->'entries') e where e->>'id'=id::text and (e->>'amount')::numeric=350.50)<>1
 then raise exception 'Household expense not recorded exactly once';end if;
 if exists(select 1 from jsonb_array_elements(boy_central.get_daily_catalog('TAWANA',null)->'items') i where i->>'name'=name_)
 then raise exception 'Household item leaked into shop catalog';end if;
 execute 'reset role';
 if (select count(*) from boy_central.transactions t where company_id=company and transaction_date=day_)<>before_count
 then raise exception 'Household expense leaked into shop ledger';end if;
 if staff is not null then
  perform set_config('request.jwt.claim.sub',staff::text,true);
  execute 'set local role authenticated';
  begin
   perform boy_central.get_household_expenses(day_);raise exception 'Staff read household';
  exception when insufficient_privilege then null;end;
  begin
   perform boy_central.add_household_item(jsonb_build_object('name',name_));raise exception 'Staff wrote household';
  exception when insufficient_privilege then null;end;
  execute 'reset role';
 end if;
 if has_function_privilege('anon','boy_central.get_household_expenses(date)','execute') then raise exception 'Anon can call household';end if;
end $test$;
