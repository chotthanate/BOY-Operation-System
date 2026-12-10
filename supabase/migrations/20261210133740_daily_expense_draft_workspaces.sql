-- Applied production migration: 20261210133740.
set local lock_timeout='3s';

-- Keep the existing branch draft and in-flight request IDs intact. A dated
-- legacy draft remains the authoritative slot for its day until it is cleared.
create table boy_central_private.expense_entry_day_drafts (
 branch_id uuid not null references boy_central.branches(id),
 business_date date not null,
 company_id uuid not null references boy_central.companies(id),
 revision integer not null default 0,
 payload jsonb not null default '{}',
 updated_by uuid references auth.users(id),
 updated_at timestamptz not null default now(),
 primary key(branch_id,business_date),
 check(pg_column_size(payload)<240000)
);
alter table boy_central_private.expense_entry_day_drafts enable row level security;
revoke all on boy_central_private.expense_entry_day_drafts from public,anon,authenticated;

create function boy_central_private.finance_day_uses_legacy(target_branch uuid,target_day date)
returns boolean language sql stable set search_path='' as $$
 select exists(select 1 from boy_central.expense_entry_drafts d where d.branch_id=target_branch and d.payload->>'date'=target_day::text)
 and not exists(select 1 from boy_central_private.expense_entry_day_drafts d where d.branch_id=target_branch and d.business_date=target_day)
$$;
revoke all on function boy_central_private.finance_day_uses_legacy(uuid,date) from public,anon,authenticated;

-- Match the form's partial-entry rule; blank cards are not outstanding work.
create function boy_central_private.finance_expense_draft_count(data_ jsonb)
returns bigint language sql immutable set search_path='' as $$
 select count(*) from jsonb_array_elements(case when jsonb_typeof(data_->'lines')='array'
  then data_->'lines' else '[]'::jsonb end) l(row_)
 where exists(select 1 from unnest(array['description','quantity','line_total','supplier_name','note',
  'item_id','expense_item_id','category_id','subcategory_id','unit_id','project_name','investment_category']) f(key)
  where l.row_->>f.key ~ '[^[:space:]]')
  or l.row_->'is_investment'='true'::jsonb
  or coalesce(l.row_->>'payment_method','') not in ('','cash')
  or coalesce(l.row_->>'receiving_mode','') not in ('','immediate')
$$;
revoke all on function boy_central_private.finance_expense_draft_count(jsonb) from public,anon,authenticated;

create function boy_central_private.get_finance_entry_workspace(branch_code text,target_date date)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare b boy_central.branches%rowtype; day_ date:=target_date; data_ jsonb; rev integer; dates jsonb;
begin
 b:=boy_central_private.finance_entry_branch(branch_code);
 if day_ is null then
  select coalesce(jsonb_agg(s.draft_day order by s.last_change desc,s.draft_day desc),'[]') into dates from (
   select draft_day,max(changed) last_change from (
    select business_date as draft_day,updated_at changed from boy_central_private.expense_entry_day_drafts
      where branch_id=b.id and boy_central_private.finance_expense_draft_count(payload)>0
    union all
    select (payload->>'date')::date,updated_at from boy_central.expense_entry_drafts
      where branch_id=b.id and payload->>'date' ~ '^\d{4}-\d{2}-\d{2}$'
        and boy_central_private.finance_expense_draft_count(payload)>0
   ) candidates group by draft_day
  ) s;
  day_:=(dates->>0)::date;
 end if;
 if boy_central_private.finance_day_uses_legacy(b.id,day_) then
  select revision,payload into rev,data_ from boy_central.expense_entry_drafts where branch_id=b.id;
 else
  select revision,payload into rev,data_ from boy_central_private.expense_entry_day_drafts
    where branch_id=b.id and business_date=day_;
 end if;
 return jsonb_build_object('branch_id',b.id,'revision',coalesce(rev,0),'data',coalesce(data_,'{}'),
  'selected_date',day_,'draft_dates',dates,
  'revenue_mode',(select mode from boy_central.branch_revenue_policies where branch_id=b.id),
  'can_record_income',b.code<>'TAWANA' or boy_central_private.has_branch_access(b.id,array['admin','manager']));
