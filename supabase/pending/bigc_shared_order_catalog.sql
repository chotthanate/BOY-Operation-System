-- One ordering catalog per company/group. The existing branch JSON remains a
-- projection for older read clients, receive validation and local stock policy.
create table boy_central_private.order_catalogs (
  company_id uuid not null,
  catalog_key text not null,
  menu jsonb not null check (jsonb_typeof(menu)='array'),
  default_returns jsonb not null check (jsonb_typeof(default_returns)='array'),
  primary key(company_id,catalog_key)
);
create table boy_central_private.order_catalog_branches (
  branch_id uuid primary key references boy_central.branches(id),
  company_id uuid not null,
  catalog_key text not null,
  initial_menu jsonb not null,
  initial_returns jsonb not null,
  foreign key(company_id,catalog_key) references boy_central_private.order_catalogs(company_id,catalog_key)
);
alter table boy_central_private.order_catalogs enable row level security;
alter table boy_central_private.order_catalog_branches enable row level security;
revoke all on boy_central_private.order_catalogs,boy_central_private.order_catalog_branches from public,anon,authenticated;

create function boy_central_private.order_catalog_extract(menu jsonb) returns jsonb
language sql immutable set search_path='' as $$
  select coalesce(jsonb_agg(it-array['defaultReturn','stockAtBigc','deductTawanaStock'] order by ord),'[]'::jsonb)
  from jsonb_array_elements(menu) with ordinality e(it,ord);
$$;

create function boy_central_private.order_catalog_projection(shared_menu jsonb, prior_menu jsonb, defaults jsonb) returns jsonb
language sql immutable set search_path='' as $$
  select coalesce(jsonb_agg(e.item || jsonb_build_object(
    'defaultReturn',defaults ? (e.item->>'key'),
    'stockAtBigc',coalesce(prior.item->'stockAtBigc','false'::jsonb),
    'deductTawanaStock',coalesce(prior.item->'deductTawanaStock','false'::jsonb)
  ) order by e.ord),'[]'::jsonb)
  from jsonb_array_elements(shared_menu) with ordinality e(item,ord)
  left join lateral (
    select old_row.value as item from jsonb_array_elements(prior_menu) old_row(value)
    where old_row.value->>'key'=e.item->>'key' limit 1
  ) prior on true;
$$;

-- All write entry points take this short transaction lock before any branch
-- settings row lock. Reads and financial workflows do not take this lock.
create function boy_central_private.order_catalog_lock() returns void
language sql set search_path='' as $$ select pg_advisory_xact_lock(hashtextextended('boy-order-catalog-write',0)); $$;

-- Preserve original branch rows for inspection and preserve unique product
-- keys so old order/receipt lines still resolve after the menu is unified.
do $seed$
declare c boy_central.bigc_workflow_settings%rowtype;
        s boy_central.bigc_workflow_settings%rowtype;
        merged jsonb;
