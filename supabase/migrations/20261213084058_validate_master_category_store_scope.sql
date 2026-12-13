-- Applied migration version: 20261213084058.
-- Reject conflicting master writes without broadening category visibility.
-- This uses the same category options as the expense picker; no new read RPC.
create function boy_central_private.validate_master_category_store_scope()
returns trigger language plpgsql security invoker set search_path='' as $$
declare
  kind text;
  proposed jsonb:=new.row_data;
  old_data jsonb:=case when tg_op='UPDATE' then old.row_data else '{}'::jsonb end;
  main_code text:=nullif(proposed->>'category_id','');
  sub_code text:=nullif(proposed->>'subcategory_id','');
  category_code text;
  scope jsonb:=proposed->'store_types';
  old_enabled boolean:=tg_op='UPDATE' and old.active and lower(coalesce(old_data->>'เปิดใช้งาน','true')) not in('false','0','no','ไม่');
  enabled boolean:=new.active and lower(coalesce(proposed->>'เปิดใช้งาน','true')) not in('false','0','no','ไม่');
  label text;
  category_label text;
  old_main text;
  old_category text;
  excluded_label text;
  branch record;
  options jsonb;
  missing text;
  item_uuid uuid;
  expense_uuid uuid;
  scoped boolean;
  check_owner boolean;
  used_branches uuid[];
