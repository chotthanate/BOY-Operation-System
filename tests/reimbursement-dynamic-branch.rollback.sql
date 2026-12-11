-- Run in a transaction and ROLLBACK. The new branch and claim are fixtures only.
do $test$
declare company uuid; actor uuid; branch_ uuid; bill uuid; payment uuid; data jsonb;
 suffix text:=gen_random_uuid()::text; title_ text:='QA new branch '||suffix;
begin
 select p.company_id,p.user_id into strict company,actor from boy_central.profiles p where p.active and p.company_role='admin' limit 1;
 perform set_config('request.jwt.claim.sub',actor::text,true);
 insert into boy_central.branches(company_id,code,name) values(company,'QA-'||suffix,title_) returning id into branch_;
 insert into boy_central.transactions(company_id,branch_id,transaction_no,transaction_type,transaction_date,
  subtotal,total_amount,source_system,idempotency_key,created_by)
 values(company,branch_,'QA-'||suffix,'expense',date '2099-12-31',123.45,123.45,'qa',suffix,actor) returning id into bill;
 insert into boy_central.transaction_lines(company_id,transaction_id,line_no,description,line_total)
 values(company,bill,1,'QA new branch expense',123.45);
 insert into boy_central.payments(company_id,transaction_id,method,amount,status,created_by)
 values(company,bill,'reimbursement_pending',123.45,'pending',actor) returning id into payment;
 execute 'set local role authenticated';
 data:=boy_central.get_reimbursements();
 if not exists(select 1 from jsonb_array_elements(data->'rows') x where x->>'id'=payment::text and x->>'branch_id'=branch_::text
  and x->>'branch_name'=title_ and (x->>'total_amount')::numeric=123.45 and (x->>'can_settle')::boolean)
 then raise exception 'New branch not discovered automatically';end if;
 execute 'reset role';
end $test$;
