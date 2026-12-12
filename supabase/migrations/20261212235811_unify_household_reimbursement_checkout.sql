-- Applied migration version: 20261212235811.
-- The UI uses one selection, while household claims stay in their own ledger.
create table boy_central_private.household_reimbursement_batches(
 id uuid primary key, company_id uuid not null references boy_central.companies(id),
 actor_id uuid not null references auth.users(id), payload jsonb not null, result jsonb not null,
 created_at timestamptz not null default now()
);
alter table boy_central_private.household_reimbursement_batches enable row level security;
create policy rpc_only on boy_central_private.household_reimbursement_batches for all to authenticated using(false) with check(false);
revoke all on boy_central_private.household_reimbursement_batches from public,anon,authenticated;

create function boy_central_private.settle_combined_reimbursements(payload jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare company uuid:=boy_central_private.household_company(); actor uuid:=auth.uid();
 rid uuid:=nullif(payload->>'request_id','')::uuid; homes jsonb:=payload->'household_claims';
 shop jsonb:=payload->'payment_ids'; cards jsonb:=payload->'card_ids';
 home_ids uuid[]; shop_ids uuid[]; home_gross numeric; shop_gross numeric:=0; offset_ numeric;
 previous boy_central_private.household_reimbursement_batches%rowtype; result jsonb; card_result jsonb; valid_count integer;
begin
 if rid is null or jsonb_typeof(homes) is distinct from 'array' or jsonb_typeof(shop) is distinct from 'array'
  or jsonb_typeof(cards) is distinct from 'array' or pg_column_size(payload)>30000 then raise exception 'ตรวจรายการรอเบิก';end if;
 if jsonb_array_length(homes)<1 or jsonb_array_length(homes)+jsonb_array_length(shop)>100 or jsonb_array_length(cards)>100
 then raise exception 'เลือกได้ครั้งละไม่เกิน 100 รายการ';end if;
 select coalesce(array_agg(distinct (x->>'id')::uuid),array[]::uuid[]) into home_ids from jsonb_array_elements(homes)x;
 select coalesce(array_agg(distinct x::uuid),array[]::uuid[]) into shop_ids from jsonb_array_elements_text(shop)x;
 if cardinality(home_ids)<>jsonb_array_length(homes) or cardinality(shop_ids)<>jsonb_array_length(shop)
    or array_position(home_ids,null) is not null or array_position(shop_ids,null) is not null
 then raise exception 'รายการรอเบิกไม่ถูกต้องหรือซ้ำ';end if;
 perform pg_advisory_xact_lock(hashtextextended('household-reimburse:'||rid,0));
 select * into previous from boy_central_private.household_reimbursement_batches where id=rid;
 if found then
  if (previous.company_id,previous.actor_id,previous.payload) is distinct from (company,actor,payload)
  then raise exception 'รหัสเคลียร์ยอดเดิมแต่ข้อมูลไม่ตรง';end if;
  return previous.result||jsonb_build_object('duplicate',true);
 end if;
 -- Lock consistently with other combined requests and retain each ledger's checks.
 perform 1 from boy_central_private.household_expense_entries h where h.company_id=company and h.id=any(home_ids)
 order by h.id for update;
 select count(*),coalesce(sum(h.amount),0) into valid_count,home_gross
 from boy_central_private.household_expense_entries h join jsonb_array_elements(homes) x on h.id=(x->>'id')::uuid
 where h.company_id=company and h.payment_method='reimbursement_pending' and h.reimbursed_at is null
  and h.revision=(x->>'expected_revision')::integer;
 if valid_count<>cardinality(home_ids) or home_gross is distinct from (payload->>'household_gross')::numeric
 then raise exception 'ยอดหรือสถานะรอเบิกของบ้านเปลี่ยนแล้ว กรุณาเลือกใหม่';end if;
 if cardinality(shop_ids)>0 then
  perform 1 from boy_central.payments p join boy_central.transactions t on t.id=p.transaction_id
  where p.id=any(shop_ids) and t.company_id=company and boy_central_private.has_branch_access(t.branch_id,array['admin','manager'])
  order by p.id for update of p,t;
  select count(*),coalesce(sum(p.amount),0) into valid_count,shop_gross
  from boy_central.payments p join boy_central.transactions t on t.id=p.transaction_id
  where p.id=any(shop_ids) and t.company_id=company and t.status='confirmed' and t.transaction_type='expense'
    and p.method='reimbursement_pending' and p.status='pending' and boy_central_private.has_branch_access(t.branch_id,array['admin','manager']);
  if valid_count<>cardinality(shop_ids) then raise exception 'ยอดหรือสถานะรอเบิกของร้านเปลี่ยนแล้ว กรุณาเลือกใหม่';end if;
 end if;
 offset_:=(payload->>'offset')::numeric;
 if shop_gross is distinct from (payload->>'shop_gross')::numeric or offset_ is null
  or not(offset_ between 0 and shop_gross) or (jsonb_array_length(cards)=0 and offset_<>0)
  or (jsonb_array_length(cards)>0 and offset_=0) then raise exception 'ยอดหรือยอดหักบัตรเปลี่ยนแล้ว กรุณาเลือกใหม่';end if;
 if jsonb_array_length(cards)>0 then
  card_result:=boy_central.settle_reimbursements_with_card(jsonb_build_object('request_id',rid,'payment_ids',shop,
    'card_ids',cards,'gross',shop_gross,'offset',offset_));
  if card_result->>'status' is distinct from 'success' then raise exception 'ยังไม่ยืนยันการหักบัตร';end if;
 elsif cardinality(shop_ids)>0 then
  perform boy_central.settle_reimbursements(jsonb_build_object('payment_ids',shop));
 end if;
 update boy_central_private.household_expense_entries set reimbursed_at=transaction_timestamp(),reimbursed_by=actor,revision=revision+1
 where company_id=company and id=any(home_ids);
 result:=jsonb_build_object('status','success','gross',shop_gross+home_gross,'offset',offset_,'net',shop_gross+home_gross-offset_);
 insert into boy_central_private.household_reimbursement_batches(id,company_id,actor_id,payload,result) values(rid,company,actor,payload,result);
 return result;
end $$;
create function boy_central.settle_combined_reimbursements(payload jsonb) returns jsonb
language sql security invoker set search_path='' as $$select boy_central_private.settle_combined_reimbursements(payload)$$;
revoke all on function boy_central_private.settle_combined_reimbursements(jsonb),boy_central.settle_combined_reimbursements(jsonb) from public,anon;
grant execute on function boy_central_private.settle_combined_reimbursements(jsonb),boy_central.settle_combined_reimbursements(jsonb) to authenticated;

-- The original history already groups shop settlements by actor + paid_at.
-- Add authorized household rows to the same round and keep card matching
-- restricted to its shop payments.
do $patch$
declare d text:=pg_get_functiondef('boy_central_private.get_reimbursement_history()'::regprocedure);
 m text:='audit.actor_user_id, audit.created_at audit_at';
 h text:=$old$ ), rounds as ($old$;
 c text:=$old$'lines',(select coalesce(jsonb_agg(jsonb_build_object('description',l.description,'amount',l.line_total) order by l.line_no),'[]')
      from boy_central.transaction_lines l where l.transaction_id=p.txn_id))$old$;