begin
  select s.sheet_name into kind from boy_central.master_catalog_sheets s where s.id=new.sheet_id and s.company_id=new.company_id;
  if kind not in ('M_สินค้า','M_รายการค่าใช้จ่าย','M_หมวดหมู่','M_สินค้าสาขา') then return new;end if;
  if not boy_central_private.is_company_admin(new.company_id) then
    raise exception 'เฉพาะแอดมินที่แก้ข้อมูลกลางได้' using errcode='42501';
  end if;

  if kind='M_หมวดหมู่' then
    -- An addition, a rename, or a pure widening cannot hide a product.
    if not old_enabled or (enabled and old_data->>'category_id' is not distinct from main_code
      and (nullif(old_data->>'ชื่อประเภทย่อย','') is null)=(nullif(proposed->>'ชื่อประเภทย่อย','') is null)
      and old.record_key is not distinct from new.record_key
      and not exists (
        select 1 from unnest(array['ใช้กับร้านน้ำ','ใช้กับร้านเนื้อย่าง','ใช้กับร้านเบอร์เกอร์']) k
        where (lower(coalesce(old_data->>k,'false')) in('true','1','yes') or not exists (
          select 1 from unnest(array['ใช้กับร้านน้ำ','ใช้กับร้านเนื้อย่าง','ใช้กับร้านเบอร์เกอร์']) x
          where lower(coalesce(old_data->>x,'false')) in('true','1','yes')
        ))
        and lower(coalesce(proposed->>k,'false')) not in('true','1','yes')
        and exists (
          select 1 from unnest(array['ใช้กับร้านน้ำ','ใช้กับร้านเนื้อย่าง','ใช้กับร้านเบอร์เกอร์']) x
          where lower(coalesce(proposed->>x,'false')) in('true','1','yes')
        )
      )
    ) then return new;end if;
    old_main:=old_data->>'category_id';
    old_category:=case when nullif(old_data->>'ชื่อประเภทย่อย','') is null then old_main else old.record_key end;
  elsif kind='M_สินค้าสาขา' then
    if not enabled or (old_enabled and proposed->>'branch_id' is not distinct from old_data->>'branch_id'
      and proposed->>'item_id' is not distinct from old_data->>'item_id') then return new;end if;
    select array_agg(b.id) into used_branches
    from boy_central.master_catalog_sheets s join boy_central.master_catalog_rows r on r.sheet_id=s.id
    join boy_central.branches b on b.company_id=s.company_id and b.code=r.row_data->>'รหัสสาขา' and b.active
    where s.company_id=new.company_id and s.sheet_name='M_สาขา' and r.record_key=proposed->>'branch_id';
    select i.name,l.source_data->>'category_id',nullif(l.source_data->>'subcategory_id','')
      into label,main_code,sub_code
    from boy_central.items i join boy_central.master_runtime_links l on l.item_id=i.id and l.status='ready'
    where i.company_id=new.company_id and i.code=proposed->>'item_id' and i.active
    order by l.updated_at desc,l.master_row_id limit 1;
    if label is null or used_branches is null then return new;end if;
  else
    if not enabled or (old_enabled and old_data->>'category_id' is not distinct from main_code
      and nullif(old_data->>'subcategory_id','') is not distinct from sub_code
      and old_data->'store_types' is not distinct from scope) then return new;end if;
    label:=coalesce(proposed->>'ชื่อสินค้า',proposed->>'ชื่อรายการค่าใช้จ่าย',new.record_key);
    scoped:=jsonb_typeof(scope)='array';
    -- Also honor independently edited branch assignments still enabled after
    -- projection. Older Excel rows may have these but no explicit store_types.
    select l.item_id,l.expense_item_id into item_uuid,expense_uuid from boy_central.master_runtime_links l
    where l.master_row_id=new.id and l.company_id=new.company_id;
    select array_agg(id) into used_branches from (
      select bi.branch_id id from boy_central.branch_items bi where bi.item_id=item_uuid and bi.active
      union select be.branch_id from boy_central.branch_expense_items be where be.expense_item_id=expense_uuid and be.active
    ) membership;
    if not coalesce(scoped,false) and used_branches is null and old_enabled then return new;end if;
  end if;

  -- Cover opposite edits arriving together (category vs product). This is a
  -- nonblocking per-company lock on affected master writes only.
  if not pg_try_advisory_xact_lock(hashtextextended('boy:master-category-scope:'||new.company_id::text,0)) then
    raise exception 'มีการแก้ไขสินค้าและหมวดหมู่พร้อมกัน กรุณากดบันทึกอีกครั้ง' using errcode='23514';
  end if;

  if kind='M_หมวดหมู่' then
    category_label:=coalesce(nullif(old_data->>'ชื่อประเภทย่อย',''),old_data->>'ชื่อประเภทหลัก',old_category);
    for branch in select b.id,b.code,
       case b.code when 'GRILL' then 'grill' when 'BURGER' then 'burger' else 'water' end store_type,
       case b.code when 'GRILL' then 'ใช้กับร้านเนื้อย่าง' when 'BURGER' then 'ใช้กับร้านเบอร์เกอร์' else 'ใช้กับร้านน้ำ' end scope_key
      from boy_central.branches b where b.company_id=new.company_id and b.active order by b.code
    loop
      -- Only scopes this definition previously supported can be lost.
      if lower(coalesce(old_data->>branch.scope_key,'false')) not in('true','1','yes') and exists(
        select 1 from unnest(array['ใช้กับร้านน้ำ','ใช้กับร้านเนื้อย่าง','ใช้กับร้านเบอร์เกอร์']) k
        where lower(coalesce(old_data->>k,'false')) in('true','1','yes')
      ) then continue;end if;
      options:=boy_central.get_expense_category_options(branch.code);
      select coalesce(m.row_data->>'ชื่อสินค้า',m.row_data->>'ชื่อรายการค่าใช้จ่าย',m.record_key) into label
      from boy_central.master_runtime_links l
      join boy_central.master_catalog_rows m on m.id=l.master_row_id and m.active
      where l.company_id=new.company_id and l.status='ready'
        and lower(coalesce(m.row_data->>'เปิดใช้งาน','true')) not in('false','0','no','ไม่')
        and coalesce(nullif(l.source_data->>'subcategory_id',''),l.source_data->>'category_id') in(old_category,old_main)
        and (m.row_data->'store_types' ? branch.store_type or m.row_data->'store_types'='[]'::jsonb
          or exists(select 1 from boy_central.branch_items bi where bi.branch_id=branch.id and bi.item_id=l.item_id and bi.active)
          or exists(select 1 from boy_central.branch_expense_items be where be.branch_id=branch.id and be.expense_item_id=l.expense_item_id and be.active))
        and not exists(select 1 from jsonb_array_elements(options) x where x->>'category_type'='item'
          and x->>'code'=coalesce(nullif(l.source_data->>'subcategory_id',''),l.source_data->>'category_id'))
      order by m.record_key limit 1;
      if label is not null then
        excluded_label:=case branch.store_type when 'grill' then 'ร้านเนื้อย่าง' when 'burger' then 'ร้านเบอร์เกอร์' else 'ร้านน้ำ' end;
        raise exception 'หมวด “%” ยังใช้กับ % เช่น “%” กรุณาย้ายรายการไปหมวดอื่นก่อนปิดหรือเอาร้านออก',category_label,excluded_label,label using errcode='23514';
      end if;
    end loop;
    return new;
  end if;

  category_code:=coalesce(sub_code,main_code);
  select c.name into category_label from boy_central.categories c
  left join boy_central.categories parent on parent.id=c.parent_id and parent.company_id=c.company_id and parent.active
  where c.company_id=new.company_id and c.category_type='item' and c.active and c.code=category_code
    and ((sub_code is null and c.parent_id is null) or (sub_code is not null and parent.code=main_code));
  if category_label is null then
    raise exception '“%”: กรุณาเลือกประเภทหลักและประเภทย่อยที่ตรงกันและเปิดใช้งาน',label using errcode='23514';
  end if;
  -- If an import omitted scope and has no memberships, the category itself
  -- determines where the legacy record appears; it is not a shared item.
  if not coalesce(scoped,false) and used_branches is null then return new;end if;
  for branch in select b.id,b.code,
     case b.code when 'GRILL' then 'grill' when 'BURGER' then 'burger' else 'water' end store_type
    from boy_central.branches b where b.company_id=new.company_id and b.active order by b.code
  loop
    check_owner:=coalesce(scoped,false) and (scope='[]'::jsonb or scope ? branch.store_type)
      or branch.id=any(used_branches);
    if not coalesce(check_owner,false) then continue;end if;
    options:=boy_central.get_expense_category_options(branch.code);
    if not exists(select 1 from jsonb_array_elements(options) x where x->>'code'=category_code and x->>'category_type'='item') then
      excluded_label:=case branch.store_type when 'grill' then 'ร้านเนื้อย่าง' when 'burger' then 'ร้านเบอร์เกอร์' else 'ร้านน้ำ' end;
      if missing is null or excluded_label<>all(string_to_array(missing,', ')) then
        missing:=concat_ws(', ',missing,excluded_label);
      end if;
    end if;
  end loop;
  if missing is not null then
    raise exception '“%”: หมวด “%” ยังไม่เปิดสำหรับ % กรุณาเลือกหมวดอื่น หรือเปิดให้ร้านนี้ในเมนูหมวดหมู่',label,category_label,missing using errcode='23514';
  end if;
  return new;
end $$;
revoke all on function boy_central_private.validate_master_category_store_scope() from public,anon,authenticated;
-- Validate after the existing category/runtime/store projections. Any error
-- rolls back the original save, projections and mirror as one transaction.
create trigger zzz_master_validate_category_store_scope
after insert or update of row_data,active on boy_central.master_catalog_rows
for each row execute function boy_central_private.validate_master_category_store_scope();
