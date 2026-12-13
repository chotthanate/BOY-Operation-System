const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {chromium,webkit}=require(process.env.PLAYWRIGHT_MODULE||'playwright'),root=path.resolve(__dirname,'..');
(async()=>{const browser=await (process.env.BROWSER_ENGINE==='webkit'?webkit:chromium).launch();try{
 const page=await browser.newPage({viewport:{width:390,height:844}}),errors=[];
 page.on('pageerror',error=>errors.push(error.message));
 await page.addInitScript(()=>{
  const row={id:'card-a',description:'เสื้อ',purchase_date:'2026-12-11',amount:597,remaining:597};
  const history=[], applied=new Set();window.__attempts=[];window.__created=[];window.__createCalls=[];
  window.BOY_AUTH_CONTEXT={user:{id:'fixture'}};
  window.BOY_AUTH_CLIENT={schema:()=>({rpc:(name,args)=>({abortSignal:async()=>{
   if(name==='list_personal_card_charges')return{data:{remaining:row.remaining+__created.reduce((sum,x)=>sum+Number(x.amount),0),rows:[row,...__created]}};
   if(name==='record_personal_card_charge'){
    const p=args.payload;__createCalls.push(p);
    if(!__created.some(x=>x.id===p.request_id))__created.push({...p,id:p.request_id,remaining:p.amount});
    if(window.__lostCreateReply){window.__lostCreateReply=false;throw Error('network changed');}
    return{data:{status:'success'}};
   }
   if(name==='list_personal_card_clear_history')return{data:history};
   if(name==='clear_personal_card_balance'){
    const p=args.payload;__attempts.push(p);
    if(applied.has(p.request_id))return{data:{status:'success',offset:Number(p.amount),duplicate:true}};
    assertOwner(p);
    if(p.expected_remaining!==row.remaining)return{error:{code:'P0001',message:'ยอดคงเหลือเปลี่ยนแล้ว กรุณาตรวจใหม่'}};
    row.remaining-=Number(p.amount);applied.add(p.request_id);
    history.unshift({kind:'manual',cleared_at:'2026-12-14T01:00:00Z',amount:Number(p.amount),note:p.note,
     lines:[{description:row.description,purchase_date:row.purchase_date,amount:Number(p.amount)}]});
    if(window.__lostReply){window.__lostReply=false;return{error:{message:'ไม่ได้รับคำตอบ'}};}
    return{data:{status:'success',offset:Number(p.amount)}};
   }
   throw Error(name);
  }})})};
  function assertOwner(p){if(p.charge_id!==row.id)throw Error('wrong identity');}
 });
 await page.route('**/*',route=>{
  const u=new URL(route.request().url());
  if(u.origin!=='https://fixture.local')return route.abort();
  if(u.pathname.endsWith('boy-auth-guard.js'))return route.fulfill({body:"BOY_AUTH_SCREEN?.ready();document.querySelector('#boyAuthPendingStyle')?.remove();document.querySelector('#boyAuthFallback')?.remove();",contentType:'text/javascript'});
  const f=path.join(root,u.pathname);return route.fulfill({body:fs.existsSync(f)?fs.readFileSync(f):'',contentType:f.endsWith('.html')?'text/html':f.endsWith('.css')?'text/css':'text/javascript'});
 });
 await page.goto('https://fixture.local/personal-card.html');await page.getByRole('heading',{name:/รายการรูดบัตรและค่าใช้จ่ายอื่นๆ/}).waitFor();
 await page.getByRole('button',{name:'ตัดยอด เสื้อ'}).click();
 assert.equal(await page.locator('#cardClearAmount').inputValue(),'597');
 await page.locator('#cardClearAmount').fill('297');await page.locator('#cardClearNote').fill('ยืนยันยอดแล้ว');
 await page.evaluate(()=>{window.__lostReply=true;});
 await page.locator('#confirmCardClear').click();await page.getByText('ไม่ได้รับคำตอบ').waitFor();
 await page.locator('#cancelCardClear').click();await page.locator('#retryCardClear').click();
 await page.locator('#confirmCardClear').click();
 await page.waitForFunction(()=>document.querySelector('#cardRemaining').textContent.includes('300.00'));
 const requests=await page.evaluate(()=>__attempts);assert.deepEqual(requests[0],requests[1]);
 await page.locator('#cardClearHistory > summary').click();
 await page.locator('#cardClearHistoryRows summary').click();
 assert.match(await page.locator('#cardClearHistoryRows').textContent(),/ตัดยอดเอง.*297.00.*เสื้อ.*ยืนยันยอดแล้ว/);
 await page.locator('#cardDescription').fill('ของส่วนตัว');await page.locator('#cardAmount').fill('2000');
 await page.evaluate(()=>{window.__lostCreateReply=true;});
 await page.locator('#saveCard').click();await page.locator('#cardStatus').getByText('network changed').waitFor();
 assert.equal(await page.locator('#cardAmount').isDisabled(),true);
 await page.locator('#saveCard').click();await page.locator('#cardRows').getByText('ของส่วนตัว').waitFor();
 assert.match(await page.locator('#cardRemaining').textContent(),/2,300\.00/);
 const creates=await page.evaluate(()=>__createCalls);assert.deepEqual(creates[0],creates[1]);
 assert.equal(await page.evaluate(()=>__created.length),1);
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
 assert.deepEqual(errors,[]);console.log('personal card 390: partial clearing, exact retry, history and layout passed');
 }finally{await browser.close();}})().catch(error=>{console.error(error);process.exitCode=1;});
