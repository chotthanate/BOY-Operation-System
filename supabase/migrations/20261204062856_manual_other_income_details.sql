-- NULL distinguishes existing aggregate-only closes from itemized closes.
alter table boy_central.financial_closes
 add column other_entries jsonb,
 add constraint financial_closes_other_entries_array
 check (other_entries is null or (source_type='manual' and jsonb_typeof(other_entries)='array'));

-- Legacy writers must not change a total behind the itemized form's back.
create function boy_central_private.protect_itemized_other_income() returns trigger
language plpgsql set search_path='' as $$
begin
 if old.other_entries is not null and new.other_entries is not distinct from old.other_entries
    and new.other is distinct from old.other then
  raise exception 'รายรับอื่นมีรายละเอียดแล้ว กรุณาใช้หน้าบันทึกรายรับล่าสุด';
 end if;
 return new;
end $$;
revoke all on function boy_central_private.protect_itemized_other_income() from public,anon,authenticated;
create trigger protect_itemized_other_income
 before update of other on boy_central.financial_closes
 for each row execute function boy_central_private.protect_itemized_other_income();

-- Reuse the existing branch/role checks, lock, request receipts and mirror flow.
CREATE OR REPLACE FUNCTION boy_central_private.save_branch_manual_income(payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare b boy_central.branches%rowtype;c boy_central.financial_closes%rowtype;r boy_central.finance_entry_requests%rowtype;
 day date:=(payload->>'date')::date;request uuid:=(payload->>'request_id')::uuid;v_cash numeric;v_transfer numeric;v_government numeric;v_other numeric;fp text;result jsonb;
 entries jsonb; entry jsonb; entry_amount numeric; entry_note text; entry_total numeric:=0;
begin
 b:=boy_central_private.finance_entry_branch(payload->>'branch_code');
 if (select mode from boy_central.branch_revenue_policies where branch_id=b.id) is distinct from 'manual' then raise exception 'สาขานี้ใช้รายรับจาก POS';end if;
 if b.code='TAWANA' and not boy_central_private.has_branch_access(b.id,array['admin','manager']) then raise exception 'เฉพาะเจ้าของหรือผู้จัดการที่บันทึกรายรับทาวน่า';end if;
 if day is null or request is null then raise exception 'เลือกวันที่';end if;
 v_cash:=coalesce((payload->>'cash')::numeric,0);v_transfer:=coalesce((payload->>'transfer')::numeric,0);v_government:=coalesce((payload->>'government')::numeric,0);v_other:=coalesce((payload->>'other')::numeric,0);
 if least(v_cash,v_transfer,v_government,v_other)<0 then raise exception 'รายรับต้องไม่ติดลบ';end if;
 v_cash:=round(v_cash,2);v_transfer:=round(v_transfer,2);v_government:=round(v_government,2);v_other:=round(v_other,2);
 -- An absent field identifies an old client (including a pending retry).
 if payload ? 'other_entries' then
  if jsonb_typeof(payload->'other_entries') is distinct from 'array' then raise exception 'รายการรายรับอื่นไม่ถูกต้อง';end if;
  if jsonb_array_length(payload->'other_entries')>100 then raise exception 'เพิ่มรายรับอื่นได้ไม่เกิน 100 รายการ';end if;
  entries:='[]'::jsonb;
  for entry in select value from jsonb_array_elements(payload->'other_entries') loop
   if jsonb_typeof(entry) is distinct from 'object' or jsonb_typeof(entry->'amount') is distinct from 'number'
     or jsonb_typeof(entry->'note') is distinct from 'string' then raise exception 'รายการรายรับอื่นไม่ถูกต้อง';end if;
   entry_amount:=(entry->>'amount')::numeric;
   entry_note:=btrim(entry->>'note');
   if entry_amount<=0 or entry_amount<>round(entry_amount,2) then raise exception 'จำนวนเงินรายรับอื่นไม่ถูกต้อง';end if;
   if char_length(entry_note)>300 then raise exception 'หมายเหตุรายรับอื่นยาวเกิน 300 ตัวอักษร';end if;
   entry_total:=entry_total+entry_amount;
   entries:=entries||jsonb_build_array(jsonb_build_object('amount',round(entry_amount,2),'note',entry_note));
  end loop;
  if entry_total<>v_other then raise exception 'ยอดรวมรายรับอื่นไม่ตรงกับรายการ';end if;
 end if;
 if entries is null then
  fp:=md5(jsonb_build_array(day,v_cash,v_transfer,v_government,v_other)::text);
 else
  fp:=md5(jsonb_build_array(day,v_cash,v_transfer,v_government,v_other,entries)::text);
 end if;
 perform pg_advisory_xact_lock(hashtextextended('daily:'||b.id||':'||day,0));
 select * into r from boy_central.finance_entry_requests where request_id=request;
 if r.request_id is not null then
  if r.branch_id<>b.id or r.kind<>'income' or r.fingerprint<>fp then raise exception 'รหัสคำขอซ้ำแต่ข้อมูลต่างกัน';end if;
  return r.result||jsonb_build_object('duplicate',true);
 end if;
 select * into c from boy_central.financial_closes where branch_id=b.id and business_date=day and source_type='manual' and source_key=day::text for update;
 if coalesce(c.revision,0)<>coalesce((payload->>'expected_revision')::integer,0) then raise exception 'รายรับถูกแก้จากอีกเครื่อง กรุณาโหลดใหม่ก่อนแก้ไข';end if;
 -- Keep itemized rows safe when a browser still has the old form cached.
 if not (payload ? 'other_entries') and c.other_entries is not null then
  if v_other<>c.other then raise exception 'รายรับอื่นมีรายละเอียดแล้ว กรุณารีเฟรชหน้าแล้วแก้ไขอีกครั้ง';end if;
  entries:=c.other_entries;
 end if;
 if entries='[]'::jsonb then entries:=null;end if;
 if c.id is null then
  insert into boy_central.financial_closes(company_id,branch_id,business_date,source_type,source_key,cash,transfer,government,other,other_entries,fingerprint)
   values(b.company_id,b.id,day,'manual',day::text,v_cash,v_transfer,v_government,v_other,entries,fp) returning * into c;
 elsif c.fingerprint<>fp then
  update boy_central.financial_closes set cash=v_cash,transfer=v_transfer,
   government=v_government,other=v_other,other_entries=entries,fingerprint=fp,revision=revision+1,updated_at=now() where id=c.id returning * into c;
 end if;
 result:=jsonb_build_object('status','Success','income',to_jsonb(c),'mirror_pending',true);
 insert into boy_central.finance_entry_requests values(request,b.company_id,b.id,day,'income',fp,result,auth.uid(),now());
 return result;
end $function$;
