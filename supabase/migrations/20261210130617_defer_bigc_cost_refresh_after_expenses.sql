set local lock_timeout='3s';
-- Only invalidate costs while posting expenses. Both queues are private and
-- transactional; a cancelled/duplicate expense cannot create extra work.
create table boy_central_private.bigc_purchase_cost_scopes (
  company_id uuid not null references boy_central.companies(id),
  purchase_month date not null,
  item_id uuid not null,
  queued_at timestamptz not null default now(),
  primary key (company_id,purchase_month,item_id)
);
create table boy_central_private.bigc_purchase_cost_work (
  workflow_id uuid primary key references boy_central.bigc_workflows(id) on delete cascade,
  allocation_type text not null check (allocation_type in ('receive','return')),
  attempts integer not null default 0,
  available_at timestamptz not null default now(),
  last_error_code text
);
alter table boy_central_private.bigc_purchase_cost_scopes enable row level security;
alter table boy_central_private.bigc_purchase_cost_work enable row level security;
revoke all on boy_central_private.bigc_purchase_cost_scopes,boy_central_private.bigc_purchase_cost_work from public,anon,authenticated;
create index bigc_purchase_cost_scopes_order on boy_central_private.bigc_purchase_cost_scopes(queued_at,company_id,purchase_month,item_id);
create index bigc_purchase_cost_work_due on boy_central_private.bigc_purchase_cost_work(available_at,workflow_id);

create function boy_central_private.queue_bigc_purchase_cost(
  txn boy_central.transactions, source_line boy_central.transaction_lines
) returns void language plpgsql set search_path='' as $$
declare cost_item uuid:=source_line.item_id;
begin
  if txn.id is null or txn.status<>'confirmed' or txn.transaction_type not in ('expense','purchase')
    or coalesce(source_line.line_total,0)<=0
    or coalesce(nullif(source_line.base_quantity,0),source_line.quantity*source_line.conversion_to_base,0)<=0
    or (cost_item is null and source_line.expense_item_id is null)
    or not exists(select 1 from boy_central.branches b where b.id=txn.branch_id and b.code='TAWANA')
  then return; end if;
  if cost_item is null then
    select item_id into cost_item from boy_central.expense_items where id=source_line.expense_item_id;
  end if;
  if cost_item is null then return; end if;
  insert into boy_central_private.bigc_purchase_cost_scopes(company_id,purchase_month,item_id)
  values(txn.company_id,date_trunc('month',txn.transaction_date)::date,cost_item)
  on conflict (company_id,purchase_month,item_id)
  do update set queued_at=bigc_purchase_cost_scopes.queued_at;
end $$;

create function boy_central_private.queue_bigc_cost_after_purchase_line()
returns trigger language plpgsql security definer set search_path='' as $$
declare txn boy_central.transactions%rowtype;
begin
  if tg_op='UPDATE' and (old.transaction_id,old.item_id,old.expense_item_id,old.quantity,
      old.base_quantity,old.conversion_to_base,old.unit_id,old.line_total)
    is not distinct from (new.transaction_id,new.item_id,new.expense_item_id,new.quantity,
      new.base_quantity,new.conversion_to_base,new.unit_id,new.line_total)
  then return new; end if;
  if tg_op in ('UPDATE','DELETE') and (old.item_id is not null or old.expense_item_id is not null) then
    select * into txn from boy_central.transactions where id=old.transaction_id;
    perform boy_central_private.queue_bigc_purchase_cost(txn,old);
  end if;
  if tg_op in ('INSERT','UPDATE') and (new.item_id is not null or new.expense_item_id is not null) then
    select * into txn from boy_central.transactions where id=new.transaction_id;
    perform boy_central_private.queue_bigc_purchase_cost(txn,new);
  end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end $$;

