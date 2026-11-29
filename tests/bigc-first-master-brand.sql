-- Run as an administrative SQL connection; all synthetic rows are rolled back.
begin;
do $test$
declare
  owner_id uuid := gen_random_uuid();
  company uuid;
  sheet uuid;
  target record;
  branch_code text;
  receipt_date date := '2099-11-29';
  old_key text;
  new_key text;
  brand_code text;
  brand_id uuid;
  brand_row jsonb;
  receipt jsonb;
  payload jsonb;
  totals record;
begin
  select company_id into strict company from boy_central.branches where code='BIGC-CENTRAL-PATTAYA';
  select id into strict sheet from boy_central.master_catalog_sheets where company_id=company and sheet_name='M_สินค้า';
  if exists(select 1 from boy_central.bigc_workflows where company_id=company and business_date=receipt_date) then
    raise exception 'test day already in use';
  end if;
  insert into auth.users(id,aud,role) values(owner_id,'authenticated','authenticated');
  insert into boy_central.profiles(user_id,company_id,display_name,company_role)
    values(owner_id,company,'QA rollback first BigC brand','admin')
    on conflict(user_id) do update set company_id=excluded.company_id,company_role='admin',active=true;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',owner_id,'role','authenticated')::text,true);

  for target in
    select i.id,i.code,r.row_data,
      case i.code when 'ITEM-0010' then 'weight' else 'quantity' end mode,
      case i.code when 'ITEM-0010' then 'กก.' else 'ถุง' end unit,
      case i.code when 'ITEM-0010' then 1.75 else 2 end amount
    from boy_central.items i
    join boy_central.master_catalog_rows r on r.sheet_id=sheet and r.record_key=i.code
    where i.company_id=company and i.code in ('ITEM-0042','ITEM-0010')
  loop
    if exists(select 1 from boy_central.items where stock_target_item_id=target.id and active) then
      raise exception 'fixture parent already has a brand: %',target.code;
    end if;
    old_key:='receipt-'||gen_random_uuid()::text;
    new_key:='receipt-'||gen_random_uuid()::text;
    receipt:=jsonb_build_object('line_key',old_key,'item_id',target.id,'master_item_id',target.code,
      'item_name','QA rollback first brand','unit_name',target.unit,'input_mode',target.mode,'quantity',target.amount);
    payload:=jsonb_build_object('workflow_type','receive','business_date',receipt_date,'lines',jsonb_build_array(receipt));
    foreach branch_code in array array['BIGC-CENTRAL-PATTAYA','BIGC-SOUTH-PATTAYA'] loop
      perform boy_central.bigc_branch_request(branch_code,'append_bigc_v2_receive',jsonb_build_object('payload',payload));
    end loop;

    brand_code:='ITEM-QA-FIRST-'||gen_random_uuid()::text;
    brand_row:=(target.row_data-'store_types'-'__version')||jsonb_build_object(
      'item_id',brand_code,'ชื่อสินค้า','QA first brand '||brand_code,'ยี่ห้อ','QA first',
      'stock_target_item_id',target.code,'รูปแบบสต็อก','รวมเข้ารายการอื่น','เปิดใช้งาน',true,'ติดตามสต็อก',false);
    perform boy_central.bulk_upsert_master_catalog_rows('M_สินค้า',jsonb_build_array(brand_row),'QA rollback first brand');
    select i.id into strict brand_id from boy_central.items i
     where i.company_id=company and i.code=brand_code and i.stock_target_item_id=target.id and i.active and not i.track_stock;
    if exists(select 1 from boy_central.stock_movements where item_id=brand_id) then
      raise exception 'linking created a stock movement';
    end if;

    receipt:=jsonb_set(receipt,'{line_key}',to_jsonb(new_key));
    foreach branch_code in array array['BIGC-CENTRAL-PATTAYA','BIGC-SOUTH-PATTAYA'] loop
      begin
        perform boy_central.bigc_branch_request(branch_code,'append_bigc_v2_receive',
          jsonb_build_object('payload',jsonb_set(payload,'{lines}',jsonb_build_array(receipt))));
        raise exception 'brandless new receipt was accepted';
      exception when raise_exception then
        if position('กรุณาเลือกยี่ห้อที่รับจริง' in sqlerrm)=0 then raise; end if;
      end;
      if target.mode='quantity' then
        begin
          perform boy_central.bigc_branch_request(branch_code,'append_bigc_v2_receive',
            jsonb_build_object('payload',jsonb_set(payload,'{lines}',jsonb_build_array(receipt||jsonb_build_object(
              'quantity',1.75,'brand_allocations',jsonb_build_array(jsonb_build_object('item_id',brand_id,'quantity',1.75)))))));
          raise exception 'fractional count was accepted';
        exception when raise_exception then
          if position('จำนวนแต่ละยี่ห้อต้องเป็นจำนวนเต็มหน่วย' in sqlerrm)=0 then raise; end if;
        end;
      end if;
      perform boy_central.bigc_branch_request(branch_code,'append_bigc_v2_receive',
        jsonb_build_object('payload',jsonb_set(payload,'{lines}',jsonb_build_array(receipt||jsonb_build_object(
          'brand_allocations',jsonb_build_array(jsonb_build_object('item_id',brand_id,'quantity',target.amount)))))));
    end loop;
    select count(*) filter(where l.line_key=old_key and l.brand_allocations='[]'::jsonb and l.quantity=target.amount) old_count,
      count(*) filter(where l.line_key=new_key and l.brand_allocations->0->>'item_id'=brand_id::text and l.quantity=target.amount) new_count
      into totals from boy_central.bigc_workflows w join boy_central.bigc_workflow_lines l on l.workflow_id=w.id
      where w.company_id=company and w.business_date=receipt_date and w.workflow_type='receive';
    if totals.old_count<>2 or totals.new_count<>2 then
      raise exception 'expected unchanged historical receipts and first-brand receipts in both branches: %',target.mode;
    end if;
  end loop;
end
$test$;
rollback;
select 'PASS: first brands and historical receipts in both BigC branches, counts and fractional weights' as verification;
