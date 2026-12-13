-- BEGIN/ROLLBACK only. Run with personal-card-offsets.sql to also test checkout.
do $test$
declare actor uuid;staff uuid;company uuid;charge uuid:=gen_random_uuid();rid uuid:=gen_random_uuid();
 payload jsonb;response jsonb;label text:='QA manual '||gen_random_uuid();before_payments bigint;
begin
 select user_id,company_id into strict actor,company from boy_central.profiles where active and company_role='admin' limit 1;
 select user_id into staff from boy_central.profiles where company_id=company and active and company_role='staff' limit 1;
 perform set_config('request.jwt.claim.sub',actor::text,true);
 select count(*) into before_payments from boy_central.payments where company_id=company and method='reimbursement_pending' and status='pending';
 perform boy_central.record_personal_card_charge(jsonb_build_object('request_id',charge,'description',label,
  'purchase_date',(now() at time zone 'Asia/Bangkok')::date,'amount',597));
 payload:=jsonb_build_object('request_id',rid,'charge_id',charge,'expected_remaining',597,'amount',297,'note','QA proof');
 execute 'set local role authenticated';
 response:=boy_central.clear_personal_card_balance(payload);
 if (response->>'remaining')::numeric is distinct from 300::numeric
    or boy_central.clear_personal_card_balance(payload)->>'duplicate' is distinct from 'true'
 then raise exception 'Partial clear or retry failed';end if;
 begin perform boy_central.clear_personal_card_balance(payload||jsonb_build_object('request_id',gen_random_uuid()));
  raise exception 'Stale amount accepted';
 exception when raise_exception then if sqlerrm not like 'ยอดคงเหลือเปลี่ยน%' then raise;end if;end;
 perform boy_central.clear_personal_card_balance(payload||jsonb_build_object('request_id',gen_random_uuid(),'expected_remaining',300,'amount',300));
 if (select count(*) from jsonb_array_elements(boy_central.list_personal_card_clear_history()) x
  where x->>'kind'='manual' and x#>>'{lines,0,description}'=label and x->>'note'='QA proof')<>2
 then raise exception 'Manual clear history missing or duplicated';end if;
 if exists(select 1 from jsonb_array_elements(boy_central.get_reimbursement_history()) x
   where x->>'gross' is null) then raise exception 'Manual records leaked into reimbursement history';end if;
 execute 'reset role';
 if (select count(*) from boy_central.payments where company_id=company and method='reimbursement_pending' and status='pending')<>before_payments
   or (select remaining from boy_central_private.personal_card_charges where id=charge)<>0
 then raise exception 'Manual clear changed bills or left wrong balance';end if;
 if has_function_privilege('anon','boy_central.clear_personal_card_balance(jsonb)','execute')
  or has_table_privilege('authenticated','boy_central_private.personal_card_settlements','select')
 then raise exception 'Unexpected grants';end if;
 if staff is not null then
  perform set_config('request.jwt.claim.sub',staff::text,true);execute 'set local role authenticated';
  begin perform boy_central.list_personal_card_clear_history();raise exception 'Staff history access';
  exception when insufficient_privilege then null;end;
  begin perform boy_central.clear_personal_card_balance(payload);raise exception 'Staff write access';
  exception when insufficient_privilege then null;end;
  execute 'reset role';
 end if;
end $test$;
select 'Manual full/partial clearing, history, stale revision and safe replay passed' as result;
