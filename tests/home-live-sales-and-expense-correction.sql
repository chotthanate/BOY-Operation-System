-- Always run in a transaction and ROLLBACK.
do $test$
declare actor uuid; b boy_central.branches%rowtype; category uuid; day_ date:=(now() at time zone 'Asia/Bangkok')::date;
 result jsonb; txn uuid; line_ uuid; req jsonb; orig numeric; source_b boy_central.branches%rowtype;
 supplier_name text:='QA supplier '||gen_random_uuid();
begin
 select * into strict b from boy_central.branches where code='TAWANA';
 select user_id into strict actor from boy_central.profiles where company_id=b.company_id and company_role='admin' and active limit 1;
 select id into category from boy_central.categories where company_id=b.company_id and category_type='item' and parent_id is null and active limit 1;
 perform set_config('request.jwt.claim.sub',actor::text,true);
 perform boy_central.bulk_upsert_master_catalog_rows('M_ผู้ขาย',jsonb_build_array(
  jsonb_build_object('ชื่อผู้ขาย',supplier_name,'เปิดใช้งาน',true,'โทรศัพท์','0123456789')),'QA');
 if not exists(select 1 from jsonb_array_elements(boy_central.get_daily_catalog(b.code,null)->'suppliers') s
  where s->>'name'=supplier_name) then raise exception 'Master supplier not visible to expense entry';end if;
 select * into strict source_b from boy_central.branches where company_id=b.company_id and code='BIGC-CENTRAL-PATTAYA';
 update boy_central.bigc_workflows set status='draft' where branch_id=source_b.id and business_date=day_ and workflow_type='return' and status='submitted';
 insert into boy_central.gpos_dashboard_snapshots(branch_code,business_date,net_sales,order_count)
 values(source_b.code,day_,8765,51) on conflict(branch_code,business_date) do update set net_sales=8765;
 if not exists(select 1 from boy_central_private.operation_home_live_sales(b.company_id,source_b.id,source_b.code,'manual',day_,'awaiting_manual')
   where amount=8765 and source='gpos') then raise exception 'Live GPOS preview failed';end if;
 if exists(select 1 from boy_central_private.operation_home_live_sales(b.company_id,source_b.id,source_b.code,'manual',day_,'recorded'))
 then raise exception 'Recorded revenue must not double with GPOS';end if;
 result:=public.get_operation_home();
 if jsonb_array_length(result->'branches')<>5 then raise exception 'Home branch scope changed';end if;
 result:=boy_central.record_finance_expenses(jsonb_build_object('branch_code',b.code,'date','2098-04-04','draft_scope','day','request_id',gen_random_uuid(),
  'expected_revision',boy_central.get_finance_entry_workspace(b.code,'2098-04-04')->'revision','lines',jsonb_build_array(
  jsonb_build_object('description','Test old name','category_id',category,'line_total',100,'custom_expense',true,'payment_method','reimbursement_pending'),
  jsonb_build_object('description','Test keep original','category_id',category,'line_total',50,'custom_expense',true,'payment_method','reimbursement_pending'))));
 txn:=(result#>>'{transaction_ids,0}')::uuid;
 select id,line_total into strict line_,orig from boy_central.transaction_lines where transaction_id=txn and description='Test old name';
 req:=jsonb_build_object('line_id',line_,'request_id',gen_random_uuid(),'description','Corrected name','reason','Test receipt correction',
  'amount',125,'expected_amount',orig,'expected_description','Test old name');
 if boy_central.correct_expense_line(req)->>'status' is distinct from 'success' then raise exception 'Correction failed';end if;
 if boy_central.correct_expense_line(req)->>'status' is distinct from 'success'
  or (select total_amount from boy_central.transactions where id=txn)<>175
  or (select amount from boy_central.payments where transaction_id=txn)<>175
  or not exists(select 1 from boy_central.transaction_lines where transaction_id=txn and description='Test keep original' and line_total=50)
  or (select count(*) from boy_central.audit_log where action='correct_expense_line' and entity_id=line_::text)<>1
 then raise exception 'Correction affected another line, receipt total or replay';end if;
 update boy_central.payments set status='paid' where transaction_id=txn;
 begin
  perform boy_central.correct_expense_line(req||jsonb_build_object('request_id',gen_random_uuid(),'expected_amount',125,'expected_description','Corrected name','amount',999));
  raise exception 'Settled reimbursement overwritten';
 exception when others then if sqlerrm not like 'ยอดบิลนี้ต้องใช้%' then raise;end if;end;
end $test$;
select 'Live home, shared supplier, audited correction, exact retry and paid reimbursement lock passed' as result;
