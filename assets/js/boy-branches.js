(() => {
  "use strict";
  const all = [
    { code: 'TAWANA', name: 'ทาวน่า', mark: 'TW', slug: 'tawana', expensePath: 'tawana.html', sourceSystem: 'boy_tawana_web' },
    { code: 'BURGER', name: 'ร้านเบอร์เกอร์', mark: 'BG', slug: 'burger', expensePath: 'burger.html', sourceSystem: 'boy_burger_web' },
    { code: 'GRILL', name: 'ร้านเนื้อย่าง', mark: 'GR', slug: 'grill', expensePath: 'burger.html?branch=GRILL', sourceSystem: 'boy_grill_web' },
    { code: 'BIGC-CENTRAL-PATTAYA', name: 'BigC พัทยากลาง', mark: 'BC', slug: 'bigc', expensePath: 'bigc.html', orderPath: 'bigc-v2.html?branch=BIGC-CENTRAL-PATTAYA', sourceSystem: 'boy_bigc_web' },
    { code: 'BIGC-SOUTH-PATTAYA', name: 'BigC พัทยาใต้', mark: 'BS', slug: 'bigc-south', expensePath: 'bigc-south.html', orderPath: 'bigc-south-order.html', sourceSystem: 'boy_bigc_south_web' }
  ];
  const get = code => all.find(branch => branch.code === code);
  const dataPath = (code, page) => `burger.html?branch=${encodeURIComponent(code)}&page=${encodeURIComponent(page)}`;
  const operations=async (client,payload)=>{
    const {data,error}=await client.schema('boy_central').rpc('operations_view',{payload}).abortSignal(AbortSignal.timeout(12000));
    if(error||!Array.isArray(data))throw Error(error?.message||'โหลดข้อมูลสาขาไม่ได้');
    return data;
  };
  function merge(rows){
    const index=new Map(rows.map(row=>[row.code,row]));
    const ordered=all.filter(b=>index.has(b.code)).map(b=>({...index.get(b.code),...b}));
    for(const row of rows)if(!get(row.code)&&/^[a-zA-Z0-9_-]+$/.test(row.code)){
      const b={code:row.code,name:row.name,mark:row.code.slice(0,2),slug:row.code.toLowerCase()};
      all.push(b);ordered.push({...row,...b});
    }
    return ordered;
  }
  function filterMenu(root,context){
    const role=context?.profile?.company_role;
    for(const link of root.querySelectorAll('.home-menu-list [data-scope]')){
      link.hidden=role!=='admin'&&!(role==='manager'&&link.dataset.scope==='manager');
    }
    for(const link of root.querySelectorAll('[data-online-settings]'))link.hidden=role!=='admin'&&!context?.localAccess;
    for(const section of root.querySelectorAll('.home-menu-list section')){
      section.hidden=!section.querySelector('a:not([hidden])');
    }
  }
  // Optional usability trial, per tab and account. Never store amounts, descriptions or store IDs.
  function trial(event){
    const id=window.BOY_AUTH_CONTEXT?.user?.id;
    if(!id)return null;
    try{
      const key='BOY_UX_TRIAL_V1:'+id,now=Date.now();
      if(event==='stop'){sessionStorage.removeItem(key);return null;}
      const data=event==='start'?{sessions:0,seconds:0,switched:0}:JSON.parse(sessionStorage.getItem(key));
      if(!data)return null;
      if(data.begin&&now-data.begin>1800000){delete data.begin;delete data.changed;}
      if(event==='type'&&!data.begin)data.begin=now;
      if(event==='switch'&&data.begin)data.changed=true;
      if(event==='saved'&&data.begin){
        data.sessions++;data.seconds+=Math.round((now-data.begin)/1000);
        if(data.changed)data.switched++;
        delete data.begin;delete data.changed;
      }
      sessionStorage.setItem(key,JSON.stringify(data));return data;
    }catch{return null;}
  }
  window.BOY_BRANCHES = { all, get, dataPath, merge, operations, filterMenu, trial };
})();
