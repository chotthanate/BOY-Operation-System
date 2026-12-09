-- Run in a transaction and ROLLBACK. Uses the real dual-branch staff permissions.
do $test$
declare
 actor uuid; c text; d date; p jsonb; r jsonb; sid uuid; cid uuid; amount numeric;
begin
 select user_id into strict actor from boy_central.profiles where active and employee_code='BIGC-SHARED-STAFF';
 perform set_config('request.jwt.claim.sub',actor::text,true);
 foreach d in array array[date '2198-12-09',date '2198-12-10'] loop
  foreach c in array case when d='2198-12-09'
    then array['BIGC-SOUTH-PATTAYA','BIGC-CENTRAL-PATTAYA']
    else array['BIGC-CENTRAL-PATTAYA','BIGC-SOUTH-PATTAYA'] end
  loop
   r:=boy_central.bigc_branch_request(c,'get_bigc_v2_context',jsonb_build_object('target_date',d));
   if r#>>'{branch,code}' is distinct from c or jsonb_array_length(r->'workflows')<>0 then
    raise exception 'Other branch return appeared under %',c;
   end if;
   amount:=case when c='BIGC-SOUTH-PATTAYA' then 0 else 123 end;
   p:=jsonb_build_object('workflow_type','return','business_date',d,'expected_return_revision',0,'cash_amount',amount,
    'lines',jsonb_build_array(jsonb_build_object('line_key','same-product','item_name','Scope fixture','quantity',1,'unit_name','ชิ้น')));
   r:=boy_central.bigc_branch_request(c,'save_bigc_v2_workflow',jsonb_build_object('payload',p));
   if c='BIGC-SOUTH-PATTAYA' then sid:=(r->>'workflow_id')::uuid; else cid:=(r->>'workflow_id')::uuid;end if;
  end loop;
  if sid is null or cid is null or sid=cid then raise exception 'Return documents collided';end if;
  if (select count(*) from boy_central.bigc_workflows w join boy_central.branches b on b.id=w.branch_id
      where w.business_date=d and w.revision=1 and ((w.id=sid and b.code='BIGC-SOUTH-PATTAYA' and w.cash_amount=0)
      or (w.id=cid and b.code='BIGC-CENTRAL-PATTAYA' and w.cash_amount=123)))<>2 then
   raise exception 'Branch or amount mismatch';
  end if;
 end loop;
end $test$;
