-- Applied migration version: 20261213075653.
-- Restore the two active category scopes contradicted by ready, purchasable
-- branch assignments. Use the normal audited master write (and mirror).
do $repair$
declare r record; actor uuid; original_claim text:=current_setting('request.jwt.claim.sub',true);
begin
 for r in
  select m.*,v.scope_key
  from (values ('SUB-0082','GRILL','ใช้กับร้านเนื้อย่าง'),('SUB-0021','BURGER','ใช้กับร้านเบอร์เกอร์')) v(category_code,branch_code,scope_key)
  join boy_central.master_catalog_rows m on m.record_key=v.category_code and m.active
  join boy_central.master_catalog_sheets s on s.id=m.sheet_id and s.sheet_name='M_หมวดหมู่' and s.active
  where m.row_data->>'เปิดใช้งาน'='true' and m.row_data->>v.scope_key='false'
    and exists(select 1 from boy_central.branches b
      join boy_central.branch_items bi on bi.branch_id=b.id and bi.active
      join boy_central.items i on i.id=bi.item_id and i.active and i.purchaseable
      join boy_central.master_runtime_links l on l.item_id=i.id and l.status='ready'
      where b.company_id=m.company_id and b.code=v.branch_code and b.active
        and l.source_data->>'subcategory_id'=m.record_key)
 loop
  select p.user_id into strict actor from boy_central.profiles p
  where p.company_id=r.company_id and p.active and p.company_role='admin' order by p.user_id limit 1;
  perform set_config('request.jwt.claim.sub',actor::text,true);
  perform boy_central.bulk_upsert_master_catalog_rows('M_หมวดหมู่',
    jsonb_build_array(jsonb_build_object('subcategory_id',r.record_key,'__version',r.source_version,r.scope_key,true)),
    'แก้หมวดสินค้าที่ใช้ในสาขาแต่ไม่ขึ้นในรายจ่าย');
 end loop;
 perform set_config('request.jwt.claim.sub',coalesce(original_claim,''),true);
end $repair$;

-- The canonical ribeye master already points to beef. Repair the stale
-- operational category only; keep its UUID, stock, units and history.
update boy_central.items i
set category_id=c.id,updated_at=now()
from boy_central.master_runtime_links l,boy_central.categories c,boy_central.categories old_category
where i.code='ITEM-0327' and i.name='ริบอาย' and i.active
  and l.item_id=i.id and l.company_id=i.company_id and l.status='ready'
  and l.source_data->>'subcategory_id'='SUB-0082'
  and c.company_id=i.company_id and c.category_type='item' and c.code='SUB-0082' and c.active
  and old_category.id=i.category_id and old_category.company_id=i.company_id
  and old_category.category_type='item' and old_category.code='SUB-0068';

-- Carry the canonical legacy label with the already joined ready SKU.
-- Do not add another client RPC or expose aliases from unreviewed identities.
do $patch$
declare d text:=pg_get_functiondef('boy_central.get_daily_catalog(text,text)'::regprocedure);
begin
 if strpos(d,'daily-catalog-v6-purchase-units')=0
    or strpos(d,'select c.id from boy_central.master_runtime_links l')=0
    or strpos(d,$needle$'base_unit_id',i.base_unit_id,'track_stock'$needle$)=0
 then raise exception 'Daily catalog definition changed';end if;
 d:=replace(d,'daily-catalog-v6-purchase-units','daily-catalog-v7-search');
 d:=replace(d,'select c.id from boy_central.master_runtime_links l',
   $new$select c.id,nullif(trim(l.source_data->>'ชื่อเดิม'),'') legacy_name from boy_central.master_runtime_links l$new$);
 d:=replace(d,$needle$'base_unit_id',i.base_unit_id,'track_stock'$needle$,
   $new$'legacy_name',mapped.legacy_name,'base_unit_id',i.base_unit_id,'track_stock'$new$);
 execute d;
end $patch$;
