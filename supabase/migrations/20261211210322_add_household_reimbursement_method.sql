-- Applied migration version: 20261211210322.
-- Household reimbursements stay in the household ledger.
set local lock_timeout='3s';
alter table boy_central_private.household_expense_entries
 drop constraint household_expense_entries_payment_method_check,
 add constraint household_expense_entries_payment_method_check
  check(payment_method in ('cash','transfer','credit_card','reimbursement_pending')),
 add column reimbursed_at timestamptz,
 add column reimbursed_by uuid references auth.users(id),
 add constraint household_reimbursement_settlement_check check(
  (reimbursed_at is null and reimbursed_by is null)
  or (payment_method='reimbursement_pending' and reimbursed_at is not null and reimbursed_by is not null));
create index household_pending_reimbursements on boy_central_private.household_expense_entries(company_id,expense_date desc,id)
 where payment_method='reimbursement_pending' and reimbursed_at is null;

do $patch$
declare d text:=pg_get_functiondef('boy_central_private.write_household_workspace(jsonb)'::regprocedure);
 methods text:=$old$method_ not in ('cash','transfer','credit_card')$old$;
 edit_guard text:='h.revision=(payload->>''expected_revision'')::integer';
begin
 if strpos(d,methods)=0 or strpos(d,edit_guard)=0 then raise exception 'Household writer changed';end if;
 d:=replace(d,methods,$new$method_ not in ('cash','transfer','credit_card','reimbursement_pending')$new$);
 d:=replace(d,edit_guard,edit_guard||' and h.reimbursed_at is null');
 d:=replace(d,'รายการถูกแก้ไขจากอีกเครื่อง กรุณาโหลดใหม่','รายการถูกแก้ไขหรือเบิกแล้ว กรุณาโหลดใหม่');
 execute d;
end $patch$;

create function boy_central_private.get_household_reimbursements() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare company uuid:=boy_central_private.household_company(); result jsonb;
begin
 select jsonb_build_object('entries',coalesce(jsonb_agg(jsonb_build_object('id',h.id,'expense_date',h.expense_date,
  'description',h.description,'amount',h.amount,'revision',h.revision) order by h.expense_date desc,h.id),'[]'),
  'total',coalesce(sum(h.amount),0)) into result
 from boy_central_private.household_expense_entries h
 where h.company_id=company and h.payment_method='reimbursement_pending' and h.reimbursed_at is null;
 return result;
end $$;

create function boy_central_private.settle_household_reimbursement(payload jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare company uuid:=boy_central_private.household_company(); actor uuid:=auth.uid();
 id_ uuid:=nullif(payload->>'id','')::uuid; rev integer:=(payload->>'expected_revision')::integer;
 current_ boy_central_private.household_expense_entries%rowtype;
begin
 select * into current_ from boy_central_private.household_expense_entries
 where id=id_ and company_id=company and payment_method='reimbursement_pending' for update;
 if not found then raise exception 'ไม่พบรายการรอเบิกของบ้าน';end if;
 if current_.reimbursed_at is not null then return jsonb_build_object('status','success','duplicate',true);end if;
 if current_.revision is distinct from rev then raise exception 'รายการเปลี่ยนแล้ว กรุณาตรวจยอดใหม่';end if;
 update boy_central_private.household_expense_entries set reimbursed_at=clock_timestamp(),reimbursed_by=actor,revision=revision+1
 where id=id_;
 return jsonb_build_object('status','success');
end $$;
create function boy_central.get_household_reimbursements() returns jsonb
language sql stable security invoker set search_path='' as $$select boy_central_private.get_household_reimbursements()$$;
create function boy_central.settle_household_reimbursement(payload jsonb) returns jsonb
language sql security invoker set search_path='' as $$select boy_central_private.settle_household_reimbursement(payload)$$;
revoke all on function boy_central_private.get_household_reimbursements(),boy_central_private.settle_household_reimbursement(jsonb),
 boy_central.get_household_reimbursements(),boy_central.settle_household_reimbursement(jsonb) from public,anon;
grant execute on function boy_central_private.get_household_reimbursements(),boy_central_private.settle_household_reimbursement(jsonb),
 boy_central.get_household_reimbursements(),boy_central.settle_household_reimbursement(jsonb) to authenticated;
notify pgrst,'reload schema';
