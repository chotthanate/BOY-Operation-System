-- Use inside a rollback transaction. All work is isolated to fresh fixture IDs.
do $test$
declare a uuid; co uuid; b uuid; house uuid:=gen_random_uuid(); charge uuid:=gen_random_uuid();
 d date:=date '2079-10-21'; req jsonb; x jsonb; payload jsonb; response jsonb; content jsonb;
begin
 select user_id,company_id into strict a,co from boy_central.profiles where active and company_role='admin' limit 1;
 perform set_config('request.jwt.claim.sub',a::text,true);
 select id into b from boy_central.branches where company_id=co and active limit 1;
 if exists(select 1 from boy_central_private.household_drafts where company_id=co and actor_id=a and day=d) then raise exception 'Fixture date occupied';end if;
 insert into boy_central_private.household_expense_entries(id,company_id,created_by,expense_date,description,amount,payment_method)
 values(house,co,a,current_date,'QA home '||house,300,'reimbursement_pending');
 execute 'set local role authenticated';
 perform boy_central.record_personal_card_charge(jsonb_build_object('request_id',charge,'purchase_date',current_date-1,'description','QA card','amount',600));
 req:=jsonb_build_object('request_id',gen_random_uuid(),'payment_ids','[]'::jsonb,'household_claims',
  jsonb_build_array(jsonb_build_object('id',house,'expected_revision',0)),'card_ids',jsonb_build_array(charge),
  'offset',300,'shop_gross',0,'household_gross',300);
 x:=boy_central.settle_combined_reimbursements(req);
 if (x->>'net')::numeric is distinct from 0::numeric or boy_central.settle_combined_reimbursements(req)->>'duplicate' is distinct from 'true'
 then raise exception 'Retry or household-only net mismatch';end if;
 if not exists(select 1 from jsonb_array_elements(boy_central.get_reimbursement_history()) h
 where (h->>'offset')::numeric=300 and (h->>'net')::numeric=0 and h#>>'{bills,0,lines,0,description}'='QA home '||house)
 then raise exception 'Missing household card history';end if;
 content:='[{"description":"QA home","amount":42,"payment_method":"cash"}]'::jsonb;
 payload:=jsonb_build_object('date',d,'revision',0,'lines',content);
 perform boy_central.household_draft(payload);
 begin
  perform boy_central.household_draft(payload);raise exception 'stale draft accepted';
 exception when raise_exception then if sqlerrm not like 'ร่างบ้านเปลี่ยน%' then raise;end if;end;
 req:=jsonb_build_object('draft_revision',1,'request_id',gen_random_uuid(),'expense_date',d,'lines',content);
 perform boy_central.write_household_workspace(req);
 perform boy_central.household_draft(payload||'{"revision":2}');
 perform boy_central.write_household_workspace(req);
 if boy_central.household_draft(jsonb_build_object('date',d))->'lines' is distinct from content then raise exception 'New draft lost';end if;
 response:=boy_central.operations_view('{"mode":"stock"}');
 if jsonb_array_length(response)=0 then raise exception 'Missing branches';end if;
 perform boy_central.operations_view('{"mode":"audit"}');
 perform boy_central.operations_view(jsonb_build_object('mode','movements','branch',b,'item',gen_random_uuid()));
 execute 'reset role';
 if not exists(select 1 from boy_central_private.personal_card_charges where id=charge and remaining=300)
 then raise exception 'Partial card balance wrong';end if;
end $test$;
