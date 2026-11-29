-- Project new catalog brand links to the inventory model read by both BigC branches.
-- Allow the first brand on an existing BigC menu item; never create movements here.
create or replace function boy_central_private.sync_bigc_brand_after_master_write()
returns trigger
language plpgsql security definer set search_path = ''
as $function$
declare
  source_code text := nullif(btrim(new.row_data->>'stock_target_item_id'),'');
  child boy_central.items%rowtype;
  parent boy_central.items%rowtype;
  has_peers boolean;
  matches_peer_unit boolean;
begin
  if source_code is null or not new.active
     or lower(coalesce(new.row_data->>'เปิดใช้งาน','true')) in ('false','0','no','ไม่')
     or new.row_data->>'รูปแบบสต็อก' is distinct from 'รวมเข้ารายการอื่น'
     or not exists (select 1 from boy_central.master_catalog_sheets s
                    where s.id=new.sheet_id and s.company_id=new.company_id and s.sheet_name='M_สินค้า') then
    return new;
  end if;
  select i.* into parent from boy_central.items i
  where i.company_id=new.company_id and i.code=source_code and i.active and i.stock_target_item_id is null
    and exists (
      select 1 from boy_central.bigc_workflow_settings s
      join boy_central.branches b on b.id=s.branch_id and b.company_id=s.company_id
      cross join lateral jsonb_array_elements(s.menu_config) m
      where s.company_id=i.company_id and b.active and b.code in ('BIGC-CENTRAL-PATTAYA','BIGC-SOUTH-PATTAYA')
        and (m->>'active') is distinct from 'false'
        and (m->>'masterItemId'=i.code or m->>'itemId'=i.id::text or exists (
          select 1 from boy_central.items peer where peer.company_id=i.company_id and peer.stock_target_item_id=i.id
            and (peer.code=m->>'masterItemId' or peer.id::text=m->>'itemId')
        ))
    );
  if parent.id is null then return new; end if;
  -- Company-wide master catalog scopes already require admin on the write RPC.
  -- No grant to app, anonymous, or staff roles is added here.
  if auth.uid() is null then return new; end if;
  if not boy_central_private.is_company_admin(new.company_id) then
    raise exception 'เฉพาะแอดมินที่เชื่อมยี่ห้อเข้ากับกลุ่มสต็อก BigC ได้' using errcode='42501';
  end if;
  select i.* into child from boy_central.master_runtime_links l
  join boy_central.items i on i.id=l.item_id and i.company_id=l.company_id and i.active
  where l.master_row_id=new.id and l.company_id=new.company_id and l.status='ready'
    and i.code=new.record_key for update of i;
  if child.id is null or child.stock_target_item_id=parent.id then return new; end if;
  if child.id=parent.id or child.stock_target_item_id is not null
    or exists(select 1 from boy_central.items i where i.stock_target_item_id=child.id) then
    raise exception 'ย้ายรายการที่อยู่ในกลุ่มสต็อกเดิมไม่ได้ กรุณาตรวจกลุ่มสต็อกก่อน';
  end if;
  select count(*)>0, coalesce(bool_or(peer.base_unit_id=child.base_unit_id),false)
    into has_peers,matches_peer_unit from boy_central.items peer
    where peer.company_id=new.company_id and peer.stock_target_item_id=parent.id and peer.active;
  if (has_peers and not matches_peer_unit)
    or (not has_peers and child.base_unit_id is distinct from parent.base_unit_id) then
    raise exception 'หน่วยฐานของยี่ห้อใหม่ต้องตรงกับสินค้าหลักหรือยี่ห้อในกลุ่ม BigC';
  end if;
  if exists(select 1 from boy_central.inventory_balances b where b.item_id=child.id and b.quantity_on_hand<>0)
    or exists(select 1 from boy_central.transaction_lines l where l.item_id=child.id)
    or exists(select 1 from boy_central.stock_movements m where m.item_id=child.id)
    or exists(select 1 from boy_central.bigc_workflow_lines l where l.item_id=child.id)
    or exists(select 1 from boy_central.recipes r where r.item_id=child.id)
    or exists(select 1 from boy_central.pos_modifier_recipes r where r.item_id=child.id) then
    raise exception 'สินค้านี้มีประวัติหรือยอดสต็อกแล้ว กรุณาตรวจสอบก่อนรวมเข้ากลุ่ม BigC';
  end if;
  update boy_central.items
    set stock_target_item_id=parent.id,track_stock=false
    where id=child.id and company_id=new.company_id;
  return new;
end;
$function$;
revoke all on function boy_central_private.sync_bigc_brand_after_master_write() from public,anon,authenticated;

-- Weighed receipts record one brand with the measured weight, not a second
-- quantity field. Keep the persisted-history exception and count validation.
do $migration$
declare
  definition text := pg_get_functiondef('boy_central.save_bigc_v2_workflow_before_selective_stock(jsonb)'::regprocedure);
  before_clause constant text := $old$or allocation_quantity<>trunc(allocation_quantity) then$old$;
  after_clause constant text := $new$or (line->>'input_mode' is distinct from 'weight'
            and allocation_quantity<>trunc(allocation_quantity)) then$new$;
begin
  if position(before_clause in definition)=0 then
    raise exception 'BigC brand validator changed; inspect before applying';
  end if;
  execute replace(definition,before_clause,after_clause);
end
$migration$;
