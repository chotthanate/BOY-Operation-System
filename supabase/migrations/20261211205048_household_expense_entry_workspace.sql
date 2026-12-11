-- Applied migration version: 20261211205048.
-- Use the existing isolated household ledger, not the shop transaction tables.
create table boy_central_private.household_categories (
 id uuid primary key default gen_random_uuid(), company_id uuid not null references boy_central.companies(id),
 parent_id uuid, name text not null check(length(btrim(name)) between 1 and 120),
 unique(company_id,id), foreign key(company_id,parent_id) references boy_central_private.household_categories(company_id,id)
);
create unique index household_categories_name on boy_central_private.household_categories
 (company_id,coalesce(parent_id,'00000000-0000-0000-0000-000000000000'::uuid),lower(btrim(name)));
alter table boy_central_private.household_expense_entries
 add column category_id uuid, add column subcategory_id uuid,
 add column quantity numeric(18,6), add column unit_price numeric(18,4), add column unit_name text, add column supplier_name text,
 add column revision integer not null default 0,
 add foreign key(company_id,category_id) references boy_central_private.household_categories(company_id,id),
 add foreign key(company_id,subcategory_id) references boy_central_private.household_categories(company_id,id);
create table boy_central_private.household_expense_requests(
 id uuid primary key, company_id uuid not null references boy_central.companies(id), actor_id uuid not null references auth.users(id),
 payload jsonb not null, created_at timestamptz not null default now()
);
alter table boy_central_private.household_categories enable row level security;
alter table boy_central_private.household_expense_requests enable row level security;
create policy rpc_only on boy_central_private.household_categories for all to authenticated using(false) with check(false);
create policy rpc_only on boy_central_private.household_expense_requests for all to authenticated using(false) with check(false);
revoke all on boy_central_private.household_categories,boy_central_private.household_expense_requests from public,anon,authenticated;

create function boy_central_private.get_household_workspace(target_date date,monthly boolean default false) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare company uuid:=boy_central_private.household_company(); start_ date; end_ date; result jsonb;
begin
 if target_date is null or not isfinite(target_date) then raise exception 'กรุณาเลือกวันที่';end if;
 start_:=case when monthly then date_trunc('month',target_date)::date else target_date end;
 end_:=case when monthly then (start_+interval '1 month')::date else start_+1 end;
 select jsonb_build_object('items',coalesce((select jsonb_agg(jsonb_build_object('id',i.id,'name',i.name) order by i.name)
   from boy_central_private.household_items i where i.company_id=company),'[]'),
  'categories',coalesce((select jsonb_agg(jsonb_build_object('id',c.id,'name',c.name,'parent_id',c.parent_id) order by c.name)
   from boy_central_private.household_categories c where c.company_id=company),'[]'),
  'entries',coalesce(jsonb_agg(to_jsonb(h)-'company_id'-'created_by' order by h.expense_date desc,h.created_at desc,h.id),'[]'),
  'total',coalesce(sum(h.amount),0))
 into result from boy_central_private.household_expense_entries h where h.company_id=company and h.expense_date>=start_ and h.expense_date<end_;
 return result;
end $$;