end $$;

create function boy_central_private.get_finance_entry_sync_version(branch_code text,target_date date)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare b boy_central.branches%rowtype; rev integer;
begin
 b:=boy_central_private.finance_entry_branch(branch_code);
 if boy_central_private.finance_day_uses_legacy(b.id,target_date) then
  select revision into rev from boy_central.expense_entry_drafts where branch_id=b.id;
 else
  select revision into rev from boy_central_private.expense_entry_day_drafts where branch_id=b.id and business_date=target_date;
 end if;
 return jsonb_build_object('revision',coalesce(rev,0));
end $$;

create function boy_central_private.save_finance_entry_day_draft(payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare b boy_central.branches%rowtype; d boy_central_private.expense_entry_day_drafts%rowtype;
 day_ date:=(payload->>'target_date')::date; data_ jsonb:=payload->'data';
begin
 b:=boy_central_private.finance_entry_branch(payload->>'branch_code');
 if day_ is null or (data_->>'date') is distinct from day_::text
   or jsonb_typeof(data_->'lines') is distinct from 'array' or pg_column_size(data_)>230000 then
   raise exception 'ตรวจวันที่และขนาดร่างรายจ่าย';
 end if;
 perform pg_advisory_xact_lock(hashtextextended('entry:'||b.id,0));
 if boy_central_private.finance_day_uses_legacy(b.id,day_) then
  return boy_central_private.save_finance_entry_draft(payload-'target_date');
 end if;
 insert into boy_central_private.expense_entry_day_drafts(branch_id,business_date,company_id)
  values(b.id,day_,b.company_id) on conflict do nothing;
 select * into d from boy_central_private.expense_entry_day_drafts where branch_id=b.id and business_date=day_ for update;
 if d.revision<>coalesce((payload->>'expected_revision')::integer,0) then raise exception 'ร่างถูกแก้จากอีกเครื่อง กรุณาตรวจเทียบก่อนส่ง';end if;
 if d.payload is not distinct from data_ then return jsonb_build_object('revision',d.revision);end if;
 update boy_central_private.expense_entry_day_drafts set payload=data_,revision=revision+1,updated_by=auth.uid(),updated_at=now()
  where branch_id=b.id and business_date=day_ returning * into d;
 return jsonb_build_object('revision',d.revision);
end $$;

-- Reuse the existing authorized, atomic expense/stock writer. Only its draft
-- revision check and cleanup change; old requests keep their original path.
do $patch$
declare d text; start_at integer; stop_at integer; old_clear text;
begin
 d:=pg_get_functiondef('boy_central_private.record_finance_expenses(jsonb)'::regprocedure);
 if strpos(d,'request uuid:=')=0 then raise exception 'Unexpected expense writer declaration';end if;
 d:=replace(d,'request uuid:=','day_draft boolean:=false; checked_revision integer; new_revision integer; request uuid:=');
 start_at:=strpos(d,' insert into boy_central.expense_entry_drafts');
 stop_at:=strpos(d,' for group_ in');
 if start_at=0 or stop_at<=start_at then raise exception 'Unexpected expense writer revision block';end if;
 d:=overlay(d placing $new$
 day_draft:=coalesce(payload->>'draft_scope'='day',false)
   and not boy_central_private.finance_day_uses_legacy(b.id,day);
 if day_draft then
  insert into boy_central_private.expense_entry_day_drafts(branch_id,business_date,company_id)
   values(b.id,day,b.company_id) on conflict do nothing;
  select revision into checked_revision from boy_central_private.expense_entry_day_drafts
   where branch_id=b.id and business_date=day for update;
 else
  insert into boy_central.expense_entry_drafts(branch_id,company_id) values(b.id,b.company_id) on conflict do nothing;
  select revision into checked_revision from boy_central.expense_entry_drafts where branch_id=b.id for update;
 end if;
 if checked_revision<>coalesce((payload->>'expected_revision')::integer,0) then raise exception 'ร่างถูกแก้จากอีกเครื่อง กรุณาตรวจเทียบก่อนส่ง';end if;
$new$ from start_at for stop_at-start_at);
 old_clear:='update boy_central.expense_entry_drafts set payload=''{}'',revision=revision+1,updated_by=auth.uid(),updated_at=now() where branch_id=b.id returning * into d;';
 if strpos(d,old_clear)=0 or strpos(d,'''draft_revision'',d.revision')=0 then raise exception 'Unexpected expense writer completion';end if;
 d:=replace(d,old_clear,$new$
 if day_draft then
  update boy_central_private.expense_entry_day_drafts set payload='{}',revision=revision+1,updated_by=auth.uid(),updated_at=now()
   where branch_id=b.id and business_date=day returning revision into new_revision;
 elsif payload->>'draft_scope'='day' then
  -- Preserve the date-specific revision for the next write to this date.
  update boy_central.expense_entry_drafts set payload='{}',revision=revision+1,updated_by=auth.uid(),updated_at=now()
   where branch_id=b.id returning revision into new_revision;
  insert into boy_central_private.expense_entry_day_drafts(branch_id,business_date,company_id,revision,updated_by)
   values(b.id,day,b.company_id,new_revision,auth.uid());
 else
  update boy_central.expense_entry_drafts set payload='{}',revision=revision+1,updated_by=auth.uid(),updated_at=now()
   where branch_id=b.id returning revision into new_revision;
 end if;$new$);
 execute replace(d,'''draft_revision'',d.revision','''draft_revision'',new_revision');
end $patch$;

-- Homepage keeps its existing single draft reminder per branch, choosing
-- the newest nonempty draft without exposing its contents.
do $home$
declare d text; first_at integer; last_at integer;
begin
 d:=pg_get_functiondef('boy_central_private.get_operation_home()'::regprocedure);
 first_at:=strpos(d,'select dr.payload->>''date'' as posting_date,');
 last_at:=strpos(d,') draft on true');
 if first_at=0 or last_at<=first_at then raise exception 'Unexpected home draft summary';end if;
 execute overlay(d placing $new$select c.payload->>'date' as posting_date, n.line_count
      from (
       select payload,updated_at from boy_central.expense_entry_drafts
        where branch_id=d.id and company_id=actor_company and d.can_enter_expenses
       union all
       select payload,updated_at from boy_central_private.expense_entry_day_drafts
        where branch_id=d.id and company_id=actor_company and d.can_enter_expenses and payload<>'{}'
      ) c cross join lateral (select boy_central_private.finance_expense_draft_count(c.payload) as line_count) n
      where n.line_count>0
      order by c.updated_at desc limit 1
    $new$ from first_at for last_at-first_at);
end $home$;

create function boy_central.get_finance_entry_workspace(branch_code text,target_date date)
returns jsonb language sql stable set search_path='' as $$
 select boy_central_private.get_finance_entry_workspace(branch_code,target_date)
$$;
create function boy_central.get_finance_entry_sync_version(branch_code text,target_date date)
returns jsonb language sql stable set search_path='' as $$
 select boy_central_private.get_finance_entry_sync_version(branch_code,target_date)
$$;
create function boy_central.save_finance_entry_day_draft(payload jsonb)
returns jsonb language sql set search_path='' as $$
 select boy_central_private.save_finance_entry_day_draft(payload)
$$;
revoke all on function boy_central_private.get_finance_entry_workspace(text,date),
 boy_central_private.get_finance_entry_sync_version(text,date),boy_central_private.save_finance_entry_day_draft(jsonb),
 boy_central.get_finance_entry_workspace(text,date),boy_central.get_finance_entry_sync_version(text,date),
 boy_central.save_finance_entry_day_draft(jsonb) from public,anon;
grant execute on function boy_central_private.get_finance_entry_workspace(text,date),
 boy_central_private.get_finance_entry_sync_version(text,date),boy_central_private.save_finance_entry_day_draft(jsonb),
 boy_central.get_finance_entry_workspace(text,date),boy_central.get_finance_entry_sync_version(text,date),
 boy_central.save_finance_entry_day_draft(jsonb) to authenticated;
notify pgrst,'reload schema';
