-- Always run in BEGIN/ROLLBACK; no fixture data should persist.
do $test$
declare a uuid; staff uuid; company uuid; house uuid; shop uuid; pay uuid; charge uuid:=gen_random_uuid();
 rid uuid:=gen_random_uuid(); suffix text:=gen_random_uuid()::text; req jsonb; x jsonb; round_ jsonb;
begin
 select p.user_id,p.company_id into strict a,company from boy_central.profiles p where p.active and p.company_role='admin' limit 1;
 select user_id into staff from boy_central.profiles where company_id=company and active and company_role='staff' limit 1;
 perform set_config('request.jwt.claim.sub',a::text,true);
 insert into boy_central_private.household_expense_entries(id,company_id,created_by,expense_date,description,amount,payment_method)
 values(gen_random_uuid(),company,a,date '2026-12-01','QA home '||suffix,300,'reimbursement_pending') returning id into house;
 insert into boy_central.transactions(company_id,branch_id,transaction_no,transaction_type,transaction_date,subtotal,total_amount,
  source_system,idempotency_key,created_by)
 select company,b.id,'QA-'||suffix,'expense',date '2026-12-01',500,500,'qa',suffix,a
 from boy_central.branches b where b.company_id=company and b.code='TAWANA' returning id into shop;
 insert into boy_central.transaction_lines(company_id,transaction_id,line_no,description,line_total)
 values(company,shop,1,'QA shop '||suffix,500);
 insert into boy_central.payments(company_id,transaction_id,method,amount,status,created_by)
 values(company,shop,'reimbursement_pending',500,'pending',a) returning id into pay;
 perform boy_central.record_personal_card_charge(jsonb_build_object('request_id',charge,'purchase_date','2026-12-01','description','QA card','amount',600));
 req:=jsonb_build_object('request_id',rid,'payment_ids',jsonb_build_array(pay),'household_claims',
  jsonb_build_array(jsonb_build_object('id',house,'expected_revision',0)),'card_ids',jsonb_build_array(charge),
  'offset',500,'shop_gross',500,'household_gross',300);
 execute 'set local role authenticated';
 if coalesce((public.get_operation_home()->>'household_reimbursements')::integer,0)<1
 then raise exception 'Household claim missing from home tasks';end if;
 begin
  perform boy_central.settle_combined_reimbursements(req||'{"household_gross":301}'::jsonb);raise exception 'Stale amount accepted';
 exception when raise_exception then if sqlerrm not like 'ยอดหรือสถานะรอเบิกของบ้านเปลี่ยน%' then raise;end if;end;
 x:=boy_central.settle_combined_reimbursements(req);
 if x->>'status' is distinct from 'success' or (x->>'net')::numeric is distinct from 300::numeric then raise exception 'Wrong combined net';end if;
 if boy_central.settle_combined_reimbursements(req)->>'duplicate' is distinct from 'true' then raise exception 'Retry not idempotent';end if;
 select r into strict round_ from jsonb_array_elements(boy_central.get_reimbursement_history()) r
 where exists(select 1 from jsonb_array_elements(r->'bills') b cross join lateral jsonb_array_elements(b->'lines') l
  where l->>'description'='QA home '||suffix);
 if jsonb_array_length(round_->'bills')<>2 or (round_->>'offset')::numeric is distinct from 500::numeric
 or (round_->>'net')::numeric is distinct from 300::numeric then raise exception 'Combined history mismatch: %',round_;end if;
 execute 'reset role';
 if not exists(select 1 from boy_central_private.personal_card_charges where id=charge and remaining=100)
 or not exists(select 1 from boy_central.payments where id=pay and status='paid')
 or not exists(select 1 from boy_central_private.household_expense_entries where id=house and reimbursed_at is not null and revision=1)
 then raise exception 'Combined ledgers not settled exactly once';end if;
 if staff is not null then
  perform set_config('request.jwt.claim.sub',staff::text,true);
  execute 'set local role authenticated';
  begin
   if (public.get_operation_home()->>'household_reimbursements')::integer is distinct from 0
   then raise exception 'Household tasks leaked to staff';end if;
  exception when insufficient_privilege then null;end;
  if exists(select 1 from jsonb_array_elements(boy_central.get_reimbursement_history()) r
   cross join lateral jsonb_array_elements(r->'bills') b where b->>'branch'='ค่าใช้จ่ายบ้าน')
  then raise exception 'Household history leaked to staff';end if;
  begin
   perform boy_central.settle_combined_reimbursements(req);raise exception 'Staff settled household';
  exception when insufficient_privilege then null;end;
  execute 'reset role';
 end if;
end $test$;
