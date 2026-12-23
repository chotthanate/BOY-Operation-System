// Local fixture: do not contact a live project or record any real expenses.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {chromium,webkit}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
(async()=>{
 const browser=await (process.env.BROWSER_ENGINE==='webkit'?webkit:chromium).launch();
 try{
  const page=await browser.newPage({viewport:{width:320,height:680}});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',route=>{
   const url=new URL(route.request().url());
   if(url.origin!=='https://fixture.local')return route.abort();
   const p=url.pathname;
   if(p.endsWith('boy-auth-guard.js'))return route.fulfill({contentType:'text/javascript',body:`
    window.BOY_AUTH_SCREEN?.ready();
    document.getElementById('boyAuthPendingStyle')?.remove();
    document.getElementById('boyAuthFallback')?.remove();
    window.BOY_AUTH_CONTEXT={user:{id:'test'},profile:{company_role:'manager'}};
    window.BOY_AUTH_CLIENT={schema:()=>({rpc:(rpc,{payload})=>({abortSignal:async()=>({
      data:rpc==='operations_view'&&payload.mode==='audit'?[{action:'adjust_stock',name:'ทาวน่า',created_at:'2026-01-01',changes:{quantity:[1,2]}}]:null
    })})})};
   `});
   const body=fs.readFileSync(path.join(__dirname,'..',p));
   return route.fulfill({body,contentType:p.endsWith('.js')?'text/javascript':p.endsWith('.css')?'text/css':'text/html'});
  });
  await page.goto('https://fixture.local/activity.html');
  await page.getByText('ดูสิ่งที่เปลี่ยน').click();
  await page.getByText('จำนวน: 1 → 2').waitFor();
  await page.locator('#search').fill('ไม่พบ');
  await page.getByText('ไม่พบประวัติ').waitFor();
  await page.getByText('ทดลองวัดเวลาใช้งาน').click();
  await page.locator('#trialToggle').click();
  await page.evaluate(()=>['type','switch','saved'].forEach(event=>BOY_BRANCHES.trial(event)));
  await page.reload();
  await page.locator('#trialResult').filter({hasText:'1 ชุด'}).waitFor({state:'attached'});
  await page.locator('[data-work-section=more]').click();
  await page.locator('#workMore a[href*="activity.html"]').waitFor();
  assert.equal(await page.locator('#workMore a[href*="master-data"]').count(),0);
  await page.locator('#workMore button').click();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
