-- Run inside BEGIN/ROLLBACK against the BOY master catalog.
do $test$
declare
  actor uuid; company uuid;
  category_version text; item_version text; main_code text; base_code text;
  water_branch_code text;
  item_code text:='QA-'||gen_random_uuid();
  item_name text:='QA category scope '||gen_random_uuid();
  payload jsonb;
begin
  select company_id into strict company from boy_central.branches where code='GRILL' and active;
  select user_id into strict actor from boy_central.profiles where company_id=company and active and company_role='admin' limit 1;
  perform set_config('request.jwt.claim.sub',actor::text,true);
  execute 'set local role authenticated';
  select m.source_version,m.row_data->>'category_id' into strict category_version,main_code
  from boy_central.master_catalog_rows m join boy_central.master_catalog_sheets s on s.id=m.sheet_id
  where s.sheet_name='M_หมวดหมู่' and m.company_id=company and m.record_key='SUB-0082';
  select u.code into strict base_code from boy_central.items i join boy_central.units u on u.id=i.base_unit_id
  where i.company_id=company and i.code='ITEM-0327';
  payload:=jsonb_build_object('item_id',item_code,'ชื่อสินค้า',item_name,'category_id',main_code,
    'subcategory_id','SUB-0082','ประเภทข้อมูล','STOCK_ITEM','base_unit_id',base_code,'เปิดใช้งาน',true,
    'store_types',jsonb_build_array('grill','water'));
  begin
    perform boy_central.bulk_upsert_master_catalog_rows('M_สินค้า',jsonb_build_array(payload),'QA rollback');
    raise exception 'Scope mismatch was accepted';
  exception when check_violation then
    if sqlerrm not like '%เนื้อวัว%ร้านน้ำ%' then raise;end if;
  end;
  if exists(select 1 from boy_central.items where company_id=company and code=item_code) then
    raise exception 'Failed write left a runtime item';
  end if;
  begin
    perform boy_central.bulk_upsert_master_catalog_rows('M_สินค้า',
      jsonb_build_array(payload||jsonb_build_object('store_types','[]'::jsonb)),'QA rollback');
    raise exception 'All stores without compatible category accepted';
  exception when check_violation then
    if sqlerrm not like '%เนื้อวัว%ร้านน้ำ%' then raise;end if;
  end;
  perform boy_central.bulk_upsert_master_catalog_rows('M_สินค้า',
    jsonb_build_array(payload||jsonb_build_object('store_types',jsonb_build_array('grill','burger'))),'QA rollback');
  if (select count(*) from unnest(array['GRILL','BURGER']) b(code)
      where exists(select 1 from jsonb_array_elements(boy_central.get_daily_catalog(b.code,null)->'items') x
                   where x->>'code'=item_code))<>2 then
    raise exception 'Compatible product not selectable in both branches';
  end if;
  select m.source_version into strict item_version
  from boy_central.master_catalog_rows m join boy_central.master_catalog_sheets s on s.id=m.sheet_id
  where s.sheet_name='M_สินค้า' and m.company_id=company and m.record_key=item_code;
  begin
    perform boy_central.bulk_upsert_master_catalog_rows('M_สินค้า',jsonb_build_array(jsonb_build_object(
      'item_id',item_code,'__version',item_version,'store_types',jsonb_build_array('water'))),'QA rollback');
    raise exception 'Editing scope to an unsupported store was accepted';
  exception when check_violation then
    if sqlerrm not like '%เนื้อวัว%ร้านน้ำ%' then raise;end if;
  end;
  begin
    perform boy_central.bulk_upsert_master_catalog_rows('M_หมวดหมู่',jsonb_build_array(jsonb_build_object(
      'subcategory_id','SUB-0082','__version',category_version,'ใช้กับร้านเนื้อย่าง',false)),'QA rollback');
    raise exception 'Removing a store from its in-use category was accepted';
  exception when check_violation then
    if sqlerrm not like '%เนื้อวัว%ร้านเนื้อย่าง%หมวดอื่น%' then raise;end if;
  end;
  begin
    perform boy_central.bulk_upsert_master_catalog_rows('M_หมวดหมู่',jsonb_build_array(jsonb_build_object(
      'subcategory_id','SUB-0082','__version',category_version,'เปิดใช้งาน',false)),'QA rollback');
    raise exception 'Disabling an in-use category was accepted';
  exception when check_violation then
    if sqlerrm not like '%เนื้อวัว%หมวดอื่น%' then raise;end if;
  end;
  select m.record_key into strict water_branch_code
  from boy_central.master_catalog_rows m join boy_central.master_catalog_sheets s on s.id=m.sheet_id
  where s.sheet_name='M_สาขา' and m.company_id=company and m.row_data->>'รหัสสาขา'='TAWANA';
  begin
    perform boy_central.bulk_upsert_master_catalog_rows('M_สินค้าสาขา',jsonb_build_array(jsonb_build_object(
      'branch_item_id','QA-'||gen_random_uuid(),'branch_id',water_branch_code,'item_id',item_code,'เปิดใช้งาน',true)),'QA rollback');
    raise exception 'Independent branch assignment bypassed category scope';
  exception when check_violation then
    if sqlerrm not like '%เนื้อวัว%ร้านน้ำ%' then raise;end if;
  end;
  begin
    perform boy_central.bulk_upsert_master_catalog_rows('M_รายการค่าใช้จ่าย',jsonb_build_array(jsonb_build_object(
      'expense_item_id','QA-'||gen_random_uuid(),'ชื่อรายการค่าใช้จ่าย',item_name||' expense',
      'category_id',main_code,'subcategory_id','SUB-0082','store_types',jsonb_build_array('water'))),'QA rollback');
    raise exception 'Expense definition bypassed category scope';
  exception when check_violation then
    if sqlerrm not like '%เนื้อวัว%ร้านน้ำ%' then raise;end if;
  end;
  perform boy_central.bulk_upsert_master_catalog_rows('M_หมวดหมู่',jsonb_build_array(jsonb_build_object(
    'subcategory_id','SUB-0082','__version',category_version,'ใช้กับร้านน้ำ',true)),'QA rollback');
  -- Ordinary name/notes edits do not revalidate all legacy rows or rewrite stock.
  perform boy_central.bulk_upsert_master_catalog_rows('M_สินค้า',jsonb_build_array(jsonb_build_object(
    'item_id',item_code,'__version',item_version,'หมายเหตุ','QA notes only')),'QA rollback');
  execute 'reset role';
end $test$;
select 'Admin save rejects scope conflicts, permits valid items, and prevents removing in-use category' as result;
