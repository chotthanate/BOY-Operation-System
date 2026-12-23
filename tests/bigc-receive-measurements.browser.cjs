const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {chromium,webkit}=require(process.env.PLAYWRIGHT_MODULE||'playwright'),root=path.resolve(__dirname,'..');
const read=p=>fs.readFileSync(path.join(root,p),'utf8');
(async()=>{
 const browser=await (process.env.BROWSER_ENGINE==='webkit'?webkit:chromium).launch({headless:true,executablePath:process.env.CHROMIUM_PATH});
 try{
  for(const branch of ['BIGC-CENTRAL-PATTAYA','BIGC-SOUTH-PATTAYA']){
   const page=await browser.newPage({viewport:{width:390,height:900}}),errors=[];
   page.on('pageerror',error=>errors.push(error.message));
   await page.route('**/*',r=>{
    const u=new URL(r.request().url());if(u.hostname!=='fixture.local')return r.abort();
    if(u.pathname.endsWith('.css'))return r.fulfill({contentType:'text/css',body:read(u.pathname.slice(1))});
    return r.fulfill({contentType:'text/html; charset=utf-8',body:read('bigc-v2.html').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'')});
   });
   await page.goto(`https://fixture.local/bigc-v2.html?branch=${branch}`);
   await page.evaluate(()=>{document.querySelector('#boyAuthPendingStyle')?.remove();document.querySelector('#boyAuthFallback')?.remove();});
   await page.addScriptTag({content:read('assets/js/bigc-master-mapping.js')});
   await page.addScriptTag({content:read('assets/js/bigc-v2.js').replace(/\}\)\(\);\s*$/, `window.qa={state,renderReceive,renderReturns,linesFor,lineFromMenu,bindStaticEvents,renderRevenue};saveDraft=()=>{};})();`)});
   await page.evaluate(()=>{
    const {state,lineFromMenu}=qa;
    const frozen={key:'frozen',name:'มัลเบอร์รี่',displayName:'มัลเบอร์รี่',unit:'ถุง',category:'❄️ ผลไม้แช่แข็ง',inputMode:'quantity',itemId:'pool'};
    const fruit={key:'fruit',name:'สับปะรดสกัด',displayName:'สับปะรดสกัด',unit:'กล่อง',category:'🍉 ผลไม้ (ใส่กล่อง)',inputMode:'quantity',masterItemId:'FRUIT'};
    const piece={key:'piece',name:'แตงโม',displayName:'แตงโม',unit:'ลูก',category:'🍉 ผลไม้',inputMode:'quantity'};
    state.menu=[frozen,fruit,piece];state.sharedStockVariants.set('pool',[{id:'choice',name:'มัลเบอร์รี แช่แข็ง A Choice 1 กก.',brand:'A Choice'}]);
    state.receive=Object.fromEntries(state.menu.map(item=>[item.key,{...lineFromMenu(item,2),checked:true}]));
    document.querySelectorAll('.workflow-panel').forEach(panel=>panel.classList.toggle('active',panel.id==='panel-receive'));
    qa.renderReceive();
   });
   const measure=page.locator('[data-swipe-key="fruit"]');
   assert.equal(await measure.locator('[data-actual-weight-key]').count(),1);
   assert.equal(await measure.locator('[data-qty-target="receive"]').count(),0);
   assert.equal(await measure.locator('[data-brand-choice]').count(),0);
   await page.evaluate(()=>{
    qa.state.normalizedItemsByCode.set('FRUIT','weight-pool');
    qa.state.sharedStockVariants.set('weight-pool',[{id:'first-brand',name:'สับปะรดสกัด',brand:'ยี่ห้อแรก'}]);
    qa.renderReceive();
   });
   assert.deepEqual(await measure.locator('select option').allTextContents(),['เลือกยี่ห้อ','ยี่ห้อแรก · สับปะรดสกัด']);
   assert.equal(await measure.locator('[data-brand-quantity],[data-brand-add]').count(),0);
   await measure.locator('select').selectOption('first-brand');
   await measure.locator('[data-actual-weight-key]').evaluate(el=>{el.value='1.75';el.dispatchEvent(new Event('input',{bubbles:true}));});
   assert.deepEqual(await page.evaluate(()=>qa.linesFor('receive').map(l=>[l.item_name,l.quantity,l.input_mode,l.actual_weight_kg,l.unit_name])),
    [['มัลเบอร์รี่',2,'quantity',null,'ถุง'],['สับปะรดสกัด',1.75,'weight',1.75,'กก.'],['แตงโม',2,'quantity',null,'ลูก']]);
   assert.deepEqual(await page.evaluate(()=>qa.linesFor('receive').find(l=>l.item_id==='weight-pool')?.brand_allocations),
    [{item_id:'first-brand',quantity:1.75}]);
   assert.equal(await page.locator('[data-swipe-key="piece"] input[data-qty-target]').count(),1);
   assert.deepEqual(await page.locator('[data-swipe-key="frozen"] select option').allTextContents(),['เลือกยี่ห้อ','A Choice']);
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
   await page.evaluate(()=>{
    const item={key:'coconut-box',name:'มะพร้าว',displayName:'มะพร้าว (กล่อง)',unit:'กล่อง',category:'🍉 ผลไม้ (ใส่กล่อง)',inputMode:'weight',handlingType:'prepared',itemId:'coconut'};
    qa.state.menu.push(item);
    qa.state.returns[item.key]=qa.lineFromMenu(item);
    qa.state.returns.piece=qa.lineFromMenu(qa.state.menu.find(row=>row.key==='piece'),2);
    document.querySelectorAll('.workflow-panel').forEach(panel=>panel.classList.toggle('active',panel.id==='panel-return'));
    qa.renderReturns();
   });
   const weight=page.locator('input[data-qty-target="returns"][data-key="coconut-box"]');
   assert.equal(await weight.getAttribute('inputmode'),'decimal');
   await weight.pressSequentially('1.');
   assert.equal(await weight.inputValue(),'1.');
   await weight.pressSequentially('75');
   assert.equal(await weight.inputValue(),'1.75');
   await weight.blur();
   assert.deepEqual(await page.evaluate(()=>qa.linesFor('return').map(line=>[line.line_key,line.quantity,line.unit_name,line.actual_weight_kg])),
    [['coconut-box',1.75,'กก.',1.75],['piece',2,'ลูก',undefined]]);
   await weight.fill('');
   await weight.pressSequentially('.05');
   assert.equal(await weight.inputValue(),'.05');
   await weight.blur();
   assert.equal(await weight.inputValue(),'0.05');
   await weight.fill('1,000');
   assert.equal(await weight.inputValue(),'0.05');
   await page.evaluate(()=>{Object.defineProperty(navigator,'maxTouchPoints',{value:5});qa.renderReturns();qa.renderReceive();});
   for (const field of [weight,measure.locator('[data-actual-weight-key]')]){
    if(field!==weight)await page.evaluate(()=>{document.querySelectorAll('.workflow-panel').forEach(p=>p.classList.toggle('active',p.id==='panel-receive'));qa.renderReceive();});
    assert.equal(await field.getAttribute('inputmode'),'none');
    await field.click({timeout:3000});
    for(const key of ['1','0','0','0','.','.','2','5','ตกลง'])await page.locator('#weightPad').getByRole('button',{name:key,exact:true}).click({timeout:2000});
    assert.equal(await field.inputValue(),'1000.25');
   }
   if(branch.includes('CENTRAL')){
    await page.evaluate(()=>{
     document.querySelectorAll('.workflow-panel').forEach(p=>p.classList.toggle('active',p.id==='panel-return'));
     qa.bindStaticEvents();qa.renderRevenue();
     document.querySelector('#cashAmount').click();
    });
    for(const key of ['1','0','0','0','.','5','ตกลง'])await page.locator('#weightPad').getByRole('button',{name:key,exact:true}).click({timeout:2000});
    assert.equal(await page.locator('#cashAmount').inputValue(),'1000.5');
    await page.evaluate(()=>{qa.state.returnSaved={};qa.renderRevenue();document.querySelector('#cashAmount').click();});
    assert.equal(await page.locator('#weightPad[open]').count(),0);
   }
   assert.deepEqual(errors,[]);await page.close();
  }
 }finally{await browser.close();}
 console.log('Both BigC branches at 390px: received weights and brands; decimal return typing, kg payload and piece count verified');
})().catch(e=>{console.error(e);process.exitCode=1;});
