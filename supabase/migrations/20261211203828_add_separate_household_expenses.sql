-- Applied migration version: 20261211203828.
-- A household is not a shop branch. Keep its catalog and ledger entirely out
-- of inventory, POS, shop expenses, reimbursement and dashboard queries.
create table boy_central_private.household_items (
 id uuid primary key default gen_random_uuid(),
 company_id uuid not null references boy_central.companies(id),
 name text not null check(length(btrim(name)) between 1 and 120),
 created_at timestamptz not null default now(),
 unique(company_id,id)
);
create unique index household_items_name on boy_central_private.household_items(company_id,lower(btrim(name)));
create table boy_central_private.household_expense_entries (
 id uuid primary key,
 company_id uuid not null references boy_central.companies(id),
 created_by uuid not null references auth.users(id),
 expense_date date not null check(isfinite(expense_date)),
 item_id uuid,
 description text not null check(length(btrim(description)) between 1 and 250),
 amount numeric(14,2) not null check(amount>0),
 payment_method text not null check(payment_method in('cash','transfer','credit_card')),
 note text check(length(note)<=500),
 created_at timestamptz not null default now(),
 foreign key(company_id,item_id) references boy_central_private.household_items(company_id,id)
);
create index household_expense_entries_date on boy_central_private.household_expense_entries(company_id,expense_date desc,created_at desc);
alter table boy_central_private.household_items enable row level security;
alter table boy_central_private.household_expense_entries enable row level security;
revoke all on boy_central_private.household_items,boy_central_private.household_expense_entries from public,anon,authenticated;

-- Separate from staff shop access. Household money is visible only to owners
-- and managers in the same company with an active profile.
create function boy_central_private.household_company() returns uuid
language plpgsql stable set search_path='' as $$
declare company uuid;
begin
 select p.company_id into company from boy_central.profiles p
 where p.user_id=auth.uid() and p.active and p.company_role in('admin','manager');
 if company is null then raise exception 'ค่าใช้จ่ายบ้านเปิดได้เฉพาะผู้ดูแลหรือผู้จัดการ' using errcode='42501';end if;
 return company;
end $$;
revoke all on function boy_central_private.household_company() from public,anon,authenticated;

create function boy_central_private.get_household_expenses(target_month date) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare company uuid:=boy_central_private.household_company(); start_ date:=date_trunc('month',target_month)::date; result jsonb;
begin
 if start_ is null or not isfinite(start_) then raise exception 'กรุณาเลือกเดือน';end if;
 select jsonb_build_object('items',coalesce((select jsonb_agg(jsonb_build_object('id',i.id,'name',i.name) order by i.name)
  from boy_central_private.household_items i where i.company_id=company),'[]'),
 'entries',coalesce(jsonb_agg(jsonb_build_object('id',h.id,'expense_date',h.expense_date,'description',h.description,'amount',h.amount,
 'payment_method',h.payment_method,'note',h.note) order by h.expense_date desc,h.created_at desc,h.id),'[]'),'total',coalesce(sum(h.amount),0))
 into result from boy_central_private.household_expense_entries h
 where h.company_id=company and h.expense_date>=start_ and h.expense_date<(start_+interval '1 month')::date;
 return result;
end $$;

create function boy_central_private.add_household_item(payload jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare company uuid:=boy_central_private.household_company(); name_ text:=trim(coalesce(payload->>'name','')); item boy_central_private.household_items%rowtype;
begin
 if length(name_) not between 1 and 120 then raise exception 'กรุณากรอกชื่อรายการไม่เกิน 120 ตัวอักษร';end if;
 insert into boy_central_private.household_items(company_id,name) values(company,name_) on conflict do nothing;
 select * into strict item from boy_central_private.household_items where company_id=company and lower(btrim(name))=lower(name_);
 return jsonb_build_object('id',item.id,'name',item.name);
end $$;

create function boy_central_private.record_household_expense(payload jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare company uuid:=boy_central_private.household_company(); actor uuid:=auth.uid();
 rid uuid:=nullif(payload->>'request_id','')::uuid; day_ date:=nullif(payload->>'expense_date','')::date;
 item_ uuid:=nullif(payload->>'item_id','')::uuid; description_ text:=trim(coalesce(payload->>'description',''));
 amount_ numeric:=nullif(payload->>'amount','')::numeric; method_ text:=payload->>'payment_method';
 note_ text:=nullif(trim(payload->>'note'),''); item boy_central_private.household_expense_entries%rowtype;
begin
 if rid is null or day_ is null or not isfinite(day_) or length(description_) not between 1 and 250
  or amount_ is null or amount_::text in ('NaN','Infinity','-Infinity') or amount_<=0 or amount_>=1000000000000 or scale(amount_)>2
  or method_ is null or method_ not in('cash','transfer','credit_card') or length(note_)>500
 then raise exception 'ตรวจวันที่ ชื่อรายการ ยอดเงิน และช่องทางชำระ';end if;
 if item_ is not null and not exists(select 1 from boy_central_private.household_items where id=item_ and company_id=company)
 then raise exception 'ไม่พบรายการในข้อมูลค่าใช้จ่ายบ้าน';end if;
 insert into boy_central_private.household_expense_entries(id,company_id,created_by,expense_date,item_id,description,amount,payment_method,note)
 values(rid,company,actor,day_,item_,description_,amount_,method_,note_) on conflict do nothing;
 select * into strict item from boy_central_private.household_expense_entries where id=rid and company_id=company;
 if (item.created_by,item.expense_date,item.item_id,item.description,item.amount,item.payment_method,item.note)
 is distinct from (actor,day_,item_,description_,amount_,method_,note_) then raise exception 'รหัสบันทึกเดิมแต่ข้อมูลไม่ตรง';end if;
 return jsonb_build_object('status','success','id',rid);
end $$;

create function boy_central.get_household_expenses(target_month date) returns jsonb
language sql stable security invoker set search_path='' as $$select boy_central_private.get_household_expenses(target_month)$$;
create function boy_central.add_household_item(payload jsonb) returns jsonb
language sql security invoker set search_path='' as $$select boy_central_private.add_household_item(payload)$$;
create function boy_central.record_household_expense(payload jsonb) returns jsonb
language sql security invoker set search_path='' as $$select boy_central_private.record_household_expense(payload)$$;
revoke all on function boy_central_private.get_household_expenses(date),boy_central_private.add_household_item(jsonb),
 boy_central_private.record_household_expense(jsonb),boy_central.get_household_expenses(date),
 boy_central.add_household_item(jsonb),boy_central.record_household_expense(jsonb) from public,anon;
grant execute on function boy_central_private.get_household_expenses(date),boy_central_private.add_household_item(jsonb),
 boy_central_private.record_household_expense(jsonb),boy_central.get_household_expenses(date),
 boy_central.add_household_item(jsonb),boy_central.record_household_expense(jsonb) to authenticated;
notify pgrst,'reload schema';