begin
  perform boy_central_private.order_catalog_lock();
  for c in select w.* from boy_central.bigc_workflow_settings w
    join boy_central.branches b on b.id=w.branch_id where b.code='BIGC-CENTRAL-PATTAYA' and b.active
  loop
    select w.* into strict s from boy_central.bigc_workflow_settings w
      join boy_central.branches b on b.id=w.branch_id
      where b.code='BIGC-SOUTH-PATTAYA' and b.active and w.company_id=c.company_id;
    -- Prefer the established Central row for identical keys, but keep the
    -- South row if it is the only one with a master mapping.
    select boy_central_private.order_catalog_extract(coalesce(jsonb_agg(
      case when l.item is null then r.item || jsonb_build_object('sortOrder',jsonb_array_length(c.menu_config)+r.ord)
       when nullif(l.item->>'itemId','') is null and nullif(r.item->>'itemId','') is not null
         then r.item || jsonb_build_object('sortOrder',l.item->'sortOrder')
       else l.item end order by l.ord nulls last,r.ord),'[]'::jsonb))
    into merged
    from jsonb_array_elements(c.menu_config) with ordinality l(item,ord)
    full join jsonb_array_elements(s.menu_config) with ordinality r(item,ord)
      on l.item->>'key'=r.item->>'key';
    if exists (
      select 1 from jsonb_array_elements(merged) e group by e->>'key'
      having count(*)>1 or coalesce(e->>'key','')=''
    ) then raise exception 'invalid or duplicate source product key'; end if;
    -- Do not change an existing stock mapping or unit without review.
    if exists (
      select 1 from jsonb_array_elements(c.menu_config||s.menu_config) old_item
      join jsonb_array_elements(merged) new_item on new_item->>'key'=old_item->>'key'
      where old_item->>'stockAtBigc'='true' and
        (old_item->>'itemId',old_item->>'unit') is distinct from (new_item->>'itemId',new_item->>'unit')
    ) then raise exception 'shared menu would change an existing tracked stock mapping'; end if;
    insert into boy_central_private.order_catalogs values(c.company_id,'retail-ordering',merged,c.default_return_keys);
    insert into boy_central_private.order_catalog_branches values
      (c.branch_id,c.company_id,'retail-ordering',c.menu_config,c.default_return_keys),
      (s.branch_id,s.company_id,'retail-ordering',s.menu_config,s.default_return_keys);
    update boy_central.bigc_workflow_settings w set
      menu_config=boy_central_private.order_catalog_projection(merged,w.menu_config,w.default_return_keys),
      version=w.version+1,updated_at=now()
    where w.branch_id in (c.branch_id,s.branch_id);
  end loop;
end
$seed$;

create function boy_central_private.order_catalog_ensure_yield(member_branch uuid, company uuid, item jsonb)
returns void language plpgsql set search_path='' as $$
declare
  raw_id uuid;
  mapped_id uuid;
  previous_raw uuid;
  month_start date:=(date_trunc('month',now() at time zone 'Asia/Bangkok'))::date;
begin
  if nullif(item->>'yieldRawCode','') is null then return; end if;
  if item->>'handlingType' is distinct from 'prepared' or item->>'inputMode' is distinct from 'weight' then
    raise exception 'Usable Weight ต้องตั้งเป็นผลไม้ปอกและรับเป็นน้ำหนัก';
  end if;
  select i.id into mapped_id from boy_central.items i where i.company_id=company and i.active
    and i.code=item->>'masterItemId' and i.id::text=item->>'itemId';
  select i.id into raw_id from boy_central.items i join boy_central.categories cat on cat.id=i.category_id
    where i.company_id=company and i.active and i.code=item->>'yieldRawCode'
      and cat.company_id=company and cat.code='SUB-0001';
  if mapped_id is null or raw_id is null then raise exception 'ยังไม่ได้ผูกสินค้ากลางหรือผลไม้ดิบที่ใช้งานอยู่'; end if;

  select r.raw_item_id into previous_raw from boy_central.bigc_interbranch_cost_rules r
    where r.company_id=company and r.receiving_branch_id=member_branch and r.received_item_id=mapped_id
      and r.active and r.effective_month<=month_start order by r.effective_month desc limit 1;
  if previous_raw is not null and previous_raw<>raw_id then
    raise exception 'สินค้านี้มีผลไม้ดิบสำหรับคิดต้นทุนอยู่แล้ว กรุณาตรวจการตั้งค่าต้นทุนก่อนเปลี่ยน';
  end if;
  if previous_raw is null then
    insert into boy_central.bigc_interbranch_cost_rules(
      company_id,receiving_branch_id,received_item_id,raw_item_id,effective_month,active,counted_by_piece,note,created_by,updated_by
    ) values(company,member_branch,mapped_id,raw_id,month_start,true,false,'ผูกจากเมนูสั่งและรับของกลาง',auth.uid(),auth.uid())
    on conflict(receiving_branch_id,received_item_id,effective_month) do nothing;
    if not found then raise exception 'พบกฎต้นทุนเดือนนี้ที่ไม่ได้เปิดใช้ กรุณาตรวจการตั้งค่าต้นทุน'; end if;
  end if;
end
$$;

