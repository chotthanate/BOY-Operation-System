const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
(async()=>{
 const browser=await chromium.launch(),page=await browser.newPage({viewport:{width:390,height:844}});
 try{
  await page.addInitScript(()=>{
   window.saved=[];window.calls=[];window.lose=true;
   window.BOY_AUTH_CLIENT={schema:()=>({rpc:(name,args)=>({abortSignal:async()=>{
    if(name==='list_personal_card_charges')return{data:{remaining:saved.reduce((n,x)=>n+Number(x.amount),0),rows:saved.map(x=>({...x,id:x.request_id,remaining:x.amount}))}};
    calls.push(args.payload);if(!saved.some(x=>x.request_id===args.payload.request_id))saved.push(args.payload);
    if(lose){lose=false;throw Error('network changed');}return{data:{status:'success'}};
   }})})};
  });
  await page.route('**/*',route=>{
   const u=new URL(route.request().url()),f=path.join(__dirname,'..',u.pathname);
   if(u.origin!=='https://card.fixture'||u.pathname.includes('/vendor/'))return route.fulfill({body:''});
   if(u.pathname.endsWith('boy-auth-guard.js'))return route.fulfill({body:"window.BOY_AUTH_CONTEXT={user:{id:'fixture'}};BOY_AUTH_SCREEN.ready();document.querySelector('#boyAuthPendingStyle')?.remove();",contentType:'text/javascript'});
   return route.fulfill({body:fs.readFileSync(f),contentType:f.endsWith('.html')?'text/html':f.endsWith('.css')?'text/css':'text/javascript'});
  });
  await page.goto('https://card.fixture/personal-card.html');
  await page.locator('#cardDescription').fill('ของส่วนตัว');await page.locator('#cardAmount').fill('2000');
  await page.locator('#saveCard').click();
  await page.locator('#cardStatus').getByText('network changed').waitFor();
  assert.equal(await page.locator('#cardAmount').isDisabled(),true);
  await page.locator('#saveCard').click();await page.locator('#cardRows').getByText('ของส่วนตัว').waitFor();
  assert.match(await page.locator('#cardRemaining').textContent(),/2,000\.00/);
  assert.deepEqual(await page.evaluate(()=>calls[0]),await page.evaluate(()=>calls[1]));
  assert.equal(await page.evaluate(()=>saved.length),1);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  console.log('Personal card: 390px, save, exact retry and balance passed');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
