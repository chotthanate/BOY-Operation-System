-- Validate source links on the underlying writer, including the Central RPC.
-- Older clients remain compatible; the new client also sends the return revision.
do $migration$
declare
 def text:=pg_get_functiondef('boy_central.save_bigc_v2_workflow_before_selective_stock(jsonb)'::regprocedure);
 original text:=def;
begin
 def:=replace(def,'  insert into boy_central.bigc_workflows(', $guard$
  if nullif(payload->>'source_workflow_id','') is not null and not exists (
    select 1 from boy_central.bigc_workflows w
     where w.id=(payload->>'source_workflow_id')::uuid
       and w.branch_id=target_branch.id and w.company_id=target_branch.company_id
       and w.workflow_type='close_order'
  ) then raise exception 'ใบสั่งต้นทางไม่อยู่ในสาขานี้'; end if;

  if target_type='return' and payload ? 'expected_return_revision'
    and coalesce((select w.revision from boy_central.bigc_workflows w
      where w.branch_id=target_branch.id and w.business_date=target_date and w.workflow_type='return'),0)
        is distinct from (payload->>'expected_return_revision')::integer then
    raise exception 'สรุปยอดหรือคืนของถูกแก้จากอีกเครื่อง กรุณาอัปเดตข้อมูลก่อนบันทึก';
  end if;

  insert into boy_central.bigc_workflows($guard$);
 if def=original then raise exception 'BigC workflow guard anchor missing';end if;
 original:=def;
 def:=replace(def,'  returning id into target_id;', $guard$
  where (target_type<>'return' or not (payload ? 'expected_return_revision')
    or boy_central.bigc_workflows.revision=(payload->>'expected_return_revision')::integer)
  returning id into target_id;

  if target_id is null then
    raise exception 'สรุปยอดหรือคืนของถูกแก้จากอีกเครื่อง กรุณาอัปเดตข้อมูลก่อนบันทึก';
  end if;$guard$);
 if def=original then raise exception 'BigC revision guard anchor missing';end if;
 execute def;
end
$migration$;

-- Ordered lines also carry a slip UUID, independently of the optional
-- workflow-level link. Reject any scoped slip from another branch.
do $migration$
declare
 def text:=pg_get_functiondef('boy_central.append_bigc_v2_receive(jsonb)'::regprocedure);
 updated text;
begin
 updated:=replace(def, $anchor$    source_key := nullif(entry->>'source_line_key','');$anchor$, $guard$
    source_key := nullif(entry->>'source_line_key','');
    if source_key ~ '^[0-9a-fA-F-]{36}:' and not exists (
      select 1 from boy_central_private.bigc_order_submissions s
       where s.id=split_part(source_key,':',1)::uuid
         and s.branch_id=append_bigc_v2_receive.branch_id
      union all
      select 1 from boy_central.bigc_workflows w
       where w.id=split_part(source_key,':',1)::uuid
         and w.branch_id=append_bigc_v2_receive.branch_id and w.workflow_type='close_order'
    ) then raise exception 'ใบสั่งต้นทางไม่อยู่ในสาขานี้'; end if;$guard$);
 if updated=def then raise exception 'BigC slip guard anchor missing';end if;
 execute updated;
end
$migration$;

-- Expose save time in the already authorized branch context (no new endpoint).
do $migration$
declare
 def text:=pg_get_functiondef('boy_central.get_bigc_v2_context_before_central_queue(date)'::regprocedure);
 updated text;
begin
 updated:=replace(def,'''sheet_sync_status'',w.sheet_sync_status,', '''submitted_at'',w.submitted_at,''sheet_sync_status'',w.sheet_sync_status,');
 if updated=def then raise exception 'BigC context timestamp anchor missing';end if;
 execute updated;
end
$migration$;
