-- Verified 1 kg bag -> 1 kg pooled pack. Keep purchased SKU, units and history intact.
create table boy_central_private.purchase_pool_ratios (
  purchased uuid primary key references boy_central.items(id),
  pooled uuid not null references boy_central.items(id),
  purchased_base uuid not null references boy_central.units(id),
  pooled_base uuid not null references boy_central.units(id),
  ratio numeric not null check (ratio>0)
);
alter table boy_central_private.purchase_pool_ratios enable row level security;
create policy internal_only on boy_central_private.purchase_pool_ratios for all to authenticated using(false) with check(false);
revoke all on boy_central_private.purchase_pool_ratios from public,anon,authenticated;
insert into boy_central_private.purchase_pool_ratios
select i.id,t.id,i.base_unit_id,t.base_unit_id,1
from boy_central.items i
join boy_central.items t on t.id=i.stock_target_item_id and t.company_id=i.company_id
join boy_central.units u on u.id=i.base_unit_id
join boy_central.units v on v.id=t.base_unit_id
where i.active and t.active and u.name='ถุง' and v.name='แพ็ค'
 and t.name='สตรอว์เบอร์รีแช่แข็ง 1 กก.'
 and regexp_replace(i.name,' +',' ','g') in (
 'สตรอว์เบอร์รี แช่แข็ง Savepak 1 กก.','สตรอว์เบอร์รี แช่แข็ง A Choice 1 กก.',
 'สตรอว์เบอร์รี แช่แข็ง Supersave 1 กก.','สตรอว์เบอร์รี แช่แข็ง aro 1 กก.');

-- Never override an existing conversion or resolve ambiguous rates silently.
do $patch$
declare def text:=pg_get_functiondef('boy_central_private.resolve_direct_purchase_line(jsonb,uuid)'::regprocedure);
 marker text:='if ratio_count<>1 or ratio is null then';
begin
 if strpos(def,marker)=0 then raise exception 'Unexpected resolver';end if;
 execute replace(def,marker,$sql$if ratio_count=0 then
    select count(*),min(m.ratio) into ratio_count,ratio
    from boy_central_private.purchase_pool_ratios m
    where m.purchased=source.id and m.pooled=target.id
     and m.purchased_base=source.base_unit_id and m.pooled_base=target.base_unit_id;
  end if;
  $sql$||marker);
end $patch$;
