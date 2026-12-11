-- Run within BEGIN / ROLLBACK only.
do $test$
declare b boy_central.branches%rowtype; actor uuid; other uuid; cat uuid; rev jsonb;
 sale jsonb; charge jsonb; body jsonb; result jsonb; payment uuid; payment2 uuid; charge2 jsonb;
 txn uuid; txn2 uuid; expense_count bigint; stock_count bigint;
begin
 select * into strict b from boy_central.branches where code='TAWANA';
 select user_id into actor from boy_central.profiles where company_id=b.company_id and active and company_role='admin' limit 1;
 select user_id into other from boy_central.profiles where company_id=b.company_id and active and user_id<>actor limit 1;
 select id into cat from boy_central.categories where company_id=b.company_id and active and parent_id is null and category_type='item' limit 1;
 perform set_config('request.jwt.claim.sub',actor::text,true);
 rev:=boy_central.get_finance_entry_workspace(b.code,'2098-03-08')->'revision';
 sale:=jsonb_build_object('branch_code',b.code,'date','2098-03-08','request_id',gen_random_uuid(),'draft_scope','day','expected_revision',rev,
  'lines',jsonb_build_array(jsonb_build_object('description','QA reimbursable','category_id',cat,'custom_expense',true,'line_total',10000,'payment_method','reimbursement_pending')));
 txn:=(boy_central.record_finance_expenses(sale)#>>'{transaction_ids,0}')::uuid;
 select id into strict payment from boy_central.payments where transaction_id=txn and method='reimbursement_pending';
 if not exists(select from jsonb_array_elements(boy_central.get_reimbursements()->'rows') r where r->>'id'=payment::text and r->>'own_claim'='true') then raise exception 'own claim missing';end if;
 select count(*) into expense_count from boy_central.transactions where transaction_date='2098-03-08';
 select count(*) into stock_count from boy_central.stock_movements where transaction_id=txn;
 charge:=jsonb_build_object('request_id',gen_random_uuid(),'purchase_date',current_date-1,'description','QA personal','amount',2000);
 perform boy_central.record_personal_card_charge(charge);
 perform boy_central.record_personal_card_charge(charge);
 body:=jsonb_build_object('request_id',gen_random_uuid(),'payment_ids',jsonb_build_array(payment),'card_ids',jsonb_build_array(charge->>'request_id'),'gross',10000,'offset',2000);
 begin
  perform boy_central.settle_reimbursements_with_card(body||'{"offset":1999}'::jsonb);
  raise exception 'stale total accepted';
 exception when others then if sqlerrm not like 'ยอดรอเบิกหรือยอดหักเปลี่ยน%' then raise;end if;end;
 if other is not null then
  update boy_central.transactions set created_by=other where id=txn;
  begin
   perform boy_central.settle_reimbursements_with_card(body);
   raise exception 'other claimant accepted';
  exception when others then if sqlerrm not like 'หักบัตรได้เฉพาะ%' then raise;end if;end;
  update boy_central.transactions set created_by=actor where id=txn;
 end if;
 result:=boy_central.settle_reimbursements_with_card(body);
 if not exists(select from jsonb_array_elements(boy_central.get_reimbursement_history()) r
   where (r->>'net')::numeric=8000 and (r->>'offset')::numeric=2000
    and r#>>'{bills,0,lines,0,description}'='QA reimbursable') then raise exception 'reimbursement history missing settled lines or net';end if;
 if (result->>'net')::numeric is distinct from 8000::numeric
   or boy_central.settle_reimbursements_with_card(body)->>'duplicate' is distinct from 'true'
   or (select status from boy_central.payments where id=payment) is distinct from 'paid'
   or (select remaining from boy_central_private.personal_card_charges where id=(charge->>'request_id')::uuid) is distinct from 0::numeric
   or (select count(*) from boy_central.transactions where transaction_date='2098-03-08')<>expense_count
   or (select count(*) from boy_central.stock_movements where transaction_id=txn)<>stock_count
   or (select total_amount from boy_central.transactions where id=txn) is distinct from 10000::numeric then raise exception 'offset changed accounting or failed replay';end if;
 txn2:=(boy_central.record_finance_expenses(sale||jsonb_build_object('request_id',gen_random_uuid(),
  'expected_revision',boy_central.get_finance_entry_workspace(b.code,'2098-03-08')->'revision',
  'lines',jsonb_set(sale->'lines','{0,line_total}','1000')))#>>'{transaction_ids,0}')::uuid;
 select id into strict payment2 from boy_central.payments where transaction_id=txn2 and method='reimbursement_pending';
 charge2:=charge||jsonb_build_object('request_id',gen_random_uuid());
 perform boy_central.record_personal_card_charge(charge2);
 result:=boy_central.settle_reimbursements_with_card(jsonb_build_object('request_id',gen_random_uuid(),'payment_ids',jsonb_build_array(payment2),
  'card_ids',jsonb_build_array(charge2->>'request_id'),'gross',1000,'offset',1000));
 if (result->>'net')::numeric is distinct from 0::numeric
  or (select remaining from boy_central_private.personal_card_charges where id=(charge2->>'request_id')::uuid) is distinct from 1000::numeric
 then raise exception 'unused card balance was not carried forward';end if;
 if has_table_privilege('authenticated','boy_central_private.personal_card_charges','select')
  or has_function_privilege('anon','boy_central.settle_reimbursements_with_card(jsonb)','execute') then raise exception 'personal data exposed';end if;
end $test$;
select '10000 - 2000 = 8000; owner only, retry safe, excess carried, no new store expense or stock' result;
