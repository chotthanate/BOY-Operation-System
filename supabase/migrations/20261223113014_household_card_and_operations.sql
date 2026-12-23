-- Preserve existing RPC grants, prior request receipts and separate ledgers.
set local lock_timeout='3s';
create or replace function boy_central_private.get_household_reimbursements() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare company uuid:=boy_central_private.household_company(); result jsonb;
begin
 select jsonb_build_object('entries',coalesce(jsonb_agg(jsonb_build_object('id',h.id,'expense_date',h.expense_date,
  'description',h.description,'amount',h.amount,'revision',h.revision,'own_claim',h.created_by=auth.uid()) order by h.expense_date desc,h.id),'[]'),
  'total',coalesce(sum(h.amount),0)) into result
 from boy_central_private.household_expense_entries h
 where h.company_id=company and h.payment_method='reimbursement_pending' and h.reimbursed_at is null;
 return result;
end $$;

CREATE OR REPLACE FUNCTION boy_central_private.settle_combined_reimbursements(payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare company uuid:=boy_central_private.household_company(); actor uuid:=auth.uid();
 rid uuid:=nullif(payload->>'request_id','')::uuid; homes jsonb:=payload->'household_claims';
 shop jsonb:=payload->'payment_ids'; cards jsonb:=payload->'card_ids';
 home_ids uuid[]; shop_ids uuid[]; home_gross numeric; shop_gross numeric:=0; offset_ numeric;
 previous boy_central_private.household_reimbursement_batches%rowtype; result jsonb; card_ids uuid[]; credit numeric; left_ numeric; used numeric; c record; allocations jsonb:='[]'; valid_count integer;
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
  or not(offset_ between 0 and shop_gross+home_gross) or (jsonb_array_length(cards)=0 and offset_<>0)
  or (jsonb_array_length(cards)>0 and offset_=0) then raise exception 'ยอดหรือยอดหักบัตรเปลี่ยนแล้ว กรุณาเลือกใหม่';end if;
 if jsonb_array_length(cards)>0 then
  -- Recheck ownership even when the entire selection consists of household bills.
  if exists(select 1 from boy_central_private.household_expense_entries where id=any(home_ids) and created_by is distinct from actor)
    or exists(select 1 from boy_central.payments p join boy_central.transactions t on t.id=p.transaction_id
       where p.id=any(shop_ids) and t.created_by is distinct from actor)
  then raise exception 'หักบัตรได้เฉพาะบิลของบัญชีนี้';end if;
  select array_agg(distinct value::uuid order by value::uuid) into card_ids from jsonb_array_elements_text(cards);
  if cardinality(card_ids)<>jsonb_array_length(cards) then raise exception 'รายการบัตรซ้ำ';end if;
  perform 1 from boy_central_private.personal_card_charges
    where id=any(card_ids) and company_id=company and claimant_id=actor order by id for update;
  select count(*),sum(remaining) into valid_count,credit from boy_central_private.personal_card_charges
    where id=any(card_ids) and company_id=company and claimant_id=actor and remaining>0;
  if valid_count<>cardinality(card_ids) or offset_ is distinct from least(home_gross+shop_gross,credit)
   then raise exception 'ยอดบัตรเปลี่ยนแล้ว กรุณาตรวจใหม่'; end if;
  left_:=offset_;
  for c in select id,remaining from boy_central_private.personal_card_charges where id=any(card_ids) order by purchase_date,id loop
   exit when left_=0;
   used:=least(left_,c.remaining);
   update boy_central_private.personal_card_charges set remaining=remaining-used where id=c.id;
   allocations:=allocations||jsonb_build_array(jsonb_build_object('charge_id',c.id,'amount',used));
   left_:=left_-used;
  end loop;
 end if;
 if cardinality(shop_ids)>0 then
  perform boy_central.settle_reimbursements(jsonb_build_object('payment_ids',shop));
 end if;
 update boy_central_private.household_expense_entries set reimbursed_at=transaction_timestamp(),reimbursed_by=actor,revision=revision+1
 where company_id=company and id=any(home_ids);
 result:=jsonb_build_object('status','success','gross',shop_gross+home_gross,'offset',offset_,'net',shop_gross+home_gross-offset_);
 if offset_>0 then
  insert into boy_central_private.personal_card_settlements(id,company_id,claimant_id,request,result)
   values(rid,company,actor,payload||jsonb_build_object('mode','combined','claim_ids',home_ids||shop_ids),
     result||jsonb_build_object('allocations',allocations));
 end if;
 insert into boy_central_private.household_reimbursement_batches(id,company_id,actor_id,payload,result) values(rid,company,actor,payload,result);
 return result;
end $function$
;

CREATE OR REPLACE FUNCTION boy_central_private.get_reimbursement_history()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare company uuid; result jsonb;
begin
 select company_id into company from boy_central.profiles where user_id=auth.uid() and active;
 if company is null then raise exception 'กรุณาเข้าสู่ระบบออนไลน์' using errcode='42501';end if;
 with paid as (
  select p.id,p.paid_at,p.amount,t.id txn_id,t.transaction_date,b.name branch_name,
    audit.actor_user_id, audit.created_at audit_at, null::text household_description, false is_household
  from boy_central.payments p join boy_central.transactions t on t.id=p.transaction_id
  join boy_central.branches b on b.id=t.branch_id
  left join lateral (
   select a.actor_user_id,a.created_at from boy_central.audit_log a
   where a.company_id=company and a.branch_id=b.id and a.action='settle_reimbursement'
    and a.entity_type='payment' and a.entity_id=p.id::text and a.created_at=p.paid_at
   order by a.id limit 1
  ) audit on true
  where t.company_id=company and t.transaction_type='expense'
   and p.method='reimbursement_pending' and p.status='paid' and p.paid_at is not null
   and boy_central_private.has_branch_access(b.id,array['admin','manager','staff'])
  union all
  select e.id,e.reimbursed_at,e.amount,null::uuid,e.expense_date,'ค่าใช้จ่ายบ้าน',e.reimbursed_by,
    e.reimbursed_at,e.description,true
  from boy_central_private.household_expense_entries e
  where e.company_id=company and e.payment_method='reimbursement_pending' and e.reimbursed_at is not null
   and exists(select 1 from boy_central.profiles pr where pr.user_id=auth.uid() and pr.company_id=company
      and pr.active and pr.company_role in('admin','manager'))
 ), rounds as (
  select paid_at,actor_user_id,case when actor_user_id is null then id end single_id,
   array_agg(id) ids,array_agg(id) filter(where not is_household) shop_ids,sum(amount) gross,sum(amount) filter(where is_household) house_gross
  from paid group by 1,2,3 order by paid_at desc limit 60
 )
 select coalesce(jsonb_agg(jsonb_build_object('settled_at',r.paid_at,'gross',r.gross,
  'offset',card.result->'offset','net',r.gross-(card.result->>'offset')::numeric,'bills',(
   select jsonb_agg(jsonb_build_object('branch',p.branch_name,'date',p.transaction_date,'amount',p.amount,
    'lines',case when p.is_household then jsonb_build_array(jsonb_build_object('description',p.household_description,'amount',p.amount))
    else (select coalesce(jsonb_agg(jsonb_build_object('description',l.description,'amount',l.line_total) order by l.line_no),'[]')
      from boy_central.transaction_lines l where l.transaction_id=p.txn_id) end) order by p.transaction_date,p.id)
   from paid p where p.id=any(r.ids)
  )) order by r.paid_at desc),'[]') into result from rounds r
 left join lateral (
  select s.result from boy_central_private.personal_card_settlements s
  where s.company_id=company and s.claimant_id=auth.uid() and s.created_at=r.paid_at
    and case when s.request->>'mode'='combined' then
      (s.request->'claim_ids') @> to_jsonb(r.ids) and to_jsonb(r.ids) @> (s.request->'claim_ids')
    else (s.request->'payment_ids') @> to_jsonb(r.shop_ids) and to_jsonb(r.shop_ids) @> (s.request->'payment_ids') end
  limit 1
 ) card on true;
 return result;
end $function$
;

-- Versioned, account-scoped drafts. No backfill: existing devices keep their local copies.
create table boy_central_private.household_drafts(
 company_id uuid not null references boy_central.companies(id), actor_id uuid not null references auth.users(id),
 day date not null, revision bigint not null default 0, lines jsonb not null default '[]', updated_at timestamptz not null default now(),
 primary key(company_id,actor_id,day));
alter table boy_central_private.household_drafts enable row level security;
revoke all on boy_central_private.household_drafts from public,anon,authenticated;
create policy rpc_only on boy_central_private.household_drafts for all to authenticated using(false) with check(false);

create function boy_central_private.household_draft(payload jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare company uuid:=boy_central_private.household_company(); actor uuid:=auth.uid(); d date:=(payload->>'date')::date;
 r boy_central_private.household_drafts%rowtype;
begin
 if d is null or not isfinite(d) then raise exception 'ตรวจวันที่';end if;
 if payload ? 'lines' then
  if jsonb_typeof(payload->'lines') is distinct from 'array' or jsonb_array_length(payload->'lines')>100
     or octet_length(payload::text)>400000 then raise exception 'ตรวจขนาดร่าง';end if;
  insert into boy_central_private.household_drafts(company_id,actor_id,day) values(company,actor,d) on conflict do nothing;
  update boy_central_private.household_drafts set revision=revision+1,lines=payload->'lines',updated_at=now()
   where company_id=company and actor_id=actor and day=d and revision=(payload->>'revision')::bigint returning * into r;
  if not found then raise exception 'ร่างบ้านเปลี่ยนแล้ว กรุณาเทียบร่าง';end if;
 else
  select * into r from boy_central_private.household_drafts where company_id=company and actor_id=actor and day=d;
 end if;
 return jsonb_build_object('revision',coalesce(r.revision,0),'lines',coalesce(r.lines,'[]'::jsonb),'updated_at',r.updated_at,
  'dates',(select coalesce(jsonb_agg(day order by day desc),'[]') from boy_central_private.household_drafts
    where company_id=company and actor_id=actor and day<>d and lines<>'[]'::jsonb));
end $$;
create function boy_central.household_draft(payload jsonb) returns jsonb language sql security invoker set search_path=''
 as $$select boy_central_private.household_draft(payload)$$;
-- Only a new, accepted request consumes the draft. An exact retry never clears a newer draft.
create function boy_central_private.consume_household_draft() returns trigger language plpgsql set search_path='' as $$
begin
 if new.payload ? 'draft_revision' and not (new.payload ? 'edit_id') then
  update boy_central_private.household_drafts set lines='[]',revision=revision+1,updated_at=now()
    where company_id=new.company_id and actor_id=new.actor_id and day=(new.payload->>'expense_date')::date
    and revision=(new.payload->>'draft_revision')::bigint and lines<>'[]'::jsonb;
  if not found then raise exception 'ร่างบ้านเปลี่ยนแล้ว กรุณาเทียบร่าง';end if;
 end if;
 return new;
end $$;
revoke all on function boy_central_private.consume_household_draft() from public,anon,authenticated;
create trigger consume_household_draft after insert on boy_central_private.household_expense_requests
 for each row execute function boy_central_private.consume_household_draft();

-- Branch-scoped workspace; one summary request, on-demand history.
create function boy_central_private.operations_view(payload jsonb) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=auth.uid(); company uuid; role_ text; target uuid:=(payload->>'branch')::uuid;
 product uuid:=(payload->>'item')::uuid; mode_ text:=payload->>'mode'; res jsonb;
begin
 select company_id,company_role into company,role_ from boy_central.profiles
 where user_id=actor and active and employee_code is distinct from 'BIGC-SHARED-STAFF';
 if company is null then raise insufficient_privilege;end if;
 if mode_='movements' then
  if not boy_central_private.has_branch_access(target,array['admin','manager','staff']) then raise insufficient_privilege;end if;
  return (select coalesce(jsonb_agg(to_jsonb(x) order by x.occurred_at desc),'[]') from (
    select m.occurred_at,m.movement_type,m.quantity_delta,m.quantity_after,t.transaction_no,t.transaction_date,
     pr.display_name,r.received_at,receiver.display_name as receiver
    from boy_central.stock_movements m left join boy_central.transactions t on t.id=m.transaction_id and t.branch_id=target
    left join boy_central.purchase_receipts r on r.transaction_id=t.id and r.branch_id=target
    left join boy_central.profiles pr on pr.user_id=m.created_by and pr.company_id=company
    left join boy_central.profiles receiver on receiver.user_id=r.received_by and receiver.company_id=company
    where m.company_id=company and m.branch_id=target and m.item_id=product order by m.occurred_at desc limit 30
  ) x);
 elsif mode_='audit' then
  if role_ not in ('admin','manager') then raise insufficient_privilege;end if;
  return (select coalesce(jsonb_agg(to_jsonb(z) order by z.created_at desc),'[]') from (
    select a.created_at,b.name,a.action,a.entity_type,a.entity_id,p.display_name,
      (select jsonb_object_agg(k,jsonb_build_array(a.before_data->k,a.after_data->k))
       from unnest(array['amount','total_amount','status','method','quantity','payment_method','description','line_total','name','active','unit_price']) k
       where a.before_data->k is distinct from a.after_data->k and
         coalesce(jsonb_typeof(a.after_data->k),jsonb_typeof(a.before_data->k)) in ('string','number','boolean','null')) changes
    from boy_central.audit_log a join boy_central.branches b on b.id=a.branch_id
    left join boy_central.profiles p on p.user_id=a.actor_user_id and p.company_id=company
    where a.company_id=company and boy_central_private.has_branch_access(b.id,array['admin','manager'])
      and a.entity_type in ('payment','transaction','transaction_line','stock_movement','purchase_receipt','item')
    order by a.created_at desc limit 80
   ) z);
 end if;
 with scope as materialized (
   select b.id,b.code,b.name,p.mode revenue_mode,
     boy_central_private.has_branch_access(b.id,array['admin','manager','staff']) can_enter_expenses,
     exists(select 1 from boy_central.bigc_workflow_settings w where w.branch_id=b.id) orders
   from boy_central.branches b left join boy_central.branch_revenue_policies p on p.branch_id=b.id
   where b.company_id=company and b.active and boy_central_private.has_branch_access(b.id,null)
 ), balances as (
   select v.branch_id,v.item_id,sum(v.quantity_on_hand) qty,max(v.updated_at) updated
   from boy_central.v_stock_on_hand v join scope s on s.id=v.branch_id where v.company_id=company and mode_='stock'
   group by 1,2
 ), tracked as (
   select bi.branch_id,bi.item_id from boy_central.branch_items bi join scope s on s.id=bi.branch_id
    where bi.active and not s.orders and mode_='stock'
   union select w.branch_id,(j->>'itemId')::uuid from boy_central.bigc_workflow_settings w join scope s on s.id=w.branch_id
    cross join lateral jsonb_array_elements(w.menu_config) j
    where mode_='stock' and j->'stockAtBigc'='true' and j->>'itemId' ~* '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$'
 ), stock as (
   select coalesce(t.branch_id,v.branch_id) branch_id,i.id,i.name,i.code,u.name unit,coalesce(v.qty,0) qty,v.updated,
    greatest(coalesce(l.minimum_stock,0),0) minimum
   from tracked t full join balances v using(branch_id,item_id)
   join boy_central.items i on i.id=coalesce(t.item_id,v.item_id) and i.company_id=company
   left join boy_central.branch_items l on l.branch_id=coalesce(t.branch_id,v.branch_id) and l.item_id=i.id
   left join boy_central.units u on u.id=i.base_unit_id
   where v.qty<>0 or (t.item_id is not null and i.active and i.track_stock and i.stock_target_item_id is null)
 )
 select coalesce(jsonb_agg(to_jsonb(s)||jsonb_build_object(
   'pending',(select count(*) from boy_central.purchase_receipts r where r.branch_id=s.id and r.status='pending'),
   'items',coalesce((select jsonb_agg(to_jsonb(k)) from stock k where k.branch_id=s.id and s.can_enter_expenses),'[]')
 ) order by s.code),'[]') into res from scope s;
 return res;
end $$;
create function boy_central.operations_view(payload jsonb) returns jsonb language sql stable security invoker set search_path=''
 as $$select boy_central_private.operations_view(payload)$$;
revoke all on function boy_central_private.operations_view(jsonb),boy_central.operations_view(jsonb),
 boy_central_private.household_draft(jsonb),boy_central.household_draft(jsonb) from public,anon;
grant execute on function boy_central_private.operations_view(jsonb),boy_central.operations_view(jsonb),
 boy_central_private.household_draft(jsonb),boy_central.household_draft(jsonb) to authenticated;
do $patch$
declare d text:=pg_get_functiondef('boy_central_private.get_operation_home()'::regprocedure);
 marker text:=$m$and b.code in ('TAWANA','BIGC-CENTRAL-PATTAYA','BIGC-SOUTH-PATTAYA','BURGER','GRILL')$m$;
begin
 if strpos(d,marker)=0 then raise exception 'Home branch filter changed'; end if;
 execute replace(d,marker,'');
end $patch$;
notify pgrst,'reload schema';