create function boy_central_private.queue_bigc_cost_after_purchase_header()
returns trigger language plpgsql security definer set search_path='' as $$
declare entry boy_central.transaction_lines%rowtype;
begin
  if not exists(select 1 from boy_central.branches b where b.code='TAWANA'
    and b.id in (old.branch_id,case when tg_op='UPDATE' then new.branch_id else null end))
  then if tg_op='DELETE' then return old; else return new; end if; end if;
  for entry in select * from boy_central.transaction_lines where transaction_id=old.id
    and (item_id is not null or expense_item_id is not null)
  loop
    perform boy_central_private.queue_bigc_purchase_cost(old,entry);
    if tg_op='UPDATE' then perform boy_central_private.queue_bigc_purchase_cost(new,entry); end if;
  end loop;
  if tg_op='DELETE' then return old; end if;
  return new;
end $$;

drop trigger revalue_bigc_costs_after_transaction_line on boy_central.transaction_lines;
drop trigger revalue_bigc_standard_costs_after_line on boy_central.transaction_lines;
drop trigger revalue_bigc_costs_after_transaction on boy_central.transactions;
drop trigger revalue_bigc_standard_costs_after_transaction on boy_central.transactions;
create trigger queue_bigc_cost_purchase_line after insert or update of transaction_id,item_id,expense_item_id,
  quantity,base_quantity,conversion_to_base,unit_id,line_total or delete on boy_central.transaction_lines
  for each row execute function boy_central_private.queue_bigc_cost_after_purchase_line();
create trigger queue_bigc_cost_purchase_header_update after update of company_id,branch_id,transaction_type,transaction_date,status,affects_stock
  on boy_central.transactions for each row when (
    (old.company_id,old.branch_id,old.transaction_type,old.transaction_date,old.status,old.affects_stock)
    is distinct from (new.company_id,new.branch_id,new.transaction_type,new.transaction_date,new.status,new.affects_stock)
  ) execute function boy_central_private.queue_bigc_cost_after_purchase_header();
create trigger queue_bigc_cost_purchase_header_delete before delete on boy_central.transactions
  for each row execute function boy_central_private.queue_bigc_cost_after_purchase_header();

-- Move a bounded set of scopes to one job per affected document, preserving
-- the source-price lookback and protecting linked returns/final costs.
create function boy_central_private.expand_bigc_purchase_cost_scopes()
returns integer language plpgsql set search_path='' as $$
declare scheduled integer;
begin
  with scopes as (
    delete from boy_central_private.bigc_purchase_cost_scopes q using (
      select company_id,purchase_month,item_id from boy_central_private.bigc_purchase_cost_scopes
      order by queued_at,company_id,purchase_month,item_id limit 40 for update skip locked
    ) picked
    where (q.company_id,q.purchase_month,q.item_id)=(picked.company_id,picked.purchase_month,picked.item_id)
    returning q.*
  ), scoped_items as (
    select s.*,coalesce(i.stock_target_item_id,s.item_id) pool_id
    from scopes s left join boy_central.items i on i.id=s.item_id and i.company_id=s.company_id
  )
  insert into boy_central_private.bigc_purchase_cost_work(workflow_id,allocation_type)
  select distinct a.workflow_id,a.allocation_type
  from scoped_items s join boy_central.branch_cost_allocations a on a.company_id=s.company_id
    and a.valuation_month between s.purchase_month and (s.purchase_month+interval '12 months')::date
  join boy_central.bigc_workflows w on w.id=a.workflow_id and w.workflow_type=a.allocation_type and w.status='submitted'
  join boy_central.bigc_workflow_lines l on l.workflow_id=a.workflow_id and l.line_key=a.line_key and l.received
  left join lateral (
    select r.raw_item_id from boy_central.bigc_interbranch_cost_rules r
    where l.handling_type in ('whole_fruit','prepared','juiced') and r.company_id=a.company_id
      and r.receiving_branch_id=w.branch_id and r.received_item_id=l.item_id and r.active
      and r.effective_month<=a.valuation_month
    order by r.effective_month desc,r.created_at desc limit 1
  ) rule on true
  where (a.raw_item_id in (s.item_id,s.pool_id)
      or (l.handling_type='standard' and l.item_id=s.pool_id)
      or rule.raw_item_id=s.item_id)
    and (
      (a.allocation_type='receive' and a.cost_status in ('pending','provisional')
        and not exists(select 1 from boy_central.branch_cost_allocations reversal
          where reversal.reversal_of_allocation_id=a.id and reversal.cost_status='reversed'))
      or (a.allocation_type='return' and (a.cost_status='pending'
        or (a.cost_status='reversed' and a.provenance->>'price_method'='tawana_monthly_average_unlinked_return')))
    )
  order by a.workflow_id,a.allocation_type
  -- Lock a conflicting job even if it is currently being processed. If that
  -- worker commits a delete, PostgreSQL inserts a fresh job for this change.
  on conflict (workflow_id) do update set available_at=bigc_purchase_cost_work.available_at;
  get diagnostics scheduled=row_count;
  return scheduled;
