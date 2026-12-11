-- Applied migration version: 20261211193341.
-- Reuse the master-catalog writes (IDs, audit, runtime sync). Adding a purchase
-- unit does not edit the default unit, existing conversions, drafts or stock.
create function boy_central.add_expense_purchase_unit(payload jsonb) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare
 b boy_central.branches%rowtype;
 item boy_central.items%rowtype;
 u boy_central.units%rowtype;
 prior boy_central.item_units%rowtype;
 linked boy_central.master_catalog_rows%rowtype;
 unit_name text:=nullif(regexp_replace(btrim(payload->>'unit_name'),'[[:space:]]+',' ','g'),'');
 requested_unit uuid:=nullif(payload->>'unit_id','')::uuid;
 rate numeric:=nullif(payload->>'conversion','')::numeric;
 patch jsonb;
begin
 select * into b from boy_central.branches where code=payload->>'branch_code' and active;
 if auth.uid() is null or b.id is null
    or not boy_central_private.is_company_admin(b.company_id)
    or not boy_central_private.has_branch_access(b.id,null) then
  raise exception 'ไม่มีสิทธิ์เพิ่มหน่วยซื้อในสาขานี้' using errcode='42501';
 end if;
 if rate is null or not(rate between 0.000001 and 999999999999.999999) or rate<>round(rate,6) then
  raise exception 'ระบุอัตราแปลงมากกว่า 0 ไม่เกิน 6 ตำแหน่งทศนิยม';
 end if;
 if (requested_unit is null)=(unit_name is null) or length(unit_name)>60 then
  raise exception 'เลือกหน่วยหรือกรอกชื่อหน่วยใหม่ไม่เกิน 60 ตัวอักษร';
 end if;

 if requested_unit is null then
  -- Match the locks used by the normal master editor before checking names.
  perform 1 from boy_central.master_catalog_sheets where company_id=b.company_id and sheet_name='M_หน่วย' and active for update;
  select * into u from boy_central.units where company_id=b.company_id
    and lower(regexp_replace(btrim(name),'[[:space:]]+',' ','g'))=lower(unit_name)
  order by (name=unit_name) desc,active desc,id limit 1;
  if u.id is not null then
   if not u.active or u.name<>unit_name then
    raise exception 'ชื่อหน่วยนี้มีอยู่แล้ว ให้เลือกหน่วยเดิมหรือตรวจในข้อมูลกลาง';
   end if;
  else
   perform boy_central.bulk_upsert_master_catalog_rows('M_หน่วย',jsonb_build_array(jsonb_build_object(
    'ชื่อหน่วย',unit_name,'ประเภทหน่วย','จำนวน','เปิดใช้งาน',true)),'เพิ่มหน่วยจากหน้ารายจ่าย');
   select * into u from boy_central.units where company_id=b.company_id and name=unit_name and active;
  end if;
 else
  select * into u from boy_central.units where company_id=b.company_id and id=requested_unit and active;
 end if;
 if u.id is null then raise exception 'ไม่พบหน่วยที่เปิดใช้งาน';end if;

 perform 1 from boy_central.master_catalog_sheets where company_id=b.company_id and sheet_name='M_หน่วยสินค้า' and active for update;
 select * into item from boy_central.items
 where id=(payload->>'item_id')::uuid and company_id=b.company_id and active
   and (item_type not in ('EXPENSE_ITEM','SERVICE') or track_stock or stock_target_item_id is not null);
 if item.id is null or not exists(
  select 1 from boy_central.master_runtime_links l join boy_central.master_catalog_rows r on r.id=l.master_row_id
  join boy_central.master_catalog_sheets s on s.id=r.sheet_id and s.sheet_name='M_สินค้า'
  where l.company_id=b.company_id and l.item_id=item.id and l.status='ready' and r.active and r.record_key=item.code
 ) then raise exception 'สินค้านี้ยังไม่ได้เชื่อมข้อมูลกลางสำหรับตั้งหน่วยซื้อ';end if;
 if item.base_unit_id is null or item.base_unit_id is distinct from nullif(payload->>'base_unit_id','')::uuid then
  raise exception 'หน่วยฐานเปลี่ยนแล้ว กรุณาโหลดหน้าใหม่ก่อนเพิ่มหน่วย';
 end if;
 if item.base_unit_id=u.id and rate<>1 then raise exception 'อัตราแปลงของหน่วยฐานต้องเท่ากับ 1';end if;
 select * into prior from boy_central.item_units where item_id=item.id and unit_id=u.id and company_id=b.company_id;
 if prior.id is not null and prior.conversion_to_base<>rate then
  raise exception 'หน่วยนี้มีอัตราแปลงอยู่แล้ว (%) ให้ใช้อัตราเดิมหรือตรวจในข้อมูลกลาง',prior.conversion_to_base;
 end if;
 if not coalesce(prior.allow_purchase and prior.active,false) then
  select r.* into linked from boy_central.master_catalog_rows r join boy_central.master_catalog_sheets s on s.id=r.sheet_id
  where r.company_id=b.company_id and s.sheet_name='M_หน่วยสินค้า' and r.active
    and r.row_data->>'item_id'=item.code and r.row_data->>'unit_id'=u.code
  order by r.row_number limit 1 for update of r;
  patch:=jsonb_build_object('item_id',item.code,'unit_id',u.code,'อัตราแปลงเป็นหน่วยฐาน',rate,
   'เป็นหน่วยฐาน',item.base_unit_id=u.id,'ใช้หน่วยนี้ตอนซื้อ',true,
   'ใช้หน่วยนี้ตอนเบิก',coalesce(prior.allow_issue,false),'เปิดใช้งาน',true);
  if linked.id is not null then
   patch:=patch||jsonb_build_object('item_unit_id',linked.record_key,'__version',linked.source_version);
  end if;
  perform boy_central.bulk_upsert_master_catalog_rows('M_หน่วยสินค้า',jsonb_build_array(patch),'เพิ่มหน่วยจากหน้ารายจ่าย');
  if not exists(select 1 from boy_central.item_units where item_id=item.id and unit_id=u.id and active and allow_purchase and conversion_to_base=rate) then
   raise exception 'เพิ่มหน่วยในข้อมูลกลางไม่สำเร็จ ยังไม่ได้เปลี่ยนหน่วยซื้อ';
  end if;
 end if;
 return jsonb_build_object('id',u.id,'name',u.name,'item_id',item.id,'conversion',rate,'purchase',true);