begin
 if strpos(d,m)=0 or strpos(d,h)=0 or strpos(d,c)=0 then raise exception 'Reimbursement history changed';end if;
 d:=replace(d,m,m||', null::text household_description, false is_household');
 d:=replace(d,h,$new$  union all
  select e.id,e.reimbursed_at,e.amount,null::uuid,e.expense_date,'ค่าใช้จ่ายบ้าน',e.reimbursed_by,
    e.reimbursed_at,e.description,true
  from boy_central_private.household_expense_entries e
  where e.company_id=company and e.payment_method='reimbursement_pending' and e.reimbursed_at is not null
   and exists(select 1 from boy_central.profiles pr where pr.user_id=auth.uid() and pr.company_id=company
      and pr.active and pr.company_role in('admin','manager'))
 ), rounds as ($new$);
 d:=replace(d,'array_agg(id) ids, sum(amount) gross',
  'array_agg(id) ids,array_agg(id) filter(where not is_household) shop_ids,sum(amount) gross,sum(amount) filter(where is_household) house_gross');
 d:=replace(d,c,$new$'lines',case when p.is_household then jsonb_build_array(jsonb_build_object('description',p.household_description,'amount',p.amount))
    else (select coalesce(jsonb_agg(jsonb_build_object('description',l.description,'amount',l.line_total) order by l.line_no),'[]')
      from boy_central.transaction_lines l where l.transaction_id=p.txn_id) end)$new$);
 d:=replace(d,$old$'net',card.result->'net'$old$,$new$'net',(card.result->>'net')::numeric+coalesce(r.house_gross,0)$new$);
 d:=replace(d,'to_jsonb(r.ids)','to_jsonb(r.shop_ids)');
 execute d;
end $patch$;

-- Surface household work on the home page without treating it as shop revenue,
-- operating expenses, or a POS branch.
do $patch$
declare d text:=pg_get_functiondef('boy_central_private.get_operation_home()'::regprocedure);
 marker text:=$old$'date',day,'generated_at',snapshot_at,$old$;
begin
 if strpos(d,marker)=0 then raise exception 'Operation home snapshot changed';end if;
 execute replace(d,marker,marker||$new$
   'household_reimbursements',case when exists(select 1 from boy_central.profiles pr
    where pr.user_id=auth.uid() and pr.company_id=actor_company and pr.active and pr.company_role in('admin','manager'))
   then (select count(*) from boy_central_private.household_expense_entries h
    where h.company_id=actor_company and h.payment_method='reimbursement_pending' and h.reimbursed_at is null) else 0 end,$new$);
end $patch$;
notify pgrst,'reload schema';
