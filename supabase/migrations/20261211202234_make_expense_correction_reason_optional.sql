-- Applied migration version: 20261211202234.
-- Keep existing authorization, concurrency and audit behavior. Only the
-- explanation is optional; the actor and before/after values are still kept.
do $patch$
declare d text:=pg_get_functiondef('boy_central_private.correct_expense_line(jsonb)'::regprocedure);
 required text:='length(reason_) not between 1 and 250';
begin
 if strpos(d,required)=0 then raise exception 'Expense correction validation changed';end if;
 d:=replace(d,required,'length(reason_)>250');
 d:=replace(d,'ตรวจชื่อ ยอดรวม และเหตุผลที่แก้ไข','ตรวจชื่อและยอดรวม (เหตุผลถ้าระบุไม่เกิน 250 ตัวอักษร)');
 d:=replace(d,'''reason'',reason_,''request''','''reason'',nullif(reason_,''''),''request''');
 execute d;
end $patch$;
