const assert=require('node:assert/strict');
const fs=require('node:fs');
const engine=require('playwright')[process.env.BROWSER_ENGINE||'webkit'];
(async()=>{
 const browser=await engine.launch();
 try{
  const page=await browser.newPage({viewport:{width:375,height:812}});
  page.setDefaultTimeout(4000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>Object.defineProperty(navigator,'standalone',{value:true}));
  await page.route('**/*',r=>{
   const file=new URL(r.request().url()).pathname.slice(1);
   if(file.endsWith('boy-auth-guard.js'))return r.fulfill({contentType:'application/javascript',body:`
    window.BOY_AUTH_CONTEXT={user:{id:'fixture'},profile:{company_role:'admin'}};
    window.BOY_AUTH_SCREEN.ready();document.querySelector('#boyAuthPendingStyle')?.remove();
    const staff=['GRILL','BURGER','NEW'].map((branch,i)=>({branch,store:branch,id:String(i),name:'สมชาย',daily:400}));
    let leaves=[];
    window.BOY_AUTH_CLIENT={schema:()=>({rpc:async(name,{payload:p})=>{
     if(p.action==='save')leaves=p.items.map(v=>({...v,employee:v.id,date:p.date,store:v.branch}));
     if(p.action==='cancel')leaves=leaves.filter(v=>v.employee!==p.employee);
     return {data:{staff:p.date==='2025-02-01'?[{branch:'TAWANA',store:'TW',name:'ทดสอบ',id:'TW1'}]:staff,leaves}};
    }})};
    dispatchEvent(new Event('boy-auth-ready'));
   `});
   if(!fs.existsSync(file)||!file)return r.abort();
   return r.fulfill({path:file});
  });
  await page.goto('https://fixture.test/employees.html');
  assert.equal(await page.locator('details').count(),3);
  assert.equal(await page.locator('nav a').count(),6);
  for(const width of [320,375,440]){
   await page.setViewportSize({width,height:812});

   assert(await page.evaluate(()=>document.body.scrollWidth<=innerWidth&&[...document.querySelectorAll('nav a')].every(a=>a.scrollWidth<=a.clientWidth+1)));
  }
  await page.click('#add');
  await page.locator('#people input').nth(1).check();
  await page.locator('#people input').nth(2).check();
  await page.selectOption('#type','hour');
  await page.fill('#hours','1.5');
  await page.click('#save');
  await page.getByText('บันทึกวันลาแล้ว',{exact:false}).waitFor();
  assert.equal(await page.locator('summary').filter({hasText:'1.5'}).count(),2);
  await page.selectOption('#branch','NEW');
  await page.click('summary');
  page.on('dialog',d=>d.accept());
  await page.getByText('ยกเลิกลา',{exact:true}).click();
  await page.locator('#status').filter({hasText:'ยกเลิกวันลาแล้ว'}).waitFor();
  assert.equal(await page.locator('details').count(),1);
  await page.click('[data-work-section=more]');
  await page.locator('#workMore a').first().waitFor();
  assert.equal(await page.locator('#workMore a[target=_blank], #workMore a[href*="tawana.html"]').count(),0);
  await page.locator('#workMore form button').click();
  await page.evaluate(()=>{
   const original=window.fetch;
   window.readCount=0;
   window.fetch=(url,...rest)=>{
    if(String(url).includes('script.google.com')){
     window.readCount++;
     return Promise.resolve(Response.json({status:'success',employees:[{employeeId:'TW1',leaveDays:2,leaveHours:3}]}));
    }
    return original(url,...rest);
   };
  });
  for(const period of ['2025-02','2027-01','2025-02']){
   await page.evaluate(value=>{const el=document.querySelector('#month');el.value=value;el.dispatchEvent(new Event('change'));},period);
   if(period==='2025-02')await page.getByText('ลา 2 วัน · 3 ชม.',{exact:true}).waitFor();
  }
  assert.equal(await page.evaluate(()=>readCount),1);
  assert.deepEqual(errors,[]);
  console.log('PASS mobile navigation, multi-branch leave, hourly, cancellation');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