end $$;
revoke all on function boy_central.add_expense_purchase_unit(jsonb) from public,anon;
grant execute on function boy_central.add_expense_purchase_unit(jsonb) to authenticated;

-- The legacy purchase mapping remains the default; a specifically chosen
-- alternative uses the same trusted SKU-to-stock resolver as a direct item.
do $patch$
declare d text; start_at text:='        resolved_conversion:=coalesce(expense_row.stock_conversion_to_base,1);';
 stop_at text:=$line$        resolved_line:=resolved_line||jsonb_build_object('item_id',stock_item.id,'unit_id',resolved_unit_id,'conversion_to_base',resolved_conversion);$line$;
begin
 d:=pg_get_functiondef('boy_central.record_expense_v3(jsonb)'::regprocedure);
 if strpos(d,start_at)=0 or strpos(d,stop_at)=0 then raise exception 'Mapped purchase conversion block changed';end if;
 d:=replace(d,start_at,$new$        if payload->>'source_system'='boy_expense_entry'
          and nullif(line->>'unit_id','') is not null and (line->>'unit_id')::uuid is distinct from resolved_unit_id then
          if not exists(select 1 from boy_central.item_units iu where iu.item_id=source_item.id
            and iu.unit_id=(line->>'unit_id')::uuid and iu.active and iu.allow_purchase) then
            raise exception 'เลือกหน่วยซื้อที่ตั้งค่าไว้: %',source_item.name;
          end if;
          resolved_line:=boy_central_private.resolve_direct_purchase_line(line||jsonb_build_object('item_id',source_item.id),actor_company);
        else
$new$||start_at);
 execute replace(d,stop_at,stop_at||chr(10)||'        end if;');
end $patch$;

do $patch$
declare d text; marker text:=$field$  'purchased_item_id',coalesce(i.id,e.item_id),$field$;
begin
 d:=pg_get_functiondef('boy_central.get_daily_catalog(text,text)'::regprocedure);
 if strpos(d,marker)=0 or strpos(d,'daily-catalog-v5-purchases')=0 then raise exception 'Purchase catalog changed';end if;
 d:=replace(d,marker,marker||chr(10)||$field$  'purchase_base_unit_id',source.base_unit_id,$field$);
 d:=replace(d,'    e.purchase_unit_id,','    case when e.affects_stock then coalesce(e.purchase_unit_id,source.base_unit_id) else e.purchase_unit_id end,');
 d:=replace(d,'daily-catalog-v5-purchases','daily-catalog-v6-purchase-units');
 execute replace(d,'(select max(updated_at) from boy_central.item_units where company_id=b.company_id),',
  '(select max(updated_at) from boy_central.item_units where company_id=b.company_id),(select max(updated_at) from boy_central.units where company_id=b.company_id),');
end $patch$;
notify pgrst,'reload schema';
