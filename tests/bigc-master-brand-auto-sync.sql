-- Synthetic catalog and account only. Run after the migration with a database admin connection.
begin;
do $test$
declare
  owner_id uuid:=gen_random_uuid();
  company uuid; sheet uuid; target uuid; qa_code text:='ITEM-QA-'||gen_random_uuid()::text; row_data jsonb; changed jsonb; row_version text; linked uuid;
begin
  select company_id into strict company from boy_central.branches where code='BIGC-CENTRAL-PATTAYA';
  select id into strict sheet from boy_central.master_catalog_sheets where company_id=company and sheet_name='M_สินค้า';
  select id into strict target from boy_central.items where company_id=company and code='ITEM-MULBERRY-FROZEN-1KG';
  insert into auth.users(id, aud, role) values(owner_id,'authenticated','authenticated');
  insert into boy_central.profiles(user_id,company_id,display_name,company_role)
  values(owner_id,company,'QA rollback master link','admin') on conflict(user_id) do update set company_id=excluded.company_id,company_role='admin',active=true;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',owner_id,'role','authenticated')::text,true);
  select r.row_data into strict row_data from boy_central.master_catalog_rows r where r.sheet_id=sheet and r.record_key='ITEM-0039';
  row_data:=(row_data-'store_types'-'__version')||jsonb_build_object('item_id',qa_code,'ชื่อสินค้า','QA rollback '||qa_code,
   'ยี่ห้อ','QA rollback','stock_target_item_id','','รูปแบบสต็อก','ไม่เก็บสต็อก','เปิดใช้งาน',true,'ติดตามสต็อก',false);
  perform boy_central.bulk_upsert_master_catalog_rows('M_สินค้า',jsonb_build_array(row_data),'QA rollback');
  if not exists(select 1 from boy_central.items where company_id=company and items.code=qa_code and stock_target_item_id is null) then
    raise exception 'standalone item was not created';end if;
  select source_version into strict row_version from boy_central.master_catalog_rows where sheet_id=sheet and record_key=qa_code;
  changed:=jsonb_build_object('item_id',qa_code,'__version',row_version,'stock_target_item_id','ITEM-MULBERRY-FROZEN-1KG',
   'รูปแบบสต็อก','รวมเข้ารายการอื่น','ติดตามสต็อก',false);
  perform boy_central.bulk_upsert_master_catalog_rows('M_สินค้า',jsonb_build_array(changed),'QA rollback');
  select i.id into strict linked from boy_central.items i where i.company_id=company and i.code=qa_code and i.stock_target_item_id=target and i.active and not i.track_stock;
  if (select count(distinct b.code) from boy_central.bigc_workflow_settings s join boy_central.branches b on b.id=s.branch_id
      cross join lateral jsonb_array_elements(s.menu_config) m
      join boy_central.items i on i.company_id=b.company_id and i.code=m->>'masterItemId'
      join boy_central.items brand on brand.stock_target_item_id=coalesce(i.stock_target_item_id,i.id) and brand.id=linked
      where b.code in ('BIGC-CENTRAL-PATTAYA','BIGC-SOUTH-PATTAYA'))<>2 then raise exception 'brand missing from both BigC pools';end if;
  if exists(select 1 from boy_central.stock_movements where item_id=linked) then raise exception 'linking unexpectedly created a stock movement';end if;
  row_data:=row_data||jsonb_build_object('item_id',qa_code||'-DIRECT','ชื่อสินค้า','QA direct '||qa_code,'stock_target_item_id','ITEM-MULBERRY-FROZEN-1KG','รูปแบบสต็อก','รวมเข้ารายการอื่น');
  perform boy_central.bulk_upsert_master_catalog_rows('M_สินค้า',jsonb_build_array(row_data),'QA rollback');
  if not exists(select 1 from boy_central.items i where i.company_id=company and i.code=qa_code||'-DIRECT' and i.stock_target_item_id=target) then raise exception 'new item with target did not link';end if;
  begin
    row_data:=row_data||jsonb_build_object('item_id',qa_code||'-INVALID','ชื่อสินค้า','QA invalid '||qa_code,'base_unit_id','UNIT-002');
    perform boy_central.bulk_upsert_master_catalog_rows('M_สินค้า',jsonb_build_array(row_data),'QA rollback');
    raise exception 'invalid test unit was accepted';
  exception when raise_exception then
    if position('หน่วยฐานของยี่ห้อใหม่' in sqlerrm)=0 then raise;end if;
  end;
  if has_function_privilege('anon','boy_central_private.sync_bigc_brand_after_master_write()','execute')
    or has_function_privilege('authenticated','boy_central_private.sync_bigc_brand_after_master_write()','execute') then
    raise exception 'trigger must not be directly callable';end if;
end
$test$;
rollback;
