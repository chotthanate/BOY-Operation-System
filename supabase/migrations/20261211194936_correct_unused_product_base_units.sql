-- Applied migration version: 20261211194936.
-- A wrong unit on an unused SKU can be corrected without inventing a
-- conversion. Keep the established 1:1 count-unit path for used SKUs.
create function boy_central_private.correct_unused_product_base_unit(
 payload jsonb, actor_name text, p boy_central.items, old_unit boy_central.units, new_unit boy_central.units
) returns jsonb language plpgsql security invoker set search_path='' as $$
declare result jsonb; patches jsonb; row_ boy_central.master_catalog_rows%rowtype; pair jsonb;
begin
 if not boy_central_private.is_company_admin(p.company_id) then raise exception 'เฉพาะแอดมินเท่านั้นที่เปลี่ยนหน่วยฐานได้';end if;
 if p.stock_target_item_id is not null or nullif(payload->>'stock_target_item_id','') is not null
  or exists(select 1 from boy_central.items where stock_target_item_id=p.id)
  or exists(select 1 from boy_central.transaction_lines where item_id=p.id or purchased_item_id=p.id)
  or exists(select 1 from boy_central.expense_items e join boy_central.transaction_lines t on t.expense_item_id=e.id where e.item_id=p.id)
  or exists(select 1 from boy_central.stock_movements where item_id=p.id)
  or exists(select 1 from boy_central.inventory_balances where item_id=p.id and (quantity_on_hand<>0 or inventory_value<>0 or average_unit_cost<>0))
  or exists(select 1 from boy_central.recipes where item_id=p.id)
  or exists(select 1 from boy_central.pos_modifier_recipes where item_id=p.id)
  or exists(select 1 from boy_central.pos_ingredient_mappings where item_id=p.id)
  or exists(select 1 from boy_central.pos_master_mappings where item_id=p.id)
  or exists(select 1 from boy_central.purchase_receipt_lines where item_id=p.id)
  or exists(select 1 from boy_central.stock_count_lines where item_id=p.id)
  or exists(select 1 from boy_central.stock_transfer_lines where item_id=p.id)
  or exists(select 1 from boy_central.bigc_workflow_lines where item_id=p.id)
  or exists(select 1 from boy_central.bigc_shared_stock_postings where item_id=p.id)
  or exists(select 1 from boy_central.bigc_interbranch_cost_rules where raw_item_id=p.id or received_item_id=p.id)
  or exists(select 1 from boy_central.bigc_raw_fruit_piece_weights where raw_item_id=p.id)
  or exists(select 1 from boy_central.branch_cost_allocations where raw_item_id=p.id or received_item_id=p.id)
  or exists(select 1 from boy_central.branch_items where item_id=p.id and
   (minimum_stock<>0 or reorder_point<>0 or coalesce(target_stock,0)<>0
     or (default_purchase_unit_id is not null and default_purchase_unit_id not in(old_unit.id,new_unit.id))
     or (default_issue_unit_id is not null and default_issue_unit_id not in(old_unit.id,new_unit.id))))
  or exists(select 1 from boy_central.expense_items where item_id=p.id and active and
   ((purchase_unit_id is not null and purchase_unit_id not in(old_unit.id,new_unit.id))
    or coalesce(stock_conversion_to_base,1)<>1))
  or exists(select 1 from boy_central.item_units where item_id=p.id and active
   and (unit_id not in(old_unit.id,new_unit.id) or conversion_to_base<>1))
 then raise exception 'สินค้านี้มีประวัติ สต็อก สูตร หรือหน่วยอื่นผูกอยู่ ต้องตรวจยอดและการแปลงหน่วยก่อนเปลี่ยนหน่วยฐาน';end if;
 if exists(
  select 1 from (
   select d.payload from boy_central_private.expense_entry_day_drafts d where d.company_id=p.company_id
   union all select d.payload from boy_central.expense_entry_drafts d where d.company_id=p.company_id
  ) x cross join lateral jsonb_array_elements(case when jsonb_typeof(x.payload->'lines')='array' then x.payload->'lines' else '[]'::jsonb end) l
  where nullif(l->>'unit_id','') is not null
   and (l->>'item_id'=p.id::text or exists(select 1 from boy_central.expense_items e where e.item_id=p.id and e.id::text=l->>'expense_item_id'))
 ) then raise exception 'สินค้านี้อยู่ในร่างรายจ่าย กรุณาจัดการรายการในร่างก่อนเปลี่ยนหน่วยฐาน';end if;

 update boy_central.item_units set active=false,is_base_unit=false,allow_purchase=false,allow_issue=false
 where item_id=p.id and unit_id=old_unit.id;
 insert into boy_central.item_units(company_id,item_id,unit_id,conversion_to_base,is_base_unit,allow_purchase,allow_issue,active)
 values(p.company_id,p.id,new_unit.id,1,true,true,true,true)
 on conflict(item_id,unit_id) do update set conversion_to_base=1,is_base_unit=true,allow_purchase=true,allow_issue=true,active=true;
 update boy_central.items set base_unit_id=new_unit.id where id=p.id;
 update boy_central.branch_items set
  default_purchase_unit_id=case when default_purchase_unit_id=old_unit.id then new_unit.id else default_purchase_unit_id end,
  default_issue_unit_id=case when default_issue_unit_id=old_unit.id then new_unit.id else default_issue_unit_id end
 where item_id=p.id and old_unit.id in(default_purchase_unit_id,default_issue_unit_id);
 update boy_central.expense_items set purchase_unit_id=new_unit.id where item_id=p.id and purchase_unit_id=old_unit.id;
 result:=boy_central.bulk_upsert_master_catalog_rows('M_สินค้า',jsonb_build_array(payload),
  coalesce(actor_name,'แอดมิน')||' · แก้หน่วยที่ตั้งผิด: '||old_unit.name||' → '||new_unit.name);

 patches:='[]';
 for row_ in select r.* from boy_central.master_catalog_rows r join boy_central.master_catalog_sheets s on s.id=r.sheet_id
  where r.company_id=p.company_id and r.active and s.sheet_name='M_หน่วยสินค้า' and r.row_data->>'item_id'=p.code
    and r.row_data->>'unit_id' in(old_unit.code,new_unit.code) order by r.row_number for update of r
 loop
  if row_.row_data->>'unit_id'=old_unit.code then
   pair:=jsonb_build_object('เป็นหน่วยฐาน',false,'เปิดใช้งาน',false,'ใช้หน่วยนี้ตอนซื้อ',false,'ใช้หน่วยนี้ตอนเบิก',false);
  else
   pair:=jsonb_build_object('เป็นหน่วยฐาน',true,'อัตราแปลงเป็นหน่วยฐาน',1,'เปิดใช้งาน',true,'ใช้หน่วยนี้ตอนซื้อ',true,'ใช้หน่วยนี้ตอนเบิก',true);
  end if;
  patches:=patches||jsonb_build_array(pair||jsonb_build_object('item_unit_id',row_.record_key,'__version',row_.source_version));
 end loop;
 if not exists(select 1 from boy_central.master_catalog_rows r join boy_central.master_catalog_sheets s on s.id=r.sheet_id
  where r.company_id=p.company_id and r.active and s.sheet_name='M_หน่วยสินค้า' and r.row_data->>'item_id'=p.code and r.row_data->>'unit_id'=new_unit.code) then
  patches:=patches||jsonb_build_array(jsonb_build_object('item_id',p.code,'unit_id',new_unit.code,'เป็นหน่วยฐาน',true,
    'อัตราแปลงเป็นหน่วยฐาน',1,'เปิดใช้งาน',true,'ใช้หน่วยนี้ตอนซื้อ',true,'ใช้หน่วยนี้ตอนเบิก',true));
 end if;
 perform boy_central.bulk_upsert_master_catalog_rows('M_หน่วยสินค้า',patches,actor_name);
 select jsonb_agg(jsonb_build_object('branch_item_id',r.record_key,'__version',r.source_version)||
    case when r.row_data->>'default_purchase_unit_id'=old_unit.code then jsonb_build_object('default_purchase_unit_id',new_unit.code) else '{}'::jsonb end||
    case when r.row_data->>'default_issue_unit_id'=old_unit.code then jsonb_build_object('default_issue_unit_id',new_unit.code) else '{}'::jsonb end)
 into patches from boy_central.master_catalog_rows r join boy_central.master_catalog_sheets s on s.id=r.sheet_id
 where r.company_id=p.company_id and r.active and s.sheet_name='M_สินค้าสาขา' and r.row_data->>'item_id'=p.code
   and old_unit.code in(r.row_data->>'default_purchase_unit_id',r.row_data->>'default_issue_unit_id');
 if patches is not null then perform boy_central.bulk_upsert_master_catalog_rows('M_สินค้าสาขา',patches,actor_name);end if;
 select jsonb_agg(jsonb_build_object('expense_item_id',r.record_key,'__version',r.source_version,'purchase_unit_id',new_unit.code))
 into patches from boy_central.master_catalog_rows r join boy_central.master_catalog_sheets s on s.id=r.sheet_id
 where r.company_id=p.company_id and r.active and s.sheet_name='M_รายการค่าใช้จ่าย' and r.row_data->>'item_id'=p.code
  and r.row_data->>'purchase_unit_id'=old_unit.code;
 if patches is not null then perform boy_central.bulk_upsert_master_catalog_rows('M_รายการค่าใช้จ่าย',patches,actor_name);end if;
 return result||jsonb_build_object('unitCatalog',boy_central.get_master_catalog('M_หน่วยสินค้า'));