end $$;

create function boy_central_private.process_bigc_purchase_cost_work(batch_size integer default 6)
returns integer language plpgsql set search_path='' as $$
declare job boy_central_private.bigc_purchase_cost_work%rowtype;
  completed integer:=0;
  deadline timestamptz:=clock_timestamp()+interval '25 seconds';
begin
  for job in select * from boy_central_private.bigc_purchase_cost_work
    where available_at<=now() order by available_at,workflow_id
    limit least(greatest(batch_size,1),12) for update skip locked
  loop
    exit when clock_timestamp()>=deadline;
    begin
      perform 1 from boy_central.bigc_workflows w where w.id=job.workflow_id
        and w.workflow_type=job.allocation_type and w.status='submitted' for no key update;
      if found then
        if job.allocation_type='receive' then
          perform boy_central_private.refresh_bigc_interbranch_costs(job.workflow_id);
        else
          perform boy_central_private.price_unlinked_bigc_returns(job.workflow_id);
        end if;
      end if;
      delete from boy_central_private.bigc_purchase_cost_work where workflow_id=job.workflow_id;
      completed:=completed+1;
    exception when query_canceled or others then
      update boy_central_private.bigc_purchase_cost_work set attempts=least(attempts+1,30),
        available_at=clock_timestamp()+make_interval(mins=>least(60,1<<least(attempts,6))),
        last_error_code=sqlstate where workflow_id=job.workflow_id;
    end;
  end loop;
  return completed;
end $$;

revoke all on function boy_central_private.queue_bigc_purchase_cost(boy_central.transactions,boy_central.transaction_lines),
  boy_central_private.queue_bigc_cost_after_purchase_line(),boy_central_private.queue_bigc_cost_after_purchase_header(),
  boy_central_private.expand_bigc_purchase_cost_scopes(),boy_central_private.process_bigc_purchase_cost_work(integer)
  from public,anon,authenticated;

-- Give the existing successful receipt a hint for the UI, without a new RPC
-- or any changes to the draft, stock, fingerprint or existing receipts.
do $patch$
declare d text; needle text:='''mirror_pending'',true);';
begin
  d:=pg_get_functiondef('boy_central_private.record_finance_expenses(jsonb)'::regprocedure);
  if strpos(d,needle)=0 then raise exception 'Finance expense receipt shape changed'; end if;
  execute replace(d,needle,$replace$'mirror_pending',true,'cost_update_queued',b.code='TAWANA' and exists(
    select 1 from jsonb_array_elements_text(ids) x(id)
    join boy_central.transaction_lines l on l.transaction_id=x.id::uuid
    left join boy_central.expense_items e on e.id=l.expense_item_id
    where coalesce(l.item_id,e.item_id) is not null and l.line_total>0
      and coalesce(nullif(l.base_quantity,0),l.quantity*l.conversion_to_base,0)>0
  ));$replace$);
end $patch$;

-- Separate transactions: the worker may lock Big C documents, never the
-- expense queue scopes or a draft. A competing workflow update is retried.
select cron.schedule('boy-bigc-purchase-cost-expand','* * * * *',
  'set statement_timeout = ''12s''; set lock_timeout = ''1s''; select boy_central_private.expand_bigc_purchase_cost_scopes();');
select cron.schedule('boy-bigc-purchase-cost-worker','* * * * *',
  'set statement_timeout = ''40s''; set lock_timeout = ''1s''; select boy_central_private.process_bigc_purchase_cost_work();');
