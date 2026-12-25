const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {chromium,webkit}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const root=path.resolve(__dirname,'..');
(async()=>{
 const browser=await (process.env.BROWSER_ENGINE==='webkit'?webkit:chromium).launch({headless:true});
 try{
  const page=await browser.newPage({viewport:{width:390,height:850}}),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>{
   window.__entries=[];window.__items=[];window.__categories=[];window.__calls=[];window.__failOnce=true;
  });
  await page.route('**/*',route=>{
   const u=new URL(route.request().url());if(u.origin!=='https://fixture.local')return route.fulfill({body:'',contentType:'text/javascript'});
   if(u.pathname.endsWith('boy-master-store.js'))return route.fulfill({contentType:'text/javascript',body:`
    window.BOY_MASTER_STORE={pendingCount:async()=>0,load:async sheet=>sheet==='M_พนักงาน'?{
      idHeader:'employee_id',headers:['employee_id','ชื่อเล่น','รหัสพนักงาน','เวลาเริ่มงาน','ชั่วโมง/วัน','สถานะการจ้าง'],
      rows:[{__rowNumber:2,__version:'v1',employee_id:'EMP-040','รหัสพนักงาน':'021','ชื่อเล่น':'สมชาย','ชั่วโมง/วัน':9,'สถานะการจ้าง':'ทำงาน'}]
    }:{rows:[],headers:['ชื่อประเภทหลัก']},save:async(sheet,row,values,actor,mirror,catalog)=>{
      window.__saved={sheet,row,values};return catalog;
    }};
   `});
   if(u.pathname.includes('/vendor/'))return route.fulfill({body:'',contentType:'text/javascript'});
   if(u.pathname.endsWith('boy-auth-guard.js'))return route.fulfill({contentType:'text/javascript',body:`
    window.BOY_AUTH_CONTEXT={user:{id:'fixture'},profile:{company_role:'admin'}};
    window.BOY_AUTH_CLIENT={schema:()=>({rpc:(name,args)=>({abortSignal:async()=>{
     __calls.push({name,args});
     if(name==='household_draft'){
      const d=args.payload;window.__cloud??={};let row=__cloud[d.date]??={revision:0,lines:[]};
      if(d.lines){if(d.revision!==row.revision)return{error:{message:'ร่างเปลี่ยนแล้ว',code:'P0001'}};row.lines=d.lines;row.revision++;}
      return {data:structuredClone(row)};
     }
     if(name==='get_household_workspace'){const entries=__entries.filter(x=>args.monthly?x.expense_date.slice(0,7)===args.target_date.slice(0,7):x.expense_date===args.target_date);
      return{data:{entries,total:entries.reduce((s,x)=>s+Number(x.amount),0),items:__items,categories:__categories}};}
     if(name==='get_household_reimbursements'){const entries=__entries.filter(x=>x.payment_method==='reimbursement_pending'&&!x.reimbursed_at);
      return{data:{entries,total:entries.reduce((s,x)=>s+Number(x.amount),0)}};}
     if(name==='settle_household_reimbursement'){const target=__entries.find(x=>x.id===args.payload.id);
      target.reimbursed_at='2026-12-12';target.revision++;return{data:{status:'success'}};}
     if(name==='add_household_item'){const item={...args.payload,id:args.payload.id||(__items.length?'home-'+__items.length:'home-item')};window.__items=[...__items.filter(i=>i.id!==item.id),item];return{data:item};}
     if(name==='add_household_category'){const item={id:'cat-'+__categories.length,...args.payload};__categories.push(item);return{data:item};}
     if(name==='write_household_workspace'){if(__failOnce){__failOnce=false;return{error:{message:'ยังไม่ได้รับการยืนยัน'}};}
      const p=args.payload;
      if(!p.edit_id){const draft=__cloud[p.expense_date];if(draft.revision!==p.draft_revision)throw Error('stale draft');draft.lines=[];draft.revision++;}
      if(p.edit_id){const target=__entries.find(x=>x.id===p.edit_id);Object.assign(target,p.lines[0],{expense_date:p.expense_date,revision:target.revision+1});}
      else p.lines.forEach(row=>__entries.push({...row,id:'home-'+__entries.length,revision:0,expense_date:p.expense_date}));
      return{data:{status:'success'}};}
     throw Error('unexpected RPC '+name);
    }})})};
    window.BOY_AUTH_SCREEN?.ready();document.querySelector('#boyAuthPendingStyle')?.remove();
    window.dispatchEvent(new Event('boy-auth-ready'));
   `});
   const f=path.join(root,u.pathname);return route.fulfill({body:fs.existsSync(f)?fs.readFileSync(f):'',contentType:f.endsWith('.html')?'text/html':f.endsWith('.css')?'text/css':'text/javascript'});
  });
  page.setDefaultTimeout(5000);
  await page.goto('https://fixture.local/master-data.html?entity=employees&employee=EMP-040');
  await page.fill('[name="ชั่วโมง/วัน"]','9.5');
  await page.fill('[name="รหัสพนักงาน"]','043');
  assert.equal(await page.locator('#form [name=employee_id]').count(),0);
  assert(await page.locator('#form').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await page.click('#form button[type=submit]');
  const saved=await page.evaluate(()=>window.__saved);
  assert.equal(saved.sheet,'M_พนักงาน');assert.equal(saved.row,2);
  assert.equal(saved.values.employee_id,'EMP-040');assert.equal(saved.values['ชั่วโมง/วัน'],'9.5');
  assert.equal(saved.values['รหัสพนักงาน'],'043');
  await page.goto('https://fixture.local/master-data.html?entity=items');
  await page.selectOption('#mobileStoreSelect','household');
  assert(!await page.locator('#homeParent').isVisible());
  await page.evaluate(()=>__categories.push({id:'m',name:'ของใช้'},{id:'s',parent_id:'m',name:'ซักล้าง'}));
  await page.click('#homeClose');
  await page.selectOption('#mobileStoreSelect','household');
  await page.fill('#homeName','น้ำยาซักผ้า');
  async function quick(selector,value){
    await page.click(selector);
    const popup=page.locator('.home-quick[open]');
    await popup.locator('input').fill(value);
    assert(await popup.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await popup.locator('[type=submit]').click();
    await popup.waitFor({state:'hidden'});
  }
  assert(await page.isDisabled('#homeSubAdd'));
  await page.click('#homeMainAdd');
  await page.click('.home-quick [type=button]');
  await quick('#homeMainAdd','ของใช้ใหม่');
  await quick('#homeSubAdd','ซักผ้าใหม่');
  assert.equal(await page.inputValue('#homeMain'),'cat-2');
  assert.equal(await page.inputValue('#homeSub'),'cat-3');
  assert.equal(await page.inputValue('#homeName'),'น้ำยาซักผ้า');
  assert.equal(await page.evaluate(()=>__categories[3].parent_id),'cat-2');
  await page.selectOption('#homeMain','m');
  await page.selectOption('#homeSub','s');
  await page.click('#homeSave');
  await page.locator('#homeList li',{hasText:'น้ำยาซักผ้า'}).waitFor();
  await page.click('#homeClose');
  assert.deepEqual(await page.evaluate(()=>__calls.map(r=>r.name)),['get_household_workspace','get_household_workspace','add_household_category','add_household_category','add_household_item']);
  await page.selectOption('#mobileStoreSelect','household');
  await page.click('#homeList button');
  assert.equal(await page.inputValue('#homeSub'),'s');
  await page.selectOption('#homeMain','');
  assert.equal(await page.inputValue('#homeSub'),'');
  await page.click('#homeSave');
  await page.locator('#homeNote').getByText(/บันทึกแล้ว/).waitFor();
  assert.equal(await page.evaluate(()=>__items.length),1);
  await page.click('#homeClose');
  assert.equal(await page.locator('#rows').getByText('น้ำยาซักผ้า').count(),0);
  await page.goto('https://fixture.local/master-data.html?entity=categories');
  await page.selectOption('#mobileStoreSelect','household',{timeout:3000});
  await page.fill('#homeName','ของใช้ในบ้าน',{timeout:3000});
  await page.click('#homeSave',{timeout:3000});
  await page.waitForFunction(()=>document.querySelector('#homeParent').value==='cat-0',null,{timeout:3000});
  await page.fill('#homeName','สบู่');
  await page.click('#homeSave');
  await page.waitForFunction(()=>document.querySelector('#homeList').textContent.includes('สบู่'),null,{timeout:3000});
  assert.equal(await page.evaluate(()=>__categories[1].parent_id),'cat-0');
  await page.click('#homeClose');
  await page.setViewportSize({width:1250,height:850});
  await page.click('#houseScope',{timeout:3000});
  await page.waitForFunction(()=>document.querySelector('#homeList').textContent.includes('สบู่'),null,{timeout:3000});
  await page.click('#homeClose');
  await page.setViewportSize({width:390,height:850});
  await page.goto('https://fixture.local/household-expenses.html');
  await page.locator('#houseEntry').waitFor({state:'visible',timeout:5000}).catch(async e=>{
   const debug=await page.evaluate(()=>({auth:!!window.BOY_AUTH_CONTEXT,client:!!window.BOY_AUTH_CLIENT,calls:window.__calls,month:document.querySelector('#houseMonth').value,year:document.querySelector('#houseYear').value,date:document.querySelector('#houseDate').value}));
   throw Error(`${e.message}\n${errors.join('\n')}\n${await page.locator('#houseStatus').textContent()}\n${JSON.stringify(debug)}`);
  });
  assert.equal(await page.locator('#houseItems option').count(),0);
  await page.locator('.house-catalog summary').click();
  await page.locator('#openHouseItem').click();await page.locator('#houseItemName').fill('ค่าดูแลบ้าน');
  await page.locator('#saveHouseItem').click();
  await page.locator('#houseItemDialog').waitFor({state:'hidden'});
  await page.locator('#houseDate').fill('2026-11-25');
  let line=page.locator('#houseLines .expense-card').last();
  await line.locator('[data-field=description]').fill('ค่าดูแลบ้าน');
  await line.locator('[data-field=quantity]').fill('2');await line.locator('[data-field=unit_price]').fill('175.25');
  assert.equal(await line.locator('[data-field=amount]').inputValue(),'350.5');
  await line.locator('[data-field=payment_method]').selectOption('credit_card');
  await page.locator('#houseNextDay').click();await page.locator('#housePrevDay').click();
  assert.equal(await line.locator('[data-field=description]').inputValue(),'ค่าดูแลบ้าน');
  await page.locator('#addHouseLine').click();
  await line.locator('[data-field=description]').fill('พิมพ์ชื่อใหม่ได้เลย');
  await line.locator('[data-field=amount]').fill('29.50');
  await line.locator('[data-field=payment_method]').selectOption('reimbursement_pending');
  await page.locator('#saveHouseExpense').click();
  await page.locator('#houseReviewSummary').getByText(/2 รายการ/).waitFor();
  await page.locator('#confirmHouseSave').click();
  await page.getByText('ยังไม่ได้รับการยืนยัน').waitFor();
  await page.locator('#confirmHouseSave').click();await page.locator('#housePostedRows').getByText('ค่าดูแลบ้าน').waitFor();
  const calls=await page.evaluate(()=>__calls.filter(x=>x.name==='write_household_workspace').map(x=>x.args.payload));
  assert.deepEqual(calls,[calls[0],calls[0]]);
  assert.equal(calls[0].lines[0].item_id,'home-item');assert.equal(calls[0].lines[0].payment_method,'credit_card');
  assert.equal(calls[0].lines[0].category_id,null);assert.equal(calls[0].lines[1].subcategory_id,null);
  assert.equal(calls[0].lines[1].payment_method,'reimbursement_pending');
  assert.match(await page.locator('#houseReimbursementTab').getAttribute('href'),/^reimbursements.html\?.*#household-claims$/);
  await page.locator('#housePostedRows').getByText(/รอเบิกค่าใช้จ่าย/).waitFor();
  await page.locator('#houseBranchMenu').click();
  assert.match(await page.locator('#expenseNavigation [aria-current="page"]').textContent(),/ค่าใช้จ่ายบ้าน/);
  assert.equal(await page.locator('#expenseNavigation a[href^="expenses.html?branch="]').count(),5);
  await page.locator('[data-expense-nav-close]').click();
  await page.locator('#openHouseCategory').click();await page.locator('#houseCategoryName').fill('บำรุงบ้าน');await page.locator('#saveHouseCategory').click();
  await page.locator('#houseCategoryDialog').waitFor({state:'hidden'});
  await page.locator('#openHouseCategory').click();await page.locator('#houseCategoryParent').selectOption('cat-0');
  await page.locator('#houseCategoryName').fill('ค่าช่าง');await page.locator('#saveHouseCategory').click();
  await page.locator('#houseCategoryDialog').waitFor({state:'hidden'});
  await page.click('#openHouseItem');
  await page.fill('#houseItemName','ค่าดูแลบ้าน');
  await quick('#houseItemMainAdd','อุปกรณ์บ้าน');
  await quick('#houseItemSubAdd','ชั้นวาง');
  assert.equal(await page.inputValue('#houseItemMain'),'cat-2');
  assert.equal(await page.inputValue('#houseItemSub'),'cat-3');
  assert.equal(await page.inputValue('#houseItemName'),'ค่าดูแลบ้าน');
  assert(await page.locator('#houseItemDialog').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await page.selectOption('#houseItemMain','cat-0');
  await page.selectOption('#houseItemSub','cat-1');
  await page.click('#saveHouseItem');
  await line.locator('[data-field=description]').fill(' ค่าดูแลบ้าน ');
  assert.equal(await line.locator('[data-field=category_id]').inputValue(),'cat-0');
  assert.equal(await line.locator('[data-field=subcategory_id]').inputValue(),'cat-1');
  const plus=line.getByRole('button',{name:'เพิ่มรายการนี้ในตั้งค่าบ้าน'});
  assert(!await plus.isVisible());
  await line.locator('[data-field=description]').fill('อื่น');
  assert.equal(await line.locator('[data-field=category_id]').inputValue(),'');
  assert.equal(await line.locator('[data-field=subcategory_id]').inputValue(),'');
  await line.locator('[data-field=category_id]').selectOption('cat-0');
  await line.locator('[data-field=amount]').fill('125');
  await plus.click();
  assert.equal(await page.inputValue('#houseItemName'),'อื่น');
  assert.equal(await page.inputValue('#houseItemMain'),'cat-0');
  await page.click('#closeHouseItem');
  assert.equal(await page.evaluate(()=>__items.length),1);
  await plus.click();
  await page.selectOption('#houseItemSub','cat-1');
  await page.click('#saveHouseItem');
  await page.locator('#houseItemDialog').waitFor({state:'hidden'});
  assert.equal(await page.evaluate(()=>__items[1].subcategory_id),'cat-1');
  assert.equal(await line.locator('[data-field=subcategory_id]').inputValue(),'cat-1');
  assert.equal(await line.locator('[data-field=amount]').inputValue(),'125');
  assert(!await plus.isVisible());
  await line.locator('[data-field=description]').fill('');
  assert(!await plus.isVisible());
  await page.locator('#housePostedRows li').filter({hasText:'ค่าดูแลบ้าน'}).getByRole('button',{name:'แก้ไขรายการ'}).click();
  await page.locator('#houseEdit [data-field=category_id]').selectOption('cat-0');
  await page.locator('#houseEdit [data-field=subcategory_id]').selectOption('cat-1');
  await page.locator('#confirmHouseEdit').click();
  await page.locator('#housePostedRows').getByText(/ค่าช่าง/).waitFor();
  await page.locator('#houseHistoryTab').click();await page.locator('#houseRows').getByText('ค่าดูแลบ้าน').waitFor();
  assert.match(await page.locator('#houseTotal').textContent(),/380.00/);
  await page.locator('#houseMonth').selectOption('10');await page.getByText('ยังไม่มีรายจ่ายบ้านในเดือนนี้').waitFor();
  await page.locator('#houseNextMonth').click();await page.locator('#houseRows').getByText('ค่าดูแลบ้าน').waitFor();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  assert.deepEqual(errors,[]);
  console.log('Household: blank catalog, add reusable name, save/retry, date history and mobile layout passed');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
