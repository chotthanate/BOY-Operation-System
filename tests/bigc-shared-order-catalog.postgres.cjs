// Run with PGLITE_MODULE pointing to a local @electric-sql/pglite installation.
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const { PGlite } = require(process.env.PGLITE_MODULE || '@electric-sql/pglite');
const root = path.join(__dirname, '..');
const ddl = () => {
  const pending = path.join(root,'supabase/pending/bigc_shared_order_catalog.sql');
  const live = fs.readdirSync(path.join(root,'supabase/migrations')).find(p=>p.endsWith('_bigc_shared_order_catalog.sql'));
  return fs.readFileSync(live ? path.join(root,'supabase/migrations',live) : pending,'utf8');
};
const company = '00000000-0000-4000-8000-000000000001', central = '00000000-0000-4000-8000-000000000002',
  south = '00000000-0000-4000-8000-000000000003', lotus = '00000000-0000-4000-8000-000000000004',
  raw = '00000000-0000-4000-8000-000000000005', category = '00000000-0000-4000-8000-000000000006';
const items = [
  {key:'first',name:'มะม่วง',masterItemId:'MANGO',itemId:raw,unit:'กิโลกรัม',sortOrder:1},
  {key:'central-only',name:'พัทยากลาง',sortOrder:2},
  {key:'south-only',name:'พัทยาใต้',sortOrder:2}
];
const json = value => JSON.stringify(value).replaceAll("'", "''");
(async()=>{
  const db = new PGlite();
  const rows = async sql => (await db.query(sql)).rows;
  try{
    await db.exec(`
      create schema boy_central_private; create schema boy_central; create schema auth;
      create role anon; create role authenticated;
      create function auth.uid() returns uuid language sql as $$ select null::uuid $$;
      create function boy_central_private.current_bigc_branch_code() returns text language sql as $$ select 'BIGC-CENTRAL-PATTAYA'::text $$;
      create function boy_central_private.has_branch_access(uuid,text[]) returns boolean language sql as $$ select true $$;
      create function boy_central.get_bigc_v2_context(date) returns jsonb language sql as $$ select jsonb_build_object('server_mirror',true) $$;
      create table boy_central.branches(id uuid primary key, company_id uuid, code text, active boolean default true);
      create table boy_central.categories(id uuid primary key, company_id uuid, code text);
      create table boy_central.items(id uuid primary key, company_id uuid, code text, category_id uuid, active boolean default true);
      create table boy_central.bigc_workflow_settings(
        branch_id uuid primary key,company_id uuid,menu_config jsonb,default_return_keys jsonb,
        version bigint,updated_at timestamptz,updated_by uuid);
      create table boy_central.bigc_interbranch_cost_rules(
        company_id uuid,receiving_branch_id uuid,received_item_id uuid,raw_item_id uuid,effective_month date,
        active boolean,counted_by_piece boolean,note text,created_by uuid,updated_by uuid,
        unique(receiving_branch_id,received_item_id,effective_month));
      insert into boy_central.branches(id,company_id,code) values
        ('${central}','${company}','BIGC-CENTRAL-PATTAYA'),('${south}','${company}','BIGC-SOUTH-PATTAYA'),('${lotus}','${company}','TEST-LOTUS');
      insert into boy_central.categories values('${category}','${company}','SUB-0001');
      insert into boy_central.items(id,company_id,code,category_id) values('${raw}','${company}','MANGO','${category}');
      insert into boy_central.bigc_workflow_settings(branch_id,company_id,menu_config,default_return_keys,version) values
        ('${central}','${company}','${json([{...items[0],stockAtBigc:true},items[1]])}','["first"]',8),
        ('${south}','${company}','${json([items[0],items[2]])}','["south-only"]',12);
      create function boy_central.save_bigc_v2_settings(payload jsonb) returns jsonb language plpgsql as $$
      declare branch_id_value uuid:=(payload->>'branch_id')::uuid;
      begin
        if jsonb_typeof(payload->'menu_config') is distinct from 'array' then raise exception 'bad menu'; end if;
        update boy_central.bigc_workflow_settings set menu_config=payload->'menu_config',version=version+1 where branch_id=branch_id_value;
        return '{}'::jsonb;
      end $$;
      ${['save_bigc_v2_default_returns','edit_bigc_v2_product'].map(fn=>`create function boy_central.${fn}(payload jsonb) returns jsonb language plpgsql as $$
      declare settings boy_central.bigc_workflow_settings%rowtype; target_branch uuid;
      begin
        select * into settings from boy_central.bigc_workflow_settings where branch_id=target_branch for update;
        return '{}'::jsonb;
      end $$;`).join('')}
    `);
    await db.exec(ddl());
    assert.equal((await rows("select boy_central.get_bigc_v2_context(current_date) as data"))[0].data.shared_order_catalog,true);
    const settings = () => rows('select * from boy_central.bigc_workflow_settings order by branch_id');
    let [c,s] = await settings();
    assert.deepEqual(c.menu_config.map(i=>i.key),['first','central-only','south-only']);
    assert.deepEqual(c.menu_config.map(i=>i.key),s.menu_config.map(i=>i.key));
    assert.deepEqual([c.default_return_keys,s.default_return_keys],[['first'],['south-only']]);
    assert.deepEqual([c.menu_config[0].stockAtBigc,s.menu_config[0].stockAtBigc],[true,false]);
    const fruit={key:'fruit-prep',name:'มะม่วง (กล่อง)',masterItemId:'MANGO',itemId:raw,inputMode:'weight',handlingType:'prepared',yieldRawCode:'MANGO'};
    const write = (version, additions) => db.query('select boy_central.save_bigc_v2_settings($1)',[{branch_id:south,expected_version:version,menu_config:[...s.menu_config,...additions]}]);
    await assert.rejects(write(12,[fruit]),/เมนูกลางมีการเปลี่ยนแปลง/);
    await write(13,[fruit]);
    [c,s] = await settings();
    assert.deepEqual([c.menu_config.at(-1),s.menu_config.at(-1)].map(i=>i.yieldRawCode),['MANGO','MANGO']);
    assert.equal((await rows('select count(*)::int n from boy_central.bigc_interbranch_cost_rules'))[0].n,2);
    await db.query('select boy_central_private.enroll_order_catalog_branch($1,$2)',[lotus,'retail-ordering']);
    const l=(await settings())[2];
    assert.deepEqual(l.default_return_keys,['first']);
    assert.equal(l.menu_config[0].stockAtBigc,false);
    assert.equal(l.menu_config.at(-1).key,'fruit-prep');
    assert.equal((await rows('select count(*)::int n from boy_central.bigc_interbranch_cost_rules'))[0].n,3);
    await assert.rejects(db.query('select boy_central.save_bigc_v2_settings($1)',[{
      branch_id:south,expected_version:s.version,menu_config:s.menu_config.map(i=>i.key==='first'?{...i,unit:'กล่อง'}:i)}]),/ใช้สต็อกอีกสาขา/);
    console.log('PASS: shared migration, branch defaults and stock flags, stale-write protection, yield setup, Lotus enrollment');
  } finally {await db.close();}
})().catch(error=>{console.error(error);process.exitCode=1});
