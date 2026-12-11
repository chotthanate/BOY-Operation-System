-- Run in a transaction and roll back.
do $test$
declare admin_ uuid; staff_ uuid; company uuid; req jsonb; row_ jsonb; day_ date:='2099-12-17';
 title_ text:='QA household claim '||gen_random_uuid(); settle_ jsonb;
begin
 select p.user_id,p.company_id into strict admin_,company from boy_central.profiles p where p.active and p.company_role='admin' limit 1;
 select p.user_id into staff_ from boy_central.profiles p where p.active and p.company_role='staff' and p.company_id=company limit 1;
 perform set_config('request.jwt.claim.sub',admin_::text,true);
 execute 'set local role authenticated';
 req:=jsonb_build_object('request_id',gen_random_uuid(),'expense_date',day_,'lines',jsonb_build_array(
  jsonb_build_object('description',title_,'amount',557,'payment_method','reimbursement_pending')));
 perform boy_central.write_household_workspace(req);
 select x into strict row_ from jsonb_array_elements(boy_central.get_household_reimbursements()->'entries') x where x->>'description'=title_;
 if exists(select 1 from jsonb_array_elements(boy_central.get_reimbursements()->'rows') x where x->'descriptions' ? title_)
 then raise exception 'Household claim leaked into shop reimbursements';end if;
 settle_:=jsonb_build_object('id',row_->>'id','expected_revision',row_->'revision');
 begin
  perform boy_central.settle_household_reimbursement(settle_||'{"expected_revision":999}'::jsonb);
  raise exception 'Stale claim accepted';
 exception when raise_exception then if sqlerrm not like 'รายการเปลี่ยนแล้ว%' then raise;end if;end;
 if boy_central.settle_household_reimbursement(settle_)->>'status' is distinct from 'success' then raise exception 'Claim settlement failed';end if;
 if boy_central.settle_household_reimbursement(settle_)->>'duplicate' is distinct from 'true' then raise exception 'Claim retry not idempotent';end if;
 if exists(select 1 from jsonb_array_elements(boy_central.get_household_reimbursements()->'entries') x where x->>'description'=title_)
 or not exists(select 1 from jsonb_array_elements(boy_central.get_household_workspace(day_,false)->'entries') x
 where x->>'description'=title_ and x->>'reimbursed_at' is not null and (x->>'amount')::numeric=557)
 then raise exception 'Settlement not reflected in pending list and history';end if;
 begin
  perform boy_central.write_household_workspace(req||jsonb_build_object('request_id',gen_random_uuid(),'edit_id',row_->>'id','expected_revision',1));
  raise exception 'Settled household entry edited';
 exception when raise_exception then if sqlerrm not like 'รายการถูกแก้ไขหรือเบิกแล้ว%' then raise;end if;end;
 execute 'reset role';
 if staff_ is not null then
  perform set_config('request.jwt.claim.sub',staff_::text,true);
  execute 'set local role authenticated';
  begin
   perform boy_central.get_household_reimbursements();raise exception 'Staff read household claims';
  exception when insufficient_privilege then null;end;
  execute 'reset role';
 end if;
end $test$;
