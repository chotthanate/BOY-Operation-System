-- Run in BEGIN/ROLLBACK, after the BigC workflow integrity migration.
do $test$
declare
  owner_id uuid; staff_id uuid; central_id uuid; south_id uuid; slip uuid:=gen_random_uuid(); south_slip uuid:=gen_random_uuid();
  result jsonb; order_id uuid; other_order uuid; p jsonb; received jsonb;
  day date:=((now() at time zone 'Asia/Bangkok')::date
   + case when extract(hour from now() at time zone 'Asia/Bangkok')<6 then 0 else 1 end);
  test_date date:='2198-02-15';
begin
  select id into strict central_id from boy_central.branches where code='BIGC-CENTRAL-PATTAYA';
  select id into strict south_id from boy_central.branches where code='BIGC-SOUTH-PATTAYA';
  select user_id into strict owner_id from boy_central.profiles where active and company_role='admin' limit 1;
  select p.user_id into strict staff_id from boy_central.profiles p
   join boy_central.user_branch_roles r on r.user_id=p.user_id
   where p.active and r.active and r.branch_id=central_id and p.company_role='staff' limit 1;
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  p:=jsonb_build_object('workflow_type','close_order','business_date','2198-02-14','submission_id',slip,
    'lines','[{"line_key":"qa-bigc-workflow","item_name":"Scope fixture","quantity":2,"unit_name":"ชิ้น","input_mode":"quantity"}]'::jsonb);
  result:=boy_central.append_bigc_v2_order(p);
  order_id:=(result->>'workflow_id')::uuid;
  result:=boy_central.bigc_branch_request('BIGC-SOUTH-PATTAYA','get_bigc_v2_receive_order_rounds',jsonb_build_object('target_date',day));
  if exists(select 1 from jsonb_array_elements(result) x where x->>'id'=slip::text) then raise exception 'Central order leaked into South';end if;
  result:=boy_central.bigc_branch_request('BIGC-SOUTH-PATTAYA','append_bigc_v2_order',jsonb_build_object('payload',
    p||jsonb_build_object('submission_id',south_slip)));
  other_order:=(result->>'workflow_id')::uuid;
  received:=jsonb_build_object('workflow_type','receive','business_date',test_date,'source_workflow_id',other_order,'lines',
    jsonb_build_array(jsonb_build_object('line_key','receipt-'||gen_random_uuid(),'source_line_key',slip||':qa-bigc-workflow','item_name','Scope fixture','quantity',2)));
  begin
    perform boy_central.append_bigc_v2_receive(received);
    raise exception 'Central receipt accepted South order';
  exception when others then if sqlerrm not like 'ใบสั่งต้นทาง%' then raise;end if;end;
  received:=received||jsonb_build_object('source_workflow_id',order_id);
  begin
    perform boy_central.append_bigc_v2_receive(jsonb_set(received,'{lines,0,source_line_key}',to_jsonb(south_slip||':qa-bigc-workflow')));
    raise exception 'Central receipt accepted South order line';
  exception when others then if sqlerrm not like 'ใบสั่งต้นทาง%' then raise;end if;end;
  result:=boy_central.append_bigc_v2_receive(received);
  if not exists(select 1 from boy_central.bigc_workflows where id=(result->>'workflow_id')::uuid and branch_id=central_id) then raise exception 'Central receipt missing';end if;
  if boy_central.append_bigc_v2_receive(received)->>'duplicate' is distinct from 'true' then raise exception 'duplicate receipt posted';end if;
  if jsonb_array_length(boy_central.bigc_branch_request('BIGC-SOUTH-PATTAYA','get_bigc_v2_receive_history',jsonb_build_object('target_date',test_date)))<>0 then raise exception 'Central receipt leaked into South';end if;
  p:=jsonb_build_object('workflow_type','return','business_date',test_date,'expected_return_revision',0,'cash_amount',100,'lines','[]'::jsonb);
  perform boy_central.save_bigc_v2_workflow(p);
  begin
    perform boy_central.save_bigc_v2_workflow(p||jsonb_build_object('cash_amount',999));
    raise exception 'stale return replaced a saved total';
  exception when others then if sqlerrm not like 'สรุปยอดหรือคืนของถูกแก้%' then raise;end if;end;
  perform boy_central.save_bigc_v2_workflow(p||jsonb_build_object('expected_return_revision',1,'cash_amount',120));
  if (boy_central.get_branch_dashboard('BIGC-CENTRAL-PATTAYA',test_date,test_date)#>>'{totals,revenue}')::numeric is distinct from 120 then raise exception 'return revision duplicated revenue';end if;
  perform set_config('request.jwt.claim.sub',staff_id::text,true);
  result:=boy_central.get_bigc_v2_receive_order_rounds(day);
  if not exists(select 1 from jsonb_array_elements(result) x where x->>'id'=slip::text) then raise exception 'another user cannot see placed order';end if;
end $test$;