create function boy_central_private.order_catalog_publish() returns trigger
language plpgsql security definer set search_path='' as $$
declare member boy_central_private.order_catalog_branches%rowtype;
  shared_menu jsonb;
  previous_menu jsonb;
  other_branch record;
  fruit jsonb;
begin
  if pg_trigger_depth()>1 then return new; end if;
  select * into member from boy_central_private.order_catalog_branches where branch_id=new.branch_id and company_id=new.company_id;
  if not found then return new; end if;
  shared_menu:=boy_central_private.order_catalog_extract(new.menu_config);
  previous_menu:=boy_central_private.order_catalog_extract(old.menu_config);
  if shared_menu=previous_menu then return new; end if;
  if exists(select 1 from jsonb_array_elements(shared_menu) e group by e->>'key'
      having count(*)>1 or coalesce(e->>'key','')='') then
    raise exception 'รหัสรายการสินค้าไม่ครบหรือซ้ำ';
  end if;
  -- Stock switches are branch-local. Do not silently move another branch's
  -- stock posting to a different master item or remove a tracked entry.
  if exists (
    select 1 from boy_central_private.order_catalog_branches bm
    join boy_central.bigc_workflow_settings w on w.branch_id=bm.branch_id
    cross join lateral jsonb_array_elements(w.menu_config) o
    left join lateral (select x from jsonb_array_elements(shared_menu) x where x->>'key'=o->>'key') n on true
    where bm.company_id=member.company_id and bm.catalog_key=member.catalog_key and bm.branch_id<>new.branch_id
      and o->>'stockAtBigc'='true' and (o->>'itemId',o->>'unit') is distinct from (n.x->>'itemId',n.x->>'unit')
  ) then raise exception 'รายการนี้ใช้สต็อกอีกสาขาอยู่ กรุณาตรวจการตั้งค่าสต็อกก่อนแก้สินค้ากลาง'; end if;

  for other_branch in select bm.branch_id from boy_central_private.order_catalog_branches bm
    where bm.company_id=member.company_id and bm.catalog_key=member.catalog_key
  loop
    for fruit in select m from jsonb_array_elements(shared_menu) m
      where m->>'handlingType'='prepared' and nullif(m->>'yieldRawCode','') is not null
        and not exists(select 1 from jsonb_array_elements(previous_menu) o
          where (o->>'key',o->>'yieldRawCode',o->>'itemId')=(m->>'key',m->>'yieldRawCode',m->>'itemId'))
    loop
      perform boy_central_private.order_catalog_ensure_yield(other_branch.branch_id,member.company_id,fruit);
    end loop;
  end loop;

  update boy_central_private.order_catalogs c set menu=shared_menu
    where c.company_id=member.company_id and c.catalog_key=member.catalog_key;
  update boy_central.bigc_workflow_settings w set
    menu_config=boy_central_private.order_catalog_projection(shared_menu,w.menu_config,w.default_return_keys),
    version=w.version+1,updated_at=now(),updated_by=new.updated_by
  from boy_central_private.order_catalog_branches bm
  where bm.branch_id=w.branch_id and bm.company_id=member.company_id and bm.catalog_key=member.catalog_key
    and w.branch_id<>new.branch_id;
  return new;
end
$$;
revoke all on function boy_central_private.order_catalog_publish() from public,anon,authenticated;
create trigger bigc_publish_shared_order_catalog
after update of menu_config on boy_central.bigc_workflow_settings
for each row execute function boy_central_private.order_catalog_publish();

