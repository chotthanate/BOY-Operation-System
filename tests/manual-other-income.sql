-- Run inside BEGIN/ROLLBACK on a database with a seeded owner and Tawana.
do $test$
declare
 actor uuid;
 base jsonb;
 result jsonb;
 updated jsonb;
 test_day date:='2198-02-14';
begin
 select user_id into strict actor from boy_central.profiles
 where active and company_role='admin' and company_id=(select company_id from boy_central.branches where code='TAWANA')
 limit 1;
 perform set_config('request.jwt.claim.sub',actor::text,true);
 base:=jsonb_build_object('branch_code','TAWANA','date',test_day,'request_id',gen_random_uuid(),'other',200.75,'expected_revision',0);
 result:=boy_central.save_branch_manual_income(base);
 if result#>'{income,other_entries}' is distinct from 'null'::jsonb then raise exception 'legacy total shape changed';end if;
 if boy_central.save_branch_manual_income(base)->>'duplicate' is distinct from 'true' then raise exception 'legacy retry lost';end if;
 updated:=base||jsonb_build_object('request_id',gen_random_uuid(),'expected_revision',(result#>>'{income,revision}')::integer,
 'other_entries','[{"note":"ค่าบริการ","amount":125.25},{"note":"ค่าจัดส่ง","amount":75.50}]'::jsonb);
 result:=boy_central.save_branch_manual_income(updated);
 if (result#>>'{income,other}')::numeric is distinct from 200.75
    or (result#>'{income,other_entries}') is distinct from updated->'other_entries'
    or (boy_central.get_branch_finance_day('TAWANA',test_day)#>'{income,other_entries}') is distinct from updated->'other_entries'
 then raise exception 'details or total missing';end if;
 if boy_central.save_branch_manual_income(updated)->>'duplicate' is distinct from 'true' then raise exception 'new retry lost';end if;
 begin
  perform boy_central.save_branch_manual_income(jsonb_set(updated,'{other_entries,0,note}','"changed"'));
  raise exception 'different request accepted';
 exception when others then if sqlerrm not like 'รหัสคำขอซ้ำ%' then raise;end if;end;
 begin
  perform boy_central.save_branch_manual_income(updated||jsonb_build_object('request_id',gen_random_uuid(),'other',1));
  raise exception 'bad total accepted';
 exception when others then if sqlerrm not like 'ยอดรวมรายรับอื่นไม่ตรง%' then raise;end if;end;
 base:=base||jsonb_build_object('request_id',gen_random_uuid(),'expected_revision',(result#>>'{income,revision}')::integer,'cash',300);
 begin
  perform boy_central.save_branch_manual_income(base||jsonb_build_object('other',1));
  raise exception 'legacy form overwrote details';
 exception when others then if sqlerrm not like 'รายรับอื่นมีรายละเอียดแล้ว%' then raise;end if;end;
 result:=boy_central.save_branch_manual_income(base);
 if (result#>'{income,other_entries}') is distinct from updated->'other_entries' then raise exception 'legacy edit discarded notes';end if;
 result:=boy_central.save_branch_manual_income(updated||jsonb_build_object('request_id',gen_random_uuid(),
  'expected_revision',(result#>>'{income,revision}')::integer,'other',0,'other_entries','[]'::jsonb));
 if (result#>>'{income,other}')::numeric is distinct from 0 then raise exception 'line removal did not clear total';end if;
end $test$;
