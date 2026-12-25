// Use the actual auth guard and menus, with isolated accounts and no live requests.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {chromium,webkit}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const root=path.resolve(__dirname,'..');
(async()=>{
 const browser=await (process.env.BROWSER_ENGINE==='webkit'?webkit:chromium).launch();
 try{
  for(const mode of ['pin','expired','different','staff','manager']){
   const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true});
   page.setDefaultTimeout(5000);
   const errors=[],calls=[];
   page.on('pageerror',e=>errors.push(e.message));
   await page.exposeFunction('logCall',name=>calls.push(name));
   await page.addInitScript(mode=>{
    const user={id:['different','staff'].includes(mode)?'staff':'owner'};
    const session=mode==='expired'?null:{user};
    window.BOY_LOCAL_ACCESS={hasAccess:()=>['pin','expired','different'].includes(mode),
     session:()=>({user:{id:'owner'},localAccess:true})};
    window.BOY_CENTRAL_CONFIG={url:'https://fixture.invalid',publishableKey:'fixture'};
    window.supabase={createClient:()=>({
     auth:{getSession:async()=>({data:{session}})},
     schema:()=>({
      from:()=>({select:()=>({eq:()=>({maybeSingle:async()=>({data:{
       active:true,company_role:user.id==='staff'?'staff':mode==='manager'?'manager':'admin'
      }})})})}),
      rpc:name=>({abortSignal:async()=>{
       await logCall(name);
       const results={
        get_finance_entry_workspace:{revision:0,branch_id:'branch',data:{},draft_dates:[],revenue_mode:'pos_shift'},
        get_daily_catalog:{version:'fixture',items:[],categories:[],units:[],suppliers:[],item_units:[]},
        get_branch_finance_day:{expenses:[]},get_household_workspace:{entries:[],items:[],categories:[],total:0},
        household_draft:{revision:0,lines:[],dates:[]},operations_view:[{code:'GRILL',can_enter_expenses:true}]
       };
       if(!(name in results))throw Error('Unexpected RPC '+name);
       return {data:results[name]};
      }})
     })
    })};
   },mode);
   await page.route('**/*',route=>{
    const u=new URL(route.request().url());
    if(u.origin!=='https://fixture.local')return route.abort();
    if(/boy-local-access|boy-central-config|\/vendor\/supabase/.test(u.pathname))
     return route.fulfill({contentType:'text/javascript',body:''});
    if(u.pathname==='/burger.html')return route.fulfill({contentType:'text/html',body:'login'});
    const file=path.join(root,u.pathname);
    return route.fulfill({body:fs.readFileSync(file),contentType:file.endsWith('.html')?'text/html':file.endsWith('.css')?'text/css':'text/javascript'});
   });
   await page.goto('https://fixture.local/expenses.html?branch=GRILL');
   await page.waitForFunction(()=>!!document.querySelector('#branchMenu').onclick);
   await page.locator('#branchMenu').click();
   assert(await page.locator('#expenseNavigation').evaluate(el=>Math.abs(el.getBoundingClientRect().right-innerWidth)<2));
   const link=page.locator('#expenseNavigation a[href^="household-expenses.html"]');
   if(['different','staff'].includes(mode))assert.equal(await link.count(),0);
   else {
    await link.waitFor();assert.match(await link.innerText(),/ค่าใช้จ่ายบ้าน/);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    await link.click();
    if(mode==='expired'){
     await page.waitForURL('**/burger.html?**');
     const params=new URL(page.url()).searchParams;
     assert.equal(params.get('online'),'1');
     assert.match(params.get('next'),/^household-expenses\.html/);
     assert.ok(!calls.includes('get_household_workspace'));
    }else{
     await page.locator('#houseEntry').waitFor();
     assert.ok(calls.includes('get_household_workspace'));
    }
   }
   assert.deepEqual(errors,[]);await page.close();console.log('PASS',mode);
  }
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
