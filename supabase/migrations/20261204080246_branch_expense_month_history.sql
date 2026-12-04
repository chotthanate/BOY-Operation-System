create function boy_central_private.get_branch_expense_month(branch_code text, target_month date)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
 b boy_central.branches%rowtype;
 first_day date; next_month date; result jsonb;
begin
 b:=boy_central_private.finance_entry_branch(branch_code);
 if target_month is null or not isfinite(target_month) then raise exception 'เลือกเดือน';end if;
 first_day:=date_trunc('month',target_month)::date;
 next_month:=(first_day+interval '1 month')::date;
 with bills as (
  select t.id,t.transaction_date,t.total_amount,t.status,t.created_at,t.accounting_class,
   coalesce((select jsonb_agg(jsonb_build_object('description',l.description,'quantity',l.quantity,'unit',u.name,
     'amount',l.line_total,'supplier',coalesce(s.name,l.supplier_name_raw)) order by l.line_no)
     from boy_central.transaction_lines l left join boy_central.units u on u.id=l.unit_id
     left join boy_central.suppliers s on s.id=l.supplier_id where l.transaction_id=t.id),'[]'::jsonb) as lines,
   (select string_agg(distinct p.method,',') from boy_central.payments p where p.transaction_id=t.id) as payment_method,
   (select r.status from boy_central.purchase_receipts r where r.transaction_id=t.id limit 1) as receiving_status
  from boy_central.transactions t
  where t.branch_id=b.id and t.company_id=b.company_id and t.transaction_type='expense'
    and t.transaction_date>=first_day and t.transaction_date<next_month
 ), days as (
  select transaction_date as date,
    sum(total_amount) filter(where status='confirmed' and accounting_class is distinct from 'capital') as expenses,
    sum(total_amount) filter(where status='confirmed' and accounting_class='capital') as investment,
    sum(jsonb_array_length(lines)) filter(where status='confirmed') as line_count,
    jsonb_agg(to_jsonb(bills)-'transaction_date' order by created_at desc,id) as bills
  from bills group by transaction_date
 )
 select jsonb_build_object('month',first_day,'expenses',coalesce(sum(expenses),0),'investment',coalesce(sum(investment),0),
  'line_count',coalesce(sum(line_count),0),'days',coalesce(jsonb_agg(to_jsonb(days) order by date desc),'[]'::jsonb))
 into result from days;
 return result;
end $$;
revoke all on function boy_central_private.get_branch_expense_month(text,date) from public,anon;
grant execute on function boy_central_private.get_branch_expense_month(text,date) to authenticated;
create function boy_central.get_branch_expense_month(branch_code text,target_month date)
returns jsonb language sql stable security invoker set search_path='' as $$
 select boy_central_private.get_branch_expense_month(branch_code,target_month)
$$;
revoke all on function boy_central.get_branch_expense_month(text,date) from public,anon;
grant execute on function boy_central.get_branch_expense_month(text,date) to authenticated;
notify pgrst,'reload schema';