create function boy_central_private.add_household_category(payload jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare company uuid:=boy_central_private.household_company(); parent_ uuid:=nullif(payload->>'parent_id','')::uuid;
 name_ text:=trim(coalesce(payload->>'name','')); c boy_central_private.household_categories%rowtype;
begin
 if length(name_) not between 1 and 120 then raise exception 'กรอกชื่อประเภทไม่เกิน 120 ตัวอักษร';end if;
 if parent_ is not null and not exists(select 1 from boy_central_private.household_categories where company_id=company and id=parent_ and parent_id is null)
 then raise exception 'เลือกประเภทหลักของบ้านก่อน';end if;
 insert into boy_central_private.household_categories(company_id,parent_id,name) values(company,parent_,name_) on conflict do nothing;
 select * into strict c from boy_central_private.household_categories where company_id=company and parent_id is not distinct from parent_ and lower(btrim(name))=lower(name_);
 return jsonb_build_object('id',c.id,'name',c.name,'parent_id',c.parent_id);
end $$;

create function boy_central_private.write_household_workspace(payload jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare company uuid:=boy_central_private.household_company(); actor uuid:=auth.uid();
 request_ uuid:=nullif(payload->>'request_id','')::uuid; day_ date:=nullif(payload->>'expense_date','')::date;
 edit_ uuid:=nullif(payload->>'edit_id','')::uuid; old boy_central_private.household_expense_requests%rowtype;
 r jsonb; rid uuid; category_ uuid; sub_ uuid; item_ uuid; amount_ numeric; quantity_ numeric; price_ numeric;
 unit_ text; supplier_ text; rev integer; name_ text; note_ text; method_ text; count_ integer;
begin
 if request_ is null or day_ is null or not isfinite(day_) or jsonb_typeof(payload->'lines') is distinct from 'array'
 then raise exception 'เลือกวันที่และกรอกรายการ';end if;
 count_:=jsonb_array_length(payload->'lines');
 if count_ not between 1 and 100 or pg_column_size(payload)>200000 or (edit_ is not null and count_<>1)
 then raise exception 'บันทึกได้ครั้งละไม่เกิน 100 รายการ';end if;
 insert into boy_central_private.household_expense_requests values(request_,company,actor,payload,now()) on conflict do nothing;
 if not found then
  select * into strict old from boy_central_private.household_expense_requests where id=request_ and company_id=company;
  if old.actor_id<>actor or old.payload is distinct from payload then raise exception 'รหัสคำขอเดิมแต่ข้อมูลไม่ตรง';end if;
  return jsonb_build_object('status','success','count',count_,'duplicate',true);
 end if;
 for r in select value from jsonb_array_elements(payload->'lines') loop
  category_:=nullif(r->>'category_id','')::uuid;sub_:=nullif(r->>'subcategory_id','')::uuid;
  item_:=nullif(r->>'item_id','')::uuid;amount_:=nullif(r->>'amount','')::numeric;
  quantity_:=nullif(r->>'quantity','')::numeric;price_:=nullif(r->>'unit_price','')::numeric;
  unit_:=nullif(trim(r->>'unit_name'),'');supplier_:=nullif(trim(r->>'supplier_name'),'');
  name_:=trim(coalesce(r->>'description',''));note_:=nullif(trim(r->>'note'),'');method_:=r->>'payment_method';
  if (category_ is not null and not exists(select 1 from boy_central_private.household_categories where company_id=company and id=category_ and parent_id is null))
    or (sub_ is not null and not exists(select 1 from boy_central_private.household_categories where company_id=company and id=sub_ and parent_id=category_))
  then raise exception 'ประเภทหลักและประเภทย่อยต้องเป็นรายการของบ้านและตรงกัน';end if;
  if item_ is not null and not exists(select 1 from boy_central_private.household_items where id=item_ and company_id=company)
  then raise exception 'ไม่พบรายการในข้อมูลค่าใช้จ่ายบ้าน';end if;
  if length(name_) not between 1 and 250 or amount_ is null or not(amount_ between .01 and 999999999999.99) or scale(amount_)>2
    or method_ is null or method_ not in ('cash','transfer','credit_card') or length(note_)>500
  then raise exception 'ตรวจชื่อ ยอดเงิน และช่องทางชำระ';end if;
  if length(unit_)>60 or length(supplier_)>200 or (quantity_ is not null and (not(quantity_ between .000001 and 999999999999.999999) or scale(quantity_)>6))
     or (price_ is not null and (not(price_ between 0 and 999999999999.9999) or scale(price_)>4))
  then raise exception 'ตรวจจำนวน ราคาต่อหน่วย หน่วยซื้อ และผู้ขาย';end if;
  if edit_ is not null then
   update boy_central_private.household_expense_entries h set expense_date=day_,item_id=item_,description=name_,amount=amount_,payment_method=method_,
     note=note_,category_id=category_,subcategory_id=sub_,quantity=quantity_,unit_price=price_,unit_name=unit_,supplier_name=supplier_,revision=h.revision+1
   where h.id=edit_ and h.company_id=company and h.revision=(payload->>'expected_revision')::integer returning h.revision into rev;
   if not found then raise exception 'รายการถูกแก้ไขจากอีกเครื่อง กรุณาโหลดใหม่';end if;
  else
   rid:=gen_random_uuid();
   insert into boy_central_private.household_expense_entries(id,company_id,created_by,expense_date,item_id,description,amount,payment_method,
    note,category_id,subcategory_id,quantity,unit_price,unit_name,supplier_name)
   values(rid,company,actor,day_,item_,name_,amount_,method_,note_,category_,sub_,quantity_,price_,unit_,supplier_);
  end if;
 end loop;
 return jsonb_build_object('status','success','count',count_);
end $$;

create function boy_central.get_household_workspace(target_date date,monthly boolean default false) returns jsonb
language sql stable security invoker set search_path='' as $$select boy_central_private.get_household_workspace(target_date,monthly)$$;
create function boy_central.add_household_category(payload jsonb) returns jsonb
language sql security invoker set search_path='' as $$select boy_central_private.add_household_category(payload)$$;
create function boy_central.write_household_workspace(payload jsonb) returns jsonb
language sql security invoker set search_path='' as $$select boy_central_private.write_household_workspace(payload)$$;
revoke all on function boy_central_private.get_household_workspace(date,boolean),boy_central_private.add_household_category(jsonb),
 boy_central_private.write_household_workspace(jsonb),boy_central.get_household_workspace(date,boolean),
 boy_central.add_household_category(jsonb),boy_central.write_household_workspace(jsonb) from public,anon;
grant execute on function boy_central_private.get_household_workspace(date,boolean),boy_central_private.add_household_category(jsonb),
 boy_central_private.write_household_workspace(jsonb),boy_central.get_household_workspace(date,boolean),
 boy_central.add_household_category(jsonb),boy_central.write_household_workspace(jsonb) to authenticated;
notify pgrst,'reload schema';