end $$;
revoke all on function boy_central_private.correct_unused_product_base_unit(jsonb,text,boy_central.items,boy_central.units,boy_central.units) from public,anon,authenticated;

do $patch$
declare d text; old text:=$old$   raise exception 'การเปลี่ยนหน่วยนี้ต้องแปลงจำนวน ไม่ใช่แบบ 1 ต่อ 1 กรุณาใช้หน่วยซื้อและอัตราแปลงแทน';end if;$old$;
 lock_point text:=' select * into strict p from boy_central.items where id=link.item_id and company_id=s.company_id for update;';
begin
 d:=pg_get_functiondef('boy_central_private.change_master_base_unit_one_to_one(jsonb,text)'::regprocedure);
 if strpos(d,old)=0 or strpos(d,lock_point)=0 then raise exception 'Base unit guard changed';end if;
 -- A concurrent purchase-unit link already takes this sheet lock; take it
 -- before the item row lock to avoid competing with its item FK check.
 d:=replace(d,lock_point,
  ' perform 1 from boy_central.master_catalog_sheets where company_id=s.company_id and sheet_name=''M_หน่วยสินค้า'' and active for update;'||chr(10)||lock_point);
 execute replace(d,old,'   return boy_central_private.correct_unused_product_base_unit(payload,actor_name,p,old_unit,new_unit);end if;');
