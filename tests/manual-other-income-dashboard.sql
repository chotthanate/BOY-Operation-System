-- Run inside BEGIN/ROLLBACK with an authorized admin profile.
do $test$
declare
 actor uuid; branch text; result jsonb; row jsonb; d date:='2198-03-14';
begin
 select user_id into strict actor from boy_central.profiles where active and company_role='admin' limit 1;
 perform set_config('request.jwt.claim.sub',actor::text,true);
 foreach branch in array array['TAWANA','BIGC-CENTRAL-PATTAYA'] loop
   perform boy_central.save_branch_manual_income(jsonb_build_object('branch_code',branch,'date',d,'request_id',gen_random_uuid(),
    'expected_revision',0,'cash',100,'transfer',20,'other',30.75,'other_entries',
    '[{"note":"A","amount":10.25},{"note":"B","amount":20.50}]'::jsonb));
   result:=boy_central.get_branch_dashboard(branch,d,d+1);
   select x into row from jsonb_array_elements(result->'daily') x where x->>'date'=d::text;
   if (row->>'revenue')::numeric is distinct from 150.75 or (result#>>'{totals,revenue}')::numeric is distinct from 150.75 then
     raise exception 'branch dashboard wrong for %',branch;
   end if;
   select x into row from jsonb_array_elements(result->'payments') x where x->>'method'='other';
   if (row->>'amount')::numeric is distinct from 30.75 then raise exception 'payment total wrong for %',branch;end if;
   select x into row from jsonb_array_elements(boy_central.get_dashboard_daily(d)->'branches') x where x->>'code'=branch;
   if (row->>'income')::numeric is distinct from 150.75 or (row->>'other')::numeric is distinct from 30.75 then raise exception 'daily dashboard wrong for %',branch;end if;
 end loop;
end $test$;
