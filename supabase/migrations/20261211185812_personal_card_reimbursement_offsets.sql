-- Applied production migration: 20261211185812.
set local lock_timeout='3s';
create table boy_central_private.personal_card_charges(
 id uuid primary key,
 company_id uuid not null references boy_central.companies(id),
 claimant_id uuid not null references auth.users(id),
 purchase_date date not null,
 description text not null check (length(description) between 1 and 250),
 amount numeric(14,2) not null check (amount>0),
 remaining numeric(14,2) not null check (remaining>=0 and remaining<=amount),
 created_at timestamptz not null default now()
);
create index personal_card_charges_owner on boy_central_private.personal_card_charges(company_id,claimant_id,purchase_date desc,id);
create table boy_central_private.personal_card_settlements(
 id uuid primary key,
 company_id uuid not null references boy_central.companies(id),
 claimant_id uuid not null references auth.users(id),
 request jsonb not null,
 result jsonb not null,
 created_at timestamptz not null default now()
);
alter table boy_central_private.personal_card_charges enable row level security;
alter table boy_central_private.personal_card_settlements enable row level security;
revoke all on boy_central_private.personal_card_charges,boy_central_private.personal_card_settlements from public,anon,authenticated;

create function boy_central_private.personal_card_company() returns uuid
language plpgsql stable set search_path='' as $$
declare company uuid;
begin
 select company_id into company from boy_central.profiles
  where user_id=auth.uid() and active and company_role in ('admin','manager');
 if company is null then raise exception 'เมนูบัตรส่วนตัวใช้ได้เฉพาะผู้ดูแลหรือผู้จัดการ' using errcode='42501';end if;
 return company;
end $$;

create function boy_central_private.list_personal_card_charges() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare company uuid:=boy_central_private.personal_card_company();
begin
 return jsonb_build_object(
  'remaining',coalesce((select sum(c.remaining) from boy_central_private.personal_card_charges c where c.company_id=company and c.claimant_id=auth.uid() and c.remaining>0),0),
  'rows',coalesce((select jsonb_agg(to_jsonb(x) order by (x.remaining>0) desc,x.purchase_date desc,x.id) from (
   select id,purchase_date,description,amount,remaining from boy_central_private.personal_card_charges c
   where c.company_id=company and c.claimant_id=auth.uid()
   order by (remaining>0) desc,purchase_date desc,id limit 250
  ) x),'[]'));
end $$;

