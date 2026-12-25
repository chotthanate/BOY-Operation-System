alter table boy_central_private.household_items
 add column category_id uuid,
 add column subcategory_id uuid,
 add foreign key(company_id,category_id) references boy_central_private.household_categories(company_id,id),
 add foreign key(company_id,subcategory_id) references boy_central_private.household_categories(company_id,id),
 add check (subcategory_id is null or category_id is not null);

create policy rpc_only on boy_central_private.household_items
 for all to authenticated using(false) with check(false);
create index household_items_main on boy_central_private.household_items(company_id,category_id);
create index household_items_sub on boy_central_private.household_items(company_id,subcategory_id);

-- Existing name-only clients can add items but cannot erase a saved mapping.
create or replace function boy_central_private.add_household_item(payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 company uuid:=boy_central_private.household_company();
 name_ text:=trim(coalesce(payload->>'name',''));
 main_ uuid:=nullif(payload->>'category_id','')::uuid;
 sub_ uuid:=nullif(payload->>'subcategory_id','')::uuid;
 target uuid:=nullif(payload->>'id','')::uuid;
 item boy_central_private.household_items%rowtype;
begin
 if length(name_) not between 1 and 120 then raise exception 'กรุณากรอกชื่อรายการไม่เกิน 120 ตัวอักษร';end if;
 if main_ is not null and not exists(select 1 from boy_central_private.household_categories
    where company_id=company and id=main_ and parent_id is null)
 then raise exception 'กรุณาเลือกประเภทหลักของบ้าน';end if;
 if sub_ is not null and not exists(select 1 from boy_central_private.household_categories
    where company_id=company and id=sub_ and parent_id=main_)
 then raise exception 'ประเภทย่อยไม่ตรงกับประเภทหลักของบ้าน';end if;
 if target is null then
   insert into boy_central_private.household_items(company_id,name,category_id,subcategory_id)
   values(company,name_,main_,sub_) on conflict do nothing;
   select * into strict item from boy_central_private.household_items
    where company_id=company and lower(btrim(name))=lower(name_);
   if (payload ? 'category_id' or payload ? 'subcategory_id') and
      (item.category_id is distinct from main_ or item.subcategory_id is distinct from sub_)
   then raise exception 'มีชื่อนี้แล้ว กรุณาเลือกชื่อเดิมเพื่อแก้ประเภท';end if;
 else
   update boy_central_private.household_items set category_id=main_,subcategory_id=sub_
   where company_id=company and id=target and lower(btrim(name))=lower(name_) and payload ? 'category_id'
   returning * into item;
   if not found then raise exception 'ไม่พบรายการเดิม กรุณาเปิดใหม่';end if;
 end if;
 return jsonb_build_object('id',item.id,'name',item.name,'category_id',item.category_id,'subcategory_id',item.subcategory_id);
end $$;

create or replace function boy_central_private.get_household_workspace(target_date date,monthly boolean default false) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare company uuid:=boy_central_private.household_company(); start_ date; end_ date; result jsonb;
begin
 if target_date is null or not isfinite(target_date) then raise exception 'กรุณาเลือกวันที่';end if;
 start_:=case when monthly then date_trunc('month',target_date)::date else target_date end;
 end_:=case when monthly then (start_+interval '1 month')::date else start_+1 end;
 select jsonb_build_object('items',coalesce((select jsonb_agg(jsonb_build_object('id',i.id,'name',i.name,'category_id',i.category_id,'subcategory_id',i.subcategory_id) order by i.name)
   from boy_central_private.household_items i where i.company_id=company),'[]'),
  'categories',coalesce((select jsonb_agg(jsonb_build_object('id',c.id,'name',c.name,'parent_id',c.parent_id) order by c.name)
   from boy_central_private.household_categories c where c.company_id=company),'[]'),
  'entries',coalesce(jsonb_agg(to_jsonb(h)-'company_id'-'created_by' order by h.expense_date desc,h.created_at desc,h.id),'[]'),
  'total',coalesce(sum(h.amount),0))
 into result from boy_central_private.household_expense_entries h where h.company_id=company and h.expense_date>=start_ and h.expense_date<end_;
 return result;
end $$;
