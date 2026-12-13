-- Applied production migration: 20261213233711.
-- Manual offsets use the existing audit ledger and lock the same charge rows
-- as reimbursement checkout. They never change shop/household payments.
create function boy_central_private.clear_personal_card_balance(payload jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  company uuid:=boy_central_private.personal_card_company();actor uuid:=auth.uid();
  rid uuid:=(payload->>'request_id')::uuid;charge uuid:=(payload->>'charge_id')::uuid;
  amount_ numeric:=(payload->>'amount')::numeric;
  expected numeric:=(payload->>'expected_remaining')::numeric;
  note_ text:=btrim(coalesce(payload->>'note',''));
  prior boy_central_private.personal_card_settlements%rowtype;
  current_balance numeric;canonical jsonb;result_ jsonb;
begin
  if rid is null or charge is null or amount_ is null or expected is null
    or amount_::text in ('NaN','Infinity','-Infinity') or expected::text in ('NaN','Infinity','-Infinity')
    or amount_<=0 or amount_>expected or expected>=1000000000000 or scale(amount_)>2 or scale(expected)>2
    or length(note_)>250 then raise exception 'ตรวจยอดที่จะตัดและยอดคงเหลือ';end if;
  canonical:=jsonb_build_object('mode','manual','charge_id',charge,'amount',amount_,'expected_remaining',expected,'note',note_);
  perform pg_advisory_xact_lock(hashtextextended('personal-card-settle:'||rid,0));
  select s.* into prior from boy_central_private.personal_card_settlements s where s.id=rid;
  if found then
    if (prior.company_id,prior.claimant_id,prior.request) is distinct from (company,actor,canonical)
    then raise exception 'รหัสรายการซ้ำแต่ข้อมูลไม่ตรง';end if;
    return prior.result||jsonb_build_object('duplicate',true);
  end if;
  select c.remaining into current_balance from boy_central_private.personal_card_charges c
    where c.id=charge and c.company_id=company and c.claimant_id=actor for update;
  if not found then raise exception 'ไม่พบรายการของบัญชีนี้' using errcode='42501';end if;
  if current_balance is distinct from expected then raise exception 'ยอดคงเหลือเปลี่ยนแล้ว กรุณาตรวจใหม่';end if;
  update boy_central_private.personal_card_charges set remaining=current_balance-amount_
    where id=charge and company_id=company and claimant_id=actor;
  result_:=jsonb_build_object('status','success','offset',amount_,'remaining',current_balance-amount_,
    'allocations',jsonb_build_array(jsonb_build_object('charge_id',charge,'amount',amount_)));
  insert into boy_central_private.personal_card_settlements(id,company_id,claimant_id,request,result)
    values(rid,company,actor,canonical,result_);
  return result_;
end $$;

create function boy_central_private.list_personal_card_clear_history() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare company uuid:=boy_central_private.personal_card_company();actor uuid:=auth.uid();
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object('cleared_at',s.created_at,'amount',s.result->'offset',
      'kind',case when s.request->>'mode'='manual' then 'manual' else 'reimbursement' end,
      'note',s.request->>'note','lines',(
        select coalesce(jsonb_agg(jsonb_build_object('description',c.description,
          'purchase_date',c.purchase_date,'amount',a.value->'amount') order by a.ordinality),'[]'::jsonb)
        from jsonb_array_elements(s.result->'allocations') with ordinality a(value,ordinality)
        join boy_central_private.personal_card_charges c
          on c.id=(a.value->>'charge_id')::uuid and c.company_id=company and c.claimant_id=actor
      )) order by s.created_at desc,s.id desc)
    from (select p.id,p.created_at,p.request,p.result from boy_central_private.personal_card_settlements p
      where p.company_id=company and p.claimant_id=actor order by p.created_at desc,p.id desc limit 100) s
  ),'[]'::jsonb);
end $$;

create function boy_central.clear_personal_card_balance(payload jsonb) returns jsonb
language sql security invoker set search_path='' as $$select boy_central_private.clear_personal_card_balance(payload)$$;
create function boy_central.list_personal_card_clear_history() returns jsonb
language sql stable security invoker set search_path='' as $$select boy_central_private.list_personal_card_clear_history()$$;
revoke all on function boy_central_private.clear_personal_card_balance(jsonb),
  boy_central_private.list_personal_card_clear_history(),boy_central.clear_personal_card_balance(jsonb),
  boy_central.list_personal_card_clear_history() from public,anon;
grant execute on function boy_central_private.clear_personal_card_balance(jsonb),
  boy_central_private.list_personal_card_clear_history(),boy_central.clear_personal_card_balance(jsonb),
  boy_central.list_personal_card_clear_history() to authenticated;
notify pgrst,'reload schema';
