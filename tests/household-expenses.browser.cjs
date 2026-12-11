const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {chromium,webkit}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const root=path.resolve(__dirname,'..');
(async()=>{
 const browser=await (process.env.BROWSER_ENGINE==='webkit'?webkit:chromium).launch({headless:true});
 try{
  const page=await browser.newPage({viewport:{width:390,height:850}}),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>{
   window.__entries=[];window.__items=[];window.__calls=[];window.__failOnce=true;
  });
  await page.route('**/*',route=>{
   const u=new URL(route.request().url());if(u.origin!=='https://fixture.local')return route.fulfill({body:'',contentType:'text/javascript'});
   if(u.pathname.includes('/vendor/'))return route.fulfill({body:'',contentType:'text/javascript'});
   if(u.pathname.endsWith('boy-auth-guard.js'))return route.fulfill({contentType:'text/javascript',body:`
    window.BOY_AUTH_CONTEXT={user:{id:'fixture'},profile:{company_role:'admin'}};
    window.BOY_AUTH_CLIENT={schema:()=>({rpc:(name,args)=>({abortSignal:async()=>{
     __calls.push({name,args});
     if(name==='get_household_expenses'){const entries=__entries.filter(x=>x.expense_date.slice(0,7)===args.target_month.slice(0,7));
      return{data:{entries,total:entries.reduce((s,x)=>s+Number(x.amount),0),items:__items}};}
     if(name==='add_household_item'){const item={id:'home-item',name:args.payload.name};__items.push(item);return{data:item};}
     if(name==='record_household_expense'){if(__failOnce){__failOnce=false;return{error:{message:'ยังไม่ได้รับการยืนยัน'}};}
      __entries.push(args.payload);return{data:{status:'success'}};}
     throw Error('unexpected RPC '+name);
    }})})};
    window.BOY_AUTH_SCREEN?.ready();document.querySelector('#boyAuthPendingStyle')?.remove();
    window.dispatchEvent(new Event('boy-auth-ready'));
   `});
   const f=path.join(root,u.pathname);return route.fulfill({body:fs.existsSync(f)?fs.readFileSync(f):'',contentType:f.endsWith('.html')?'text/html':f.endsWith('.css')?'text/css':'text/javascript'});
  });
  await page.goto('https://fixture.local/household-expenses.html');
  await page.locator('#houseEntry').waitFor({state:'visible',timeout:5000}).catch(async e=>{
   const debug=await page.evaluate(()=>({auth:!!window.BOY_AUTH_CONTEXT,client:!!window.BOY_AUTH_CLIENT,calls:window.__calls,month:document.querySelector('#houseMonth').value,year:document.querySelector('#houseYear').value,date:document.querySelector('#houseDate').value}));
   throw Error(`${e.message}\n${errors.join('\n')}\n${await page.locator('#houseStatus').textContent()}\n${JSON.stringify(debug)}`);
  });
  assert.equal(await page.locator('#houseItems option').count(),0);
  await page.locator('#openHouseItem').click();await page.locator('#houseItemName').fill('ค่าดูแลบ้าน');
  await page.locator('#saveHouseItem').click();
  await page.locator('#houseItemDialog').waitFor({state:'hidden'});
  assert.equal(await page.locator('#houseDescription').inputValue(),'ค่าดูแลบ้าน');
  await page.locator('#houseDate').fill('2026-11-25');await page.locator('#houseAmount').fill('350.50');
  await page.locator('#houseMethod').selectOption('credit_card');await page.locator('#saveHouseExpense').click();
  await page.getByText('ยังไม่ได้รับการยืนยัน').waitFor();
  assert.equal(await page.locator('#houseAmount').isDisabled(),true);
  await page.locator('#saveHouseExpense').click();await page.locator('#houseRows').getByText('ค่าดูแลบ้าน').waitFor();
  const calls=await page.evaluate(()=>__calls.filter(x=>x.name==='record_household_expense').map(x=>x.args.payload));
  assert.deepEqual(calls,[calls[0],calls[0]]);
  assert.equal(calls[0].item_id,'home-item');assert.equal(calls[0].payment_method,'credit_card');
  assert.match(await page.locator('#houseTotal').textContent(),/350.50/);
  await page.locator('#houseMonth').selectOption('10');await page.getByText('ยังไม่มีรายจ่ายบ้านในเดือนนี้').waitFor();
  await page.locator('#houseNextMonth').click();await page.locator('#houseRows').getByText('ค่าดูแลบ้าน').waitFor();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  assert.deepEqual(errors,[]);
  console.log('Household: blank catalog, add reusable name, save/retry, date history and mobile layout passed');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