create function boy_central_private.record_personal_card_charge(payload jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare company uuid:=boy_central_private.personal_card_company(); actor uuid:=auth.uid();
 rid uuid:=(payload->>'request_id')::uuid; day_ date:=(payload->>'purchase_date')::date;
 description_ text:=trim(coalesce(payload->>'description','')); amount_ numeric:=(payload->>'amount')::numeric;
 c boy_central_private.personal_card_charges%rowtype;
begin
 if rid is null or day_ is null or not isfinite(day_) or day_>(now() at time zone 'Asia/Bangkok')::date
  or length(description_) not between 1 and 250 or amount_ is null or amount_::text in ('NaN','Infinity','-Infinity')
  or amount_<=0 or amount_>=1000000000000 or scale(amount_)>2 then raise exception 'ตรวจวันที่ รายการ และยอดเงิน';end if;
 insert into boy_central_private.personal_card_charges(id,company_id,claimant_id,purchase_date,description,amount,remaining)
 values(rid,company,actor,day_,description_,amount_,amount_) on conflict do nothing;
 select * into c from boy_central_private.personal_card_charges where id=rid;
 if (c.company_id,c.claimant_id,c.purchase_date,c.description,c.amount) is distinct from (company,actor,day_,description_,amount_)
 then raise exception 'รหัสรายการซ้ำแต่ข้อมูลไม่ตรง';end if;
 return jsonb_build_object('status','success','id',rid);
end $$;

create function boy_central_private.settle_reimbursements_with_card(payload jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare company uuid:=boy_central_private.personal_card_company(); actor uuid:=auth.uid();
 rid uuid:=(payload->>'request_id')::uuid; ids uuid[]; card_ids uuid[]; gross numeric; credit numeric; offset_ numeric;
 left_ numeric; used numeric; c record; prior boy_central_private.personal_card_settlements%rowtype;
 allocations jsonb:='[]'; result jsonb; canonical jsonb;
begin
 if rid is null or jsonb_typeof(payload->'payment_ids') is distinct from 'array' or jsonb_typeof(payload->'card_ids') is distinct from 'array'
  or jsonb_array_length(payload->'payment_ids') not between 1 and 100
  or jsonb_array_length(payload->'card_ids') not between 1 and 100 then raise exception 'เลือกบิลและรายการบัตรครั้งละ 1-100 รายการ';end if;
 select array_agg(distinct value::uuid order by value::uuid) into ids from jsonb_array_elements_text(payload->'payment_ids');
 select array_agg(distinct value::uuid order by value::uuid) into card_ids from jsonb_array_elements_text(payload->'card_ids');
 canonical:=jsonb_build_object('payment_ids',ids,'card_ids',card_ids,'gross', (payload->>'gross')::numeric,'offset',(payload->>'offset')::numeric);
 perform pg_advisory_xact_lock(hashtextextended('personal-card-settle:'||rid,0));
 select * into prior from boy_central_private.personal_card_settlements where id=rid;
 if prior.id is not null then
  if (prior.company_id,prior.claimant_id,prior.request) is distinct from (company,actor,canonical) then raise exception 'รหัสรายการซ้ำแต่ข้อมูลไม่ตรง';end if;
  return prior.result||jsonb_build_object('duplicate',true);
 end if;
 perform 1 from boy_central.payments p join boy_central.transactions t on t.id=p.transaction_id where p.id=any(ids) order by p.id for update of p,t;
 if (select count(*) from boy_central.payments p join boy_central.transactions t on t.id=p.transaction_id
  where p.id=any(ids) and t.company_id=company and t.created_by=actor and t.status='confirmed' and t.transaction_type='expense'
   and p.method='reimbursement_pending' and p.status='pending'
   and boy_central_private.has_branch_access(t.branch_id,array['admin','manager']))<>cardinality(ids)
 then raise exception 'หักบัตรได้เฉพาะบิลรอเบิกของบัญชีนี้ที่ยังไม่เคลียร์';end if;
 select sum(amount) into gross from boy_central.payments where id=any(ids);
 perform 1 from boy_central_private.personal_card_charges where id=any(card_ids) and company_id=company and claimant_id=actor order by id for update;
 if (select count(*) from boy_central_private.personal_card_charges where id=any(card_ids) and company_id=company and claimant_id=actor and remaining>0)<>cardinality(card_ids)
 then raise exception 'ยอดบัตรเปลี่ยนแล้ว กรุณาโหลดใหม่';end if;
 select sum(remaining) into credit from boy_central_private.personal_card_charges where id=any(card_ids);
 offset_:=least(gross,credit); left_:=offset_;
 if gross is distinct from (payload->>'gross')::numeric or offset_ is distinct from (payload->>'offset')::numeric
 then raise exception 'ยอดรอเบิกหรือยอดหักเปลี่ยนแล้ว กรุณาโหลดใหม่';end if;
 for c in select id,remaining from boy_central_private.personal_card_charges where id=any(card_ids) order by purchase_date,id loop
  exit when left_=0;
  used:=least(c.remaining,left_);
  update boy_central_private.personal_card_charges set remaining=remaining-used where id=c.id;
  allocations:=allocations||jsonb_build_array(jsonb_build_object('charge_id',c.id,'amount',used));
  left_:=left_-used;
 end loop;
 perform boy_central.settle_reimbursements(jsonb_build_object('payment_ids',ids));
 result:=jsonb_build_object('status','success','gross',gross,'offset',offset_,'net',gross-offset_,'allocations',allocations,'settled',cardinality(ids));
 insert into boy_central_private.personal_card_settlements(id,company_id,claimant_id,request,result)
  values(rid,company,actor,canonical,result);
 return result;
end $$;

-- Distinguish the owner's own pending bills without revealing user IDs.
do $patch$
declare d text; needle text:='can_settle'||chr(10)||'  from boy_central.payments';
begin
 d:=pg_get_functiondef('boy_central.get_reimbursements()'::regprocedure);
 if strpos(d,needle)=0 then raise exception 'Unexpected reimbursements list';end if;
 execute replace(d,needle,'can_settle, (t.created_by=auth.uid()) as own_claim'||chr(10)||'  from boy_central.payments');
end $patch$;

create function boy_central.list_personal_card_charges() returns jsonb
language sql stable set search_path='' as $$select boy_central_private.list_personal_card_charges()$$;
create function boy_central.record_personal_card_charge(payload jsonb) returns jsonb
language sql set search_path='' as $$select boy_central_private.record_personal_card_charge(payload)$$;
create function boy_central.settle_reimbursements_with_card(payload jsonb) returns jsonb
language sql set search_path='' as $$select boy_central_private.settle_reimbursements_with_card(payload)$$;

-- Older payments do not have an explicit batch ID; preserve individual
-- records unless their audited settlement shares the exact transaction time.
create function boy_central_private.get_reimbursement_history() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare company uuid; result jsonb;
begin
 select company_id into company from boy_central.profiles where user_id=auth.uid() and active;
 if company is null then raise exception 'กรุณาเข้าสู่ระบบออนไลน์' using errcode='42501';end if;
 with paid as (
  select p.id,p.paid_at,p.amount,t.id txn_id,t.transaction_date,b.name branch_name,
    audit.actor_user_id, audit.created_at audit_at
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
 ), rounds as (
  select paid_at,actor_user_id,case when actor_user_id is null then id end single_id,
   array_agg(id) ids, sum(amount) gross
  from paid group by 1,2,3 order by paid_at desc limit 60
 )
 select coalesce(jsonb_agg(jsonb_build_object('settled_at',r.paid_at,'gross',r.gross,
  'offset',card.result->'offset','net',card.result->'net','bills',(
   select jsonb_agg(jsonb_build_object('branch',p.branch_name,'date',p.transaction_date,'amount',p.amount,
    'lines',(select coalesce(jsonb_agg(jsonb_build_object('description',l.description,'amount',l.line_total) order by l.line_no),'[]')
      from boy_central.transaction_lines l where l.transaction_id=p.txn_id)) order by p.transaction_date,p.id)
   from paid p where p.id=any(r.ids)
  )) order by r.paid_at desc),'[]') into result from rounds r
 left join lateral (
  select s.result from boy_central_private.personal_card_settlements s
  where s.company_id=company and s.claimant_id=auth.uid() and s.created_at=r.paid_at
    and (s.request->'payment_ids') @> to_jsonb(r.ids) and to_jsonb(r.ids) @> (s.request->'payment_ids')
  limit 1
 ) card on true;
 return result;
end $$;
create function boy_central.get_reimbursement_history() returns jsonb
language sql stable set search_path='' as $$select boy_central_private.get_reimbursement_history()$$;
revoke all on function boy_central_private.personal_card_company() from public,anon,authenticated;
revoke all on function boy_central_private.list_personal_card_charges(),boy_central_private.record_personal_card_charge(jsonb),
 boy_central_private.settle_reimbursements_with_card(jsonb),boy_central.list_personal_card_charges(),
 boy_central.record_personal_card_charge(jsonb),boy_central.settle_reimbursements_with_card(jsonb),
 boy_central_private.get_reimbursement_history(),boy_central.get_reimbursement_history() from public,anon;
grant execute on function boy_central_private.list_personal_card_charges(),boy_central_private.record_personal_card_charge(jsonb),
 boy_central_private.settle_reimbursements_with_card(jsonb),boy_central.list_personal_card_charges(),
 boy_central.record_personal_card_charge(jsonb),boy_central.settle_reimbursements_with_card(jsonb),
 boy_central_private.get_reimbursement_history(),boy_central.get_reimbursement_history() to authenticated;
notify pgrst,'reload schema';