end $patch$;

-- Fix the reported SKU using the same validated, audited path. No guessed
-- gram-to-jar factor, no historical rewrite, and no other SKU is modified.
do $pickle$
declare p boy_central.items%rowtype;m boy_central.master_catalog_rows%rowtype; jar boy_central.units%rowtype;
begin
 select * into strict p from boy_central.items where code='ITEM-0311' and name='แตงกวาดอง เปรี้ยว';
 select r.* into strict m from boy_central.master_catalog_rows r join boy_central.master_catalog_sheets s on s.id=r.sheet_id
 where s.sheet_name='M_สินค้า' and r.company_id=p.company_id and r.record_key=p.code and r.active;
 select * into strict jar from boy_central.units where company_id=p.company_id and code='UNIT-006' and name='กระปุก' and active;
 if p.base_unit_id=jar.id then return;end if;
 if m.row_data->>'base_unit_id'<>'UNIT-021' then raise exception 'Review pickle master unit before correcting';end if;
 perform set_config('request.jwt.claim.sub',(select user_id::text from boy_central.profiles where company_id=p.company_id and active and company_role='admin' limit 1),true);
 perform boy_central.change_master_base_unit_one_to_one(
  jsonb_build_object('item_id',p.code,'__version',m.source_version,'base_unit_id',jar.code),'แก้หน่วยแตงกวาดองเปรี้ยวตามเจ้าของยืนยัน');
 -- The master already says to count this SKU, but the runtime flag disagreed.
 -- Only restore that existing intent for the reported SKU, not other products.
 if m.row_data->>'ติดตามสต็อก'='true' and nullif(m.row_data->>'stock_target_item_id','') is null then
  update boy_central.items set track_stock=true where id=p.id and not track_stock;
 end if;
 if not exists(select 1 from boy_central.items i join boy_central.item_units iu on iu.item_id=i.id
  where i.id=p.id and i.base_unit_id=jar.id and iu.unit_id=jar.id and iu.active and iu.allow_purchase and iu.is_base_unit and iu.conversion_to_base=1)
 then raise exception 'Pickle jar unit not synchronized';end if;
end $pickle$;
