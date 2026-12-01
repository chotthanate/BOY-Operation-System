-- A South return from the staff/legacy screen must not reset the revenue
-- recorded by the full screen. Use the existing workflow upsert row lock.
do $migration$
declare
  definition text := pg_get_functiondef('boy_central.save_bigc_v2_workflow_before_selective_stock(jsonb)'::regprocedure);
  old_auth constant text := $old$  target_date:=coalesce(nullif(payload->>'business_date','')::date,current_date);$old$;
  new_auth constant text := $new$  if target_branch.code='BIGC-SOUTH-PATTAYA' and target_type='return'
    and payload->'write_return_revenue'='true'::jsonb
    and not boy_central_private.has_branch_access(target_branch.id,array['admin','manager']) then
    raise exception 'เฉพาะผู้จัดการหรือแอดมินที่แก้ยอดขายได้' using errcode='42501';
  end if;

  target_date:=coalesce(nullif(payload->>'business_date','')::date,current_date);$new$;
  old_update constant text := $old$    cash_amount=excluded.cash_amount,transfer_amount=excluded.transfer_amount,
    thai_chuay_thai_amount=excluded.thai_chuay_thai_amount,$old$;
  keep_condition constant text := $cond$target_branch.code='BIGC-SOUTH-PATTAYA' and target_type='return'
      and payload->'write_return_revenue' is distinct from 'true'::jsonb
      and excluded.cash_amount=0 and excluded.transfer_amount=0 and excluded.thai_chuay_thai_amount=0$cond$;
begin
  if position(old_auth in definition)=0 or position(old_update in definition)=0 then
    raise exception 'BigC return writer changed; inspect before applying';
  end if;
  execute replace(replace(definition,old_auth,new_auth),old_update,format($new$
    cash_amount=case when %s then boy_central.bigc_workflows.cash_amount else excluded.cash_amount end,
    transfer_amount=case when %s then boy_central.bigc_workflows.transfer_amount else excluded.transfer_amount end,
    thai_chuay_thai_amount=case when %s then boy_central.bigc_workflows.thai_chuay_thai_amount else excluded.thai_chuay_thai_amount end,$new$,
    keep_condition,keep_condition,keep_condition));
end
$migration$;