-- Preserve existing RPCs and branch permission checks. Full-menu writes must
-- include the read version; targeted staff changes retain their row compare.
do $guard$
declare definition text; fn text; marker text;
begin
  foreach fn in array array['save_bigc_v2_default_returns','edit_bigc_v2_product'] loop
    definition:=pg_get_functiondef(('boy_central.'||fn||'(jsonb)')::regprocedure);
    marker:='  select * into settings from boy_central.bigc_workflow_settings where branch_id=target_branch for update;';
    if position(marker in definition)=0 then raise exception 'settings writer changed: %',fn; end if;
    execute replace(definition,marker,'  perform boy_central_private.order_catalog_lock();'||chr(10)||
      case when fn='edit_bigc_v2_product' then $staff$
  if exists (select 1 from boy_central_private.order_catalog_branches my_branch
    join boy_central_private.order_catalog_branches other_branch
      on other_branch.company_id=my_branch.company_id and other_branch.catalog_key=my_branch.catalog_key
    where my_branch.branch_id=target_branch
      and not boy_central_private.has_branch_access(other_branch.branch_id,array['admin','manager','staff'])
  ) then raise exception 'การแก้สินค้ากลางต้องใช้บัญชีที่มีสิทธิ์ทุกสาขาในเมนูนี้' using errcode='42501'; end if;
$staff$ else '' end||marker);
  end loop;
  definition:=pg_get_functiondef('boy_central.save_bigc_v2_settings(jsonb)'::regprocedure);
  marker:='  if jsonb_typeof(payload->''menu_config'') is distinct from ''array'' then';
  if position(marker in definition)=0 then raise exception 'full settings writer changed'; end if;
  execute replace(definition,marker,$code$
  perform boy_central_private.order_catalog_lock();
  if exists (select 1 from boy_central_private.order_catalog_branches where branch_id=branch_id_value)
     and (select version from boy_central.bigc_workflow_settings where branch_id=branch_id_value)
        is distinct from nullif(payload->>'expected_version','')::bigint then
    raise exception 'เมนูกลางมีการเปลี่ยนแปลง กดอัปเดตข้อมูลแล้วลองใหม่';
  end if;
$code$||marker);
end
$guard$;

-- Capability is returned only after the existing context access check.
do $capability$
declare
  definition text:=pg_get_functiondef('boy_central.get_bigc_v2_context(date)'::regprocedure);
  anchor constant text:='jsonb_build_object(''server_mirror'',true)';
begin
  if position(anchor in definition)=0 then raise exception 'BigC context wrapper changed'; end if;
  execute replace(definition,anchor,$sql$jsonb_build_object('server_mirror',true,
    'shared_order_catalog',exists (
      select 1 from boy_central_private.order_catalog_branches m
      join boy_central.branches b on b.id=m.branch_id
      where b.code=boy_central_private.current_bigc_branch_code()
        and boy_central_private.has_branch_access(b.id,array['admin','manager','staff'])
    ))$sql$);
end
$capability$;

-- Future branches adopt the shared menu and default returns without inheriting
-- another branch's stock switches. Provisioning is server-side only.
create function boy_central_private.enroll_order_catalog_branch(target_branch uuid, target_catalog text)
returns void language plpgsql set search_path='' as $$
declare b boy_central.branches%rowtype; c boy_central_private.order_catalogs%rowtype;
begin
  perform boy_central_private.order_catalog_lock();
  select * into strict b from boy_central.branches where id=target_branch and active;
  select * into strict c from boy_central_private.order_catalogs where company_id=b.company_id and catalog_key=target_catalog;
  if exists(select 1 from boy_central_private.order_catalog_branches where branch_id=target_branch) then raise exception 'branch already enrolled'; end if;
  insert into boy_central.bigc_workflow_settings(branch_id,company_id,menu_config,default_return_keys,version)
    values(b.id,b.company_id,boy_central_private.order_catalog_projection(c.menu,'[]',c.default_returns),c.default_returns,1);
  insert into boy_central_private.order_catalog_branches values(b.id,b.company_id,c.catalog_key,'[]','[]');
  perform boy_central_private.order_catalog_ensure_yield(b.id,b.company_id,m) from jsonb_array_elements(c.menu) m
    where m->>'handlingType'='prepared' and nullif(m->>'yieldRawCode','') is not null;
end
$$;
revoke all on function boy_central_private.enroll_order_catalog_branch(uuid,text),
  boy_central_private.order_catalog_ensure_yield(uuid,uuid,jsonb),
  boy_central_private.order_catalog_lock(),
  boy_central_private.order_catalog_extract(jsonb),
  boy_central_private.order_catalog_projection(jsonb,jsonb,jsonb)
from public,anon,authenticated;
