-- Always roll back the household fixture.
do $test$
declare actor uuid; staff uuid; company uuid; main jsonb; sub jsonb; req jsonb; result jsonb; row_ jsonb; before_ integer;
 day_ date:='2099-08-24'; title_ text:='QA บ้าน '||gen_random_uuid();
begin
 select p.user_id,p.company_id into strict actor,company from boy_central.profiles p where p.active and p.company_role='admin' limit 1;
 select user_id into staff from boy_central.profiles p where p.active and p.company_role='staff' and p.company_id=company limit 1;
 select count(*) into before_ from boy_central.transactions where transaction_date=day_ and company_id=company;
 perform set_config('request.jwt.claim.sub',actor::text,true);
 execute 'set local role authenticated';
 req:=jsonb_build_object('request_id',gen_random_uuid(),'expense_date',day_,'lines',jsonb_build_array(
  jsonb_build_object('description',title_,'amount',50,'payment_method','cash','quantity',2,'unit_price',25),
  jsonb_build_object('description',title_||' 2','amount',100,'payment_method','transfer','category_id',null,'subcategory_id',null)));
 if boy_central.write_household_workspace(req)->>'status' is distinct from 'success'
 then raise exception 'Blank categories were blocked';end if;
 if boy_central.write_household_workspace(req)->>'duplicate' is distinct from 'true' then raise exception 'Retry not idempotent';end if;
 result:=boy_central.get_household_workspace(day_,false);
 select x into strict row_ from jsonb_array_elements(result->'entries') x where x->>'description'=title_;
 if row_->>'category_id' is not null or row_->>'subcategory_id' is not null
  or (select count(*) from jsonb_array_elements(result->'entries') x where x->>'description' like title_||'%')<>2
 then raise exception 'Incorrect blank-category batch';end if;
 main:=boy_central.add_household_category(jsonb_build_object('name',title_));
 sub:=boy_central.add_household_category(jsonb_build_object('name',title_||' ย่อย','parent_id',main->>'id'));
 req:=jsonb_build_object('request_id',gen_random_uuid(),'expense_date',day_,'edit_id',row_->>'id',
  'expected_revision',row_->'revision','lines',jsonb_build_array(
   jsonb_build_object('description',title_,'amount',51,'payment_method','credit_card','category_id',main->>'id','subcategory_id',sub->>'id')));
 perform boy_central.write_household_workspace(req);
 if boy_central.write_household_workspace(req)->>'duplicate' is distinct from 'true' then raise exception 'Edit retry not idempotent';end if;
 begin
  perform boy_central.write_household_workspace(req||jsonb_build_object('request_id',gen_random_uuid()));
  raise exception 'Stale revision accepted';
 exception when raise_exception then if sqlerrm not like 'รายการถูกแก้ไข%' then raise;end if;end;
 result:=boy_central.get_household_workspace(day_,true);
 if not exists(select 1 from jsonb_array_elements(result->'entries') x where x->>'id'=row_->>'id' and x->>'category_id'=main->>'id'
  and x->>'subcategory_id'=sub->>'id' and (x->>'amount')::numeric=51)
 then raise exception 'Household category or correction missing';end if;
 if exists(select 1 from jsonb_array_elements(boy_central.get_daily_catalog('TAWANA',null)->'categories') x where x->>'name'=title_)
 then raise exception 'Household category leaked into shops';end if;
 execute 'reset role';
 if (select count(*) from boy_central.transactions where transaction_date=day_ and company_id=company)<>before_
 then raise exception 'Household bills leaked into shop ledger';end if;
 if staff is not null then
  perform set_config('request.jwt.claim.sub',staff::text,true);
  execute 'set local role authenticated';
  begin
   perform boy_central.get_household_workspace(day_,false);raise exception 'Staff read household';
  exception when insufficient_privilege then null;end;
  execute 'reset role';
 end if;
end $test$;
