// Isolated screen fixture: no requests reach a real service.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {chromium,webkit}=require(process.env.PLAYWRIGHT_MODULE||'playwright'),root=path.resolve(__dirname,'..');
const catalog={version:'fixture',items:[{id:'fruit',code:'ITEM-1',name:'แตงโม',category_id:'cat',subcategory_id:'sub',base_unit_id:'kg'},{id:'shipping',expense_item_id:'shipping',code:'EXP-1',name:'ค่าขนส่ง',category_id:'cat',subcategory_id:'sub'}],units:[{id:'kg',name:'กก.'}],categories:[{id:'cat',name:'วัตถุดิบ',parent_id:null,category_type:'item'},{id:'sub',name:'ผลไม้',parent_id:'cat',category_type:'item'}],item_units:[{item_id:'fruit',unit_id:'kg',purchase:true,conversion:1}],suppliers:[{id:'supplier',name:'ผู้ขายเดียว'}],item_suppliers:[{item_id:'fruit',supplier_id:'supplier'}]};
async function setup(browser,branch,width,seed={},authorized=true,search='',now=null,sharedBackend=null,holdWorkspace=false){
 const purchase=JSON.parse(JSON.stringify(catalog));
 purchase.categories.unshift({id:'pack-cat',name:'บรรจุภัณฑ์',parent_id:null,category_type:'item'},{id:'pack-sub',name:'แก้ว',parent_id:'pack-cat',category_type:'item'});
 purchase.items.push({id:'orange',code:'ITEM-ORANGE',name:'ส้ม',category_id:'pack-cat',subcategory_id:'sub',main:'บรรจุภัณฑ์',sub:'ชื่อเก่า',is_physical:true,base_unit_id:'kg'},
  {id:'cup',code:'ITEM-CUP',name:'แก้ว',category_id:'pack-cat',subcategory_id:'pack-sub',is_physical:true,base_unit_id:'kg'});
 purchase.item_units.push({item_id:'orange',unit_id:'kg',purchase:true,conversion:1},{item_id:'cup',unit_id:'kg',purchase:true,conversion:1});
 purchase.items.push({id:'mapped-exp',expense_item_id:'mapped-exp',code:'EXP-MAPPED',name:'ขนมปังยี่ห้อทดสอบ',category_id:'cat',subcategory_id:'sub',is_physical:true,requires_quantity:false,requires_unit:false,purchased_item_id:'brand',purchase_base_unit_id:'kg',stock_target_item_id:'pool',stock_target_name:'ขนมปังรวม',purchase_unit_id:'pack'});
 purchase.items.push({id:'duplicate-a',code:'ITEM-DUP-A',name:'ชื่อซ้ำ',category_id:'cat',is_physical:true,base_unit_id:'kg'},{id:'duplicate-b',code:'ITEM-DUP-B',name:'ชื่อซ้ำ',category_id:'cat',is_physical:true,base_unit_id:'kg'});
 if(branch==='GRILL'){
  purchase.categories.push({id:'beef',name:'เนื้อวัว',parent_id:'cat',category_type:'item'});
  purchase.items.push(
   {id:'ribeye',code:'ITEM-0327',name:'ริบอาย',category_id:'cat',subcategory_id:'beef',is_physical:true,purchase_unit_id:'pack',stock_target_item_id:'ribeye',stock_target_name:'ริบอาย'},
   {id:'original',code:'ITEM-0331',name:'เนื้อโคขุน รสต้นตำรับ',legacy_name:'ต้นตำหรับ',category_id:'cat',subcategory_id:'beef',is_physical:true,purchase_unit_id:'kg'}
  );
  purchase.item_units.push({item_id:'ribeye',unit_id:'pack',purchase:true,conversion:50},{item_id:'original',unit_id:'kg',purchase:true,conversion:1});
 }
 purchase.units.push({id:'pack',name:'แพ็ค'});purchase.item_units.push({item_id:'brand',unit_id:'pack',purchase:true,conversion:6});
 const page=await browser.newPage({viewport:{width,height:900},isMobile:width===390,hasTouch:width===390}),errors=[];page.on('pageerror',e=>errors.push(e.message));
 if(sharedBackend)await page.exposeFunction('__sharedRpc',sharedBackend);
 if(now)await page.clock.install({time:new Date(now)});
 await page.addInitScript(({cat,branch,seed,holdWorkspace})=>{
  window.__calls=[];window.__saved=[];window.__rev=0;window.__income=null;window.__draft={};window.__fail=false;window.__drafts={};window.__publicBills={};
  window.confirm=()=>true;if(!sessionStorage.getItem('__fixtureSeeded')){for(const [k,v] of Object.entries(seed))localStorage.setItem(k,JSON.stringify(v));sessionStorage.setItem('__fixtureSeeded','1');}
  const manual=['TAWANA','BIGC-CENTRAL-PATTAYA'].includes(branch);
  window.supabase={createClient:()=>({auth:{getSession:async()=>({data:{session:{user:{id:'owner'}}}})},schema:()=>({rpc:async(name,args)=>{
   window.__calls.push({name,args});const p=args.payload;
   if(window.__sharedRpc&&['get_finance_entry_workspace','get_finance_entry_sync_version','save_finance_entry_day_draft'].includes(name))return window.__sharedRpc(name,args);
   if(name==='get_daily_catalog')return{data:args.known_version===cat.version?{version:cat.version,not_modified:true}:{...cat,suppliers:[...cat.suppliers,...(window.__newSupplier?[{id:'new-supplier',name:'ผู้ขายทดสอบใหม่'}]:[])]}};
   if(name==='add_expense_purchase_unit'){
    if(window.__failUnit){window.__failUnit=false;return{error:{code:'P0001',message:'เพิ่มหน่วยทดสอบไม่สำเร็จ'}};}
    const unit=p.unit_id?cat.units.find(u=>u.id===p.unit_id):{id:'new-unit',name:p.unit_name};
    if(!cat.units.some(u=>u.id===unit.id))cat.units.push(unit);
    cat.item_units.push({item_id:p.item_id,unit_id:unit.id,conversion:Number(p.conversion),purchase:true});
    return{data:{...unit,item_id:p.item_id,conversion:Number(p.conversion),purchase:true}};
   }
   if(name==='correct_expense_line'){const bill=Object.values(__publicBills).flat().find(b=>b.lines.some(l=>l.id===p.line_id));const line=bill.lines.find(l=>l.id===p.line_id);bill.total_amount+=Number(p.amount)-line.amount;line.amount=Number(p.amount);line.description=p.description;
    if(p.payment_method){bill.payment_method=p.payment_method;bill.editable_payment={method:p.payment_method,status:'pending',amount:bill.total_amount};}
    if(p.note)line.edit.note=p.note;if(p.supplier_name)line.supplier=p.supplier_name;
    return{data:{status:'success'}};}
   if(name==='create_expense_category'){const created={id:'created-sub',name:p.name,parent_id:p.parent_id,category_type:'item'};cat.categories.push(created);return{data:{...created,categories:cat.categories}};}
   if(name==='get_household_workspace')return{data:{entries:window.__houseRows||[]}};
   if(name==='operations_view')return{data:(window.__historyCodes||[branch]).map(code=>({code,can_enter_expenses:true}))};
   if(name==='get_finance_entry_workspace'){
    const dates=Object.keys(window.__drafts).filter(d=>window.__drafts[d].data.lines?.some(x=>x.description||x.quantity||x.line_total)).reverse();
    const active=window.__drafts[args.target_date||dates[0]]||{revision:0,data:{}};
    return holdWorkspace?new Promise(()=>{}):{data:{branch_id:'branch',...active,selected_date:args.target_date||dates[0],draft_dates:dates,revenue_mode:manual?'manual':'pos_shift'}};
   }
   if(name==='get_finance_entry_sync_version')return{data:{revision:window.__drafts[args.target_date]?.revision||0}};
   if(name==='get_branch_expense_month')return{data:{expenses:100,investment:25,line_count:2,days:[
    {date:args.target_month,bills:[{status:'confirmed',total_amount:100,accounting_class:'operating',lines:[{description:'รายการรายเดือน',amount:100}]}]},
    {date:args.target_month.slice(0,7)+'-02',bills:[{status:'confirmed',total_amount:25,accounting_class:'capital',lines:[{description:'ค่าก่อสร้าง',amount:25}]}]}
   ]}};
   if(name==='save_finance_entry_day_draft'){const rev=window.__drafts[p.target_date]?.revision||0;if(p.expected_revision!==rev)return{error:{code:'P0001',message:'ร่างถูกแก้จากอีกเครื่อง'}};window.__drafts[p.target_date]={revision:rev+1,data:p.data};return{data:{revision:rev+1}};}
   if(name==='record_finance_expenses'){
    if(window.__fail){window.__fail=false;return{error:{code:'57014',message:'canceling statement due to statement timeout'}};}
    if(window.__checkPostingRevision&&p.expected_revision!==(window.__drafts[p.date]?.revision||0))return{error:{code:'P0001',message:'ร่างถูกแก้จากอีกเครื่อง กรุณาตรวจเทียบก่อนส่ง'}};
    window.__saved.push(p);const rev=(window.__drafts[p.date]?.revision||0)+1;window.__drafts[p.date]={revision:rev,data:{}};return{data:{status:'Success',draft_revision:rev,transaction_ids:['fixture'],cost_update_queued:branch==='TAWANA'}};
   }
   if(name==='save_branch_manual_income'){window.__income={cash:p.cash,transfer:p.transfer,government:p.government,other:p.other,other_entries:p.other_entries,revision:(window.__income?.revision||0)+1};return{data:{status:'Success',income:window.__income}};}
   if(name==='get_branch_finance_day')return{data:{can_correct_expenses:true,income:window.__income,revenue_mode:manual?'manual':'pos_shift',pos_income:100,expenses:[...(window.__publicBills[args.target_date]||[]),...window.__saved.filter(p=>p.date===args.target_date).map((p,i)=>({id:String(i),status:'confirmed',total_amount:p.lines.reduce((n,x)=>n+x.line_total,0),receiving_status:p.lines[0].receiving_mode==='delivery'?'pending':'received',lines:p.lines.map(x=>({description:x.description,amount:x.line_total,quantity:x.quantity,unit:'กก.',supplier:x.supplier_name}))}))]}};
   throw Error('unmocked rpc '+name);
  }})})};
 },{cat:purchase,branch,seed,holdWorkspace});
 await page.route('**/*',r=>{
  const u=new URL(r.request().url());if(u.origin!=='https://entry.fixture')return r.fulfill({body:'',contentType:'text/javascript'});
  if(u.pathname==='/stock.html')return r.fulfill({body:'<!doctype html><title>Stock fixture</title>',contentType:'text/html'});
  if(u.pathname.startsWith('/assets/vendor/supabase-'))return r.fulfill({body:'',contentType:'text/javascript'}); // SDK integration is tested separately with the real bundle.
  if(u.pathname.endsWith('boy-auth-guard.js')&&!authorized)return r.fulfill({body:'',contentType:'text/javascript'});
  if(u.pathname.endsWith('boy-auth-guard.js'))return r.fulfill({body:"window.BOY_AUTH_CONTEXT={user:{id:'owner'},profile:{company_role:'admin'}};window.BOY_AUTH_SCREEN?.ready();document.querySelector('#boyAuthPendingStyle')?.remove();document.querySelector('#boyAuthFallback')?.remove();",contentType:'text/javascript'});
  if(u.pathname==='/master-data.html')return r.fulfill({body:'<button onclick="parent.__newSupplier=true;parent.postMessage({type:\'boy-supplier-saved\',name:\'ผู้ขายทดสอบใหม่\'},location.origin)">บันทึกฟอร์มข้อมูลกลาง</button>',contentType:'text/html'});
  if(u.pathname.endsWith('boy-central-config.js'))return r.fulfill({body:"window.BOY_CENTRAL_CONFIG={url:'https://fixture.invalid',publishableKey:'public-fixture'}",contentType:'text/javascript'});
  const file=path.join(root,u.pathname);if(!file.startsWith(root)||!fs.existsSync(file))return r.fulfill({status:404,body:''});
  return r.fulfill({body:fs.readFileSync(file),contentType:file.endsWith('.html')?'text/html':file.endsWith('.css')?'text/css':'text/javascript'});
 });
 await page.goto('https://entry.fixture/expenses.html?branch='+branch+search);if(authorized&&!holdWorkspace)await page.waitForFunction(()=>window.BOY_FINANCE_ENTRY?.state.catalog&&document.querySelector('.expense-card'),null,{timeout:5000}).catch(async e=>{console.error(errors,await page.locator('#entryNotice').textContent(),await page.evaluate(()=>window.__calls));throw e;});
 return{page,errors};
}
async function fill(page,index=0){
 const row=page.locator('#entryLines .expense-card').nth(index);
 await row.locator('[data-product]').fill('แตงโม');await row.locator('[data-product]').press('Tab');
 await row.locator('[data-field="quantity"]').fill('2');await row.locator('[data-field="line_total"]').fill('100');
 // WebKit can defer the inherited auth-visibility repaint after replacing the
 // product card; exercise the screen only after a rendered frame.
 await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
 await row.locator('[data-field="receiving_mode"]').selectOption('delivery');
 assert.equal(await row.locator('[data-field="supplier_name"]').inputValue(),'ผู้ขายเดียว');assert.equal(await row.locator('[data-field="subcategory_id"]').inputValue(),'sub');
}
(async()=>{const browser=await (process.env.BROWSER_ENGINE==='webkit'?webkit:chromium).launch({headless:true,executablePath:process.env.PLAYWRIGHT_EXECUTABLE});try{
 {
  const date='2026-12-13',key='BOY_ENTRY_V1:TAWANA:owner:draft:'+date;
  const rows=(n,prefix)=>Array.from({length:n},(_,i)=>({id:prefix+i,description:prefix+' '+(i+1),category_id:'cat',line_total:'100',custom_expense:true,expanded:false}));
  const device=rows(56,'เครื่อง'),cloud=rows(8,'กลาง');
  const {page,errors}=await setup(browser,'TAWANA',390,{[key]:{revision:0,dirty:true,data:{date,lines:device}}},true,'&date='+date);
  await page.evaluate(({date,cloud})=>{__drafts[date]={revision:27,data:{date,lines:cloud}};__checkPostingRevision=true;},{date,cloud});
  await page.locator('#refreshDraft').click();await page.waitForFunction(()=>BOY_FINANCE_ENTRY.state.conflict);
  await page.locator('#saveExpenses').click();await page.locator('#draftCompare').waitFor({state:'visible'});
  await page.getByText(/ฐานกลาง · 8 รายการ/).waitFor();assert.equal(await page.getByText(/เครื่องนี้ · 56 รายการ/).count(),1);
  assert.equal(await page.evaluate(()=>document.querySelector('#draftCompare').scrollWidth>document.querySelector('#draftCompare').clientWidth),false);
  await page.locator('#useDeviceDraft').click();
  assert.deepEqual(await page.evaluate(()=>JSON.parse(localStorage.getItem('BOY_ENTRY_V1:TAWANA:owner:backups')).map(b=>b.data.lines.length)),[56,8]);
  assert.equal(await page.evaluate(date=>__drafts[date].data.lines.length,date),8);
  assert.equal(await page.evaluate(()=>__calls.filter(x=>x.name==='save_finance_entry_day_draft'||x.name==='record_finance_expenses').length),0);
  // A new edit after comparison still blocks the post and keeps both drafts.
  await page.evaluate(date=>{__drafts[date].revision++;},date);
  await page.locator('#saveExpenses').click();await page.locator('#confirmEntrySave').click();
  await page.waitForFunction(()=>BOY_FINANCE_ENTRY.state.conflict&&!document.querySelector('#entryReview').open);
  assert.equal(await page.evaluate(()=>__saved.length),0);
  assert.equal(await page.evaluate(()=>BOY_FINANCE_ENTRY.state.lines.length),56);
  await page.locator('#compareDrafts').click();await page.locator('#useDeviceDraft').click();
  await page.locator('#saveExpenses').click();await page.locator('#confirmEntrySave').click();
  await page.waitForFunction(()=>__saved.length===1);
  assert.equal(await page.evaluate(()=>__saved[0].lines.length),56);
  assert.equal(await page.evaluate(()=>__saved[0].expected_revision),28);
  assert.equal(await page.evaluate(()=>__calls.filter(x=>x.name==='save_finance_entry_day_draft').length),0);
  assert.deepEqual(errors,[]);await page.close();
  console.log('TAWANA 390: 56 vs 8 draft comparison, backups, CAS conflict and confirmed save passed');
 }
 {
  const {page,errors}=await setup(browser,'GRILL',390);
  const product=page.locator('[data-product]');
  await product.fill('ต้นตำหรับ');await page.getByRole('option').filter({hasText:'ITEM-0331'}).tap();
  assert.equal(await product.inputValue(),'เนื้อโคขุน รสต้นตำรับ');
  assert.equal(await page.locator('[data-field="subcategory_id"]').inputValue(),'beef');
  await product.fill('ริบอาย');await page.getByRole('option').filter({hasText:'ITEM-0327'}).tap();
  await page.locator('[data-field="quantity"]').fill('3');await page.locator('[data-field="line_total"]').fill('1500');
  await page.locator('[data-field="receiving_mode"]').selectOption('delivery');
  await page.locator('#saveExpenses').click();await page.locator('#confirmEntrySave').click();
  await page.waitForFunction(()=>__saved.length===1);
  const {item_id,subcategory_id,unit_id,quantity,receiving_mode}=await page.evaluate(()=>__saved[0].lines[0]);
  assert.deepEqual({item_id,subcategory_id,unit_id,quantity,receiving_mode},{item_id:'ribeye',subcategory_id:'beef',unit_id:'pack',quantity:3,receiving_mode:'delivery'});
  assert.equal(await page.evaluate(()=>__calls.filter(x=>x.name==='get_daily_catalog').length),1);
  assert.deepEqual(errors,[]);await page.close();
  console.log('GRILL 390: previous name, ribeye and linked delivery passed');
 }
 {
  const {page,errors}=await setup(browser,'TAWANA',390);
  const sel=k=>page.locator('[data-field="'+k+'"]').first(), choice=page.locator('#purchaseUnitChoice');
  await fill(page);await sel('quantity').fill('5');await sel('line_total').fill('300');
  assert.equal(await sel('unit_id').locator('option[value=pack]').count(),0);
  await page.locator('.purchase-unit-shortcut').click();await choice.selectOption('pack');
  assert.equal(await page.locator('#purchaseUnitRate').inputValue(),'');
  await page.locator('#purchaseUnitRate').fill('0.25');await page.evaluate(()=>{__failUnit=true;});
  await page.locator('#savePurchaseUnit').click();await page.locator('#purchaseUnitError').getByText('เพิ่มหน่วยทดสอบไม่สำเร็จ').waitFor();
  assert.equal(await sel('unit_id').inputValue(),'kg');
  await page.locator('#savePurchaseUnit').click();await page.waitForFunction(()=>document.querySelector('[data-field=unit_id]').value==='pack');
  assert.equal(await sel('quantity').inputValue(),'5');assert.equal(await sel('line_total').inputValue(),'300');
  assert.match(await page.locator('[data-unit-hint]').textContent(),/0\.25/);
  await page.locator('#addEntryLine').click();const other=page.locator('.expense-card').last();
  await other.locator('[data-product]').fill('ขนมปังยี่ห้อทดสอบ');await other.locator('[data-product]').press('Tab');
  assert.equal(await other.locator('[data-field=unit_id]').inputValue(),'pack');
  await other.locator('.purchase-unit-shortcut').click();await choice.selectOption('new');
  await page.locator('#purchaseUnitNewName').fill('ลัง');await page.locator('#purchaseUnitRate').fill('7');
  await page.locator('#savePurchaseUnit').click();await page.waitForFunction(()=>[...document.querySelectorAll('[data-field=unit_id]')].some(s=>s.value==='new-unit'));
  assert.equal(await sel('unit_id').locator('option[value=new-unit]').count(),0);
  const payloads=await page.evaluate(()=>__calls.filter(x=>x.name==='add_expense_purchase_unit').map(x=>x.args.payload));
  assert.deepEqual(payloads.at(-1),{branch_code:'TAWANA',item_id:'brand',base_unit_id:'kg',unit_id:null,unit_name:'ลัง',conversion:'7'});
  await other.locator('[data-field=quantity]').fill('5');await other.locator('[data-field=line_total]').fill('300');
  await page.locator('#saveExpenses').click();await page.locator('#confirmEntrySave').click();
  await page.waitForFunction(()=>__saved.length===1);
  const lines=await page.evaluate(()=>__saved[0].lines);
  assert.equal(lines[0].unit_id,'pack');assert.equal(lines[1].unit_id,'new-unit');assert.equal(lines[1].expense_item_id,'mapped-exp');
  assert.deepEqual(errors,[]);
  await page.close();console.log('Inline purchase-unit linking, new unit, error recovery and original draft values passed');
 }
 {
  const {page}=await setup(browser,'GRILL',390),sel=k=>page.locator('[data-field="'+k+'"]');
  await sel('quantity').fill('3');await sel('line_total').fill('300');assert.equal(await sel('purchase_price').inputValue(),'100');
  await sel('purchase_price').fill('50');assert.equal(await sel('quantity').inputValue(),'6');
  await sel('quantity').fill('5');assert.equal(await sel('line_total').inputValue(),'250');
  await page.locator('.supplier-shortcut').click();
  await page.frameLocator('#supplierFrame').getByRole('button',{name:'บันทึกฟอร์มข้อมูลกลาง'}).click();
  await page.waitForFunction(()=>document.querySelector('[data-field=supplier_name]').value==='ผู้ขายทดสอบใหม่');
  assert.equal(await sel('line_total').inputValue(),'250');
  await page.evaluate(()=>{__publicBills['2099-06-20']=[{status:'confirmed',can_correct_amount:true,can_correct_quantity:true,total_amount:30,payment_method:'cash',editable_payment:{method:'cash',amount:30,status:'paid'},lines:[
   {id:'correction-test',description:'ชื่อผิด',amount:10,edit:{supplier_id:null,supplier_name_raw:null,category_id:'cat',subcategory_id:null,quantity:0,unit_id:null,note:null}},
   {id:'correction-other',description:'รายการเดิม',amount:20}
  ]},{status:'confirmed',can_correct_amount:false,payment_method:'reimbursement_pending',receiving_status:'received',total_amount:45,lines:[
   {id:'locked-test',description:'รับเข้าสต็อกแล้ว',amount:45,linked_item:true,quantity:2,unit:'กก.',edit:{quantity:2,unit_id:'kg',category_id:'cat',subcategory_id:null,note:null,supplier_id:null,supplier_name_raw:null}}
  ]}];});
  await page.locator('[data-view="history"]').click();await page.locator('#historyDate').fill('2099-06-20');
  await page.locator('#dayEntries').getByRole('button',{name:'แก้ไขรายการ'}).first().click();
  await page.locator('#correctDescription').fill('ชื่อถูก');await page.locator('#correctAmount').fill('15');await page.locator('#correctReason').fill('ตามใบเสร็จ');
  await page.locator('#correctPayment').selectOption('reimbursement_pending');
  assert.match(await page.locator('#correctPaymentHint').textContent(),/2 รายการ/);
  await page.locator('#correctNote').fill('เลขอ้างอิงในใบเสร็จ');
  await page.locator('#correctSupplier').fill('ร้านทดสอบ');await page.locator('#correctSubcategory').selectOption('sub');
  await page.locator('#correctQuantity').fill('2');await page.locator('#correctUnit').selectOption('pack');
  await page.locator('#saveCorrection').click();assert.equal(await page.evaluate(()=>__calls.some(x=>x.name==='correct_expense_line')),false);
  await page.locator('#correctWholeBill').check();
  await page.locator('#saveCorrection').click();await page.locator('#dayEntries').getByText('ชื่อถูก').waitFor();
  assert.match(await page.locator('#dayEntries .day-bill').first().locator('header').textContent(),/รอเบิกค่าใช้จ่าย/);
  const correction=await page.evaluate(()=>__calls.find(x=>x.name==='correct_expense_line').args.payload);
  assert.equal(correction.confirm_whole_bill,true);assert.equal(correction.expected_payment_amount,30);assert.equal(correction.subcategory_id,'sub');
  assert.equal(correction.quantity,2);assert.equal(correction.unit_id,'pack');assert.equal(correction.note,'เลขอ้างอิงในใบเสร็จ');
  await page.locator('#dayEntries .day-bill').last().getByRole('button',{name:'แก้ไขรายการ'}).click();
  assert.equal(await page.locator('#correctPayment').isDisabled(),true);
  assert.equal(await page.locator('#correctUnit').isDisabled(),true);
  assert.equal(await page.locator('#correctAmount').getAttribute('readonly'),'');
  assert.equal(await page.locator('#correctNote').isEnabled(),true);
  await page.locator('#cancelCorrection').click();
  await page.locator('[data-view="entry"]').click();assert.equal(await sel('line_total').inputValue(),'250');
  // Same route as the reported screen: the saved list ABOVE the new draft.
  await page.locator('#entryDate').fill('2099-06-20');
  await page.locator('#postedExpenseLines summary').click();
  const posted=page.locator('#postedExpenseLines .day-bill').first();
  await posted.getByRole('button',{name:'แก้ไขรายการ'}).first().click();
  const paymentSelect=page.locator('#expenseCorrection').getByRole('combobox',{name:/^ช่องทางชำระเงิน/});
  assert.equal(await paymentSelect.inputValue(),'reimbursement_pending');
  await paymentSelect.selectOption('cash');
  assert.equal(await page.locator('#correctReason').inputValue(),'');
  await page.locator('#correctWholeBill').check();
  await page.locator('#saveCorrection').click();
  await posted.locator('header').getByText(/เงินสด/).waitFor();
  assert.equal(await page.evaluate(()=>__calls.filter(x=>x.name==='correct_expense_line').at(-1).args.payload.reason),'');
  assert.equal(await page.locator('#postedExpenseLines details').getAttribute('open'),'');
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  await page.close();console.log('Three-way calculation, master supplier return and line correction passed');
 }
 {
  const {page,errors}=await setup(browser,'TAWANA',390,{},true,'&view=history&date=2026-12-01');
  await page.locator('#historyPrev').click();
  assert.equal(await page.locator('#historyDate').inputValue(),'2026-11-30');
  await page.locator('#historyNext').click();
  assert.equal(await page.locator('#historyDate').inputValue(),'2026-12-01');
  await page.locator('#historyByMonth').click();
  await page.getByText('รายการรายเดือน').waitFor();
  assert.equal(await page.locator('#historyMonth').inputValue(),'2026-12');
  assert.match(await page.locator('#daySummary').textContent(),/เงินลงทุน 25.00/);
  assert.equal(await page.locator('#addDayExpense').isVisible(),false);
  await page.getByRole('button',{name:'เดือนถัดไป'}).click();
  await page.waitForFunction(()=>__calls.some(x=>x.name==='get_branch_expense_month'&&x.args.target_month==='2027-01-01'));
  assert.equal(await page.locator('#historyMonth').inputValue(),'2027-01');
  await page.getByRole('button',{name:'ดูรายวัน'}).last().click();
  assert.equal(await page.locator('#historyDate').inputValue(),'2027-01-02');
  await page.evaluate(()=>{
   window.__historyCodes=['TAWANA','GRILL'];
   window.__houseRows=[{description:'ไข่บ้าน',amount:1350,expense_date:'2027-01-02'}];
  });
  await page.click('#historyByMonth');
  await page.selectOption('#historyBranch','');
  await page.getByText('ไข่บ้าน').waitFor();
  await page.fill('#historySearch','1,350');
  assert.equal(await page.locator('#dayEntries li').count(),1);
  await page.fill('#historySearch','รายการรายเดือน');
  assert.equal(await page.locator('#dayEntries li').count(),2);
  await page.selectOption('#historyBranch','GRILL');
  assert.equal(await page.locator('#dayEntries li').count(),1);
  assert.match(await page.locator('#dayEntries').textContent(),/ร้านเนื้อย่าง/);
  assert.equal(await page.locator('#branchMenu').isVisible(),false);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  assert.deepEqual(errors,[]);await page.close();
 }
 {
  const date='2026-12-04',draftKey='BOY_ENTRY_V1:TAWANA:owner:income-draft:'+date;
  const {page,errors}=await setup(browser,'TAWANA',390,{[draftKey]:{values:{incomeOther:'85.10'},revision:0}},true,'','2026-12-04T12:00:00+07:00');
  const row=page.locator('.other-income-row').first();
  assert.equal(await row.getByLabel('จำนวนเงิน').inputValue(),'85.10');
  await row.getByLabel('หมายเหตุ').fill(' รายการเก่า ');
  await page.locator('#addOtherIncome').click();
  const extra=page.locator('.other-income-row').nth(1);
  await extra.getByLabel('หมายเหตุ').fill('อีกรายการ');
  await page.locator('#saveIncome').click();
  assert.match(await page.locator('#incomeError').textContent(),/รายการที่ 2/);
  assert.equal(await page.evaluate(()=>__income),null);
  await page.reload();
  assert.equal(await extra.getByLabel('หมายเหตุ').inputValue(),'อีกรายการ');
  await extra.getByLabel('จำนวนเงิน').fill('4.90');
  await page.locator('#saveIncome').click();
  await page.waitForFunction(()=>__income?.other===90);
  assert.deepEqual(await page.evaluate(()=>__income.other_entries),[{note:'รายการเก่า',amount:85.1},{note:'อีกรายการ',amount:4.9}]);
  assert.deepEqual(errors,[]);await page.close();
 }
 for(const branch of ['TAWANA','BURGER','GRILL','BIGC-CENTRAL-PATTAYA','BIGC-SOUTH-PATTAYA'])for(const width of [390,1440]){
  const{page,errors}=await setup(browser,branch,width),today=await page.locator('#entryDate').inputValue();
  await page.locator('#incomeCard').waitFor({state:['TAWANA','BIGC-CENTRAL-PATTAYA'].includes(branch)?'visible':'hidden'});
  await page.locator('[data-field="receiving_mode"]').waitFor({state:'visible'});
  if(branch==='TAWANA'){
   const p=await page.locator('[data-product]').first().boundingBox();
   assert.ok(p.y+p.height<700,'product should be above draft dock');
   await page.locator('[data-work-section="more"]').click();
   await page.locator('#workMore a[href*="page=receipts"]').waitFor();
   await page.locator('#workMore button').click();
   assert.equal(await page.locator('#branchTitle').textContent(),'ทาวน่า');
  }
  assert.equal(await page.locator('[data-field="receiving_mode"]').isDisabled(),true);
  assert.match(await page.locator('#expenseReceivingLink').getAttribute('href'),new RegExp('branch='+branch+'&page=receipts'));
  await page.locator('#entryDate').fill('2099-06-01');await page.waitForFunction(()=>BOY_FINANCE_ENTRY.state.entryDay==='2099-06-01'&&!BOY_FINANCE_ENTRY.state.switching);await fill(page);
  await page.locator('.entry-line-done').click();assert.equal(await page.locator('.entry-line-body').isVisible(),false);await page.locator('.entry-line-toggle').click();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,branch+' overflow '+width);
  await page.screenshot({path:'/private/tmp/finance-entry-'+branch+'-'+width+'.png',fullPage:true});
  await page.locator('#saveExpenses').click();await page.locator('#confirmEntrySave').click();await page.waitForFunction(()=>window.__saved.length===1);
  assert.equal(await page.locator('#entryDate').inputValue(),'2099-06-01');assert.equal(await page.locator('[data-product]').inputValue(),'');
  await page.locator('#postedExpenseSummary').getByText(/บันทึกแล้ว 1 รายการ/).waitFor();
  assert.equal(await page.evaluate(()=>__saved[0].lines[0].receiving_mode),'delivery');
  assert.equal(await page.evaluate(()=>__saved[0].lines[0].supplier_id),'supplier');
  await page.locator('#entryToday').click();await page.waitForFunction(date=>BOY_FINANCE_ENTRY.state.entryDay===date&&!BOY_FINANCE_ENTRY.state.switching,today);
  await fill(page);await page.locator('#saveExpenses').click();await page.locator('#confirmEntrySave').click();await page.waitForFunction(()=>window.__saved.length===2);
  if(['TAWANA','BIGC-CENTRAL-PATTAYA'].includes(branch)){
   assert.equal(await page.locator('#incomeFields').isHidden(),true);
   await page.locator('#incomeHeading').click();
   await page.locator('#incomeCash').fill('500');
   for(const [i,note,amount] of [[0,'ค่าบริการ','125.25'],[1,'ค่าจัดส่ง','75.50']]){
    await page.locator('#addOtherIncome').click();
    const row=page.locator('.other-income-row').nth(i);
    await row.getByLabel('หมายเหตุ').fill(note);await row.getByLabel('จำนวนเงิน').fill(amount);
   }
   assert.match(await page.locator('#otherIncomeTotal').textContent(),/200.75/);
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,'itemized income overflow '+width);
   await page.locator('#saveIncome').click();await page.waitForFunction(()=>document.querySelector('#incomeCard').classList.contains('saved'));
   assert.equal(await page.evaluate(()=>__income.other),200.75);
   assert.equal(await page.locator('#incomeFields').isVisible(),false);assert.equal(await page.evaluate(()=>__saved.length),2);
   await page.locator('#incomeHeading').click();
   assert.equal(await page.locator('.other-income-row').nth(1).getByLabel('หมายเหตุ').inputValue(),'ค่าจัดส่ง');
   await page.locator('.other-income-row').nth(1).getByRole('button').click();
   await page.locator('#incomeCash').fill('600');await page.locator('#saveIncome').click();await page.waitForFunction(()=>window.__income.cash===600);assert.equal(await page.evaluate(()=>__saved.length),2);
   assert.equal(await page.evaluate(()=>__income.other),125.25);
  }
  await page.locator('[data-view="history"]').click();await page.locator('#historyDate').fill('2099-06-01');await page.locator('#reloadDay').click();await page.locator('#dayEntries .day-bill').waitFor();
  assert.equal(await page.locator('#dayEntries .day-bill li').count(),1);assert.match(await page.locator('#dayEntries .day-bill').textContent(),/แตงโม/);
  if(['TAWANA','BIGC-CENTRAL-PATTAYA'].includes(branch)){
   assert.match(await page.locator('.day-other-income').textContent(),/ค่าบริการ.*125.25/);
   await page.locator('#daySummary button').click();assert.equal(await page.locator('#historyIncomeDialog').isVisible(),true);
   assert.equal(await page.locator('#historyIncomeDialog #entryLines').count(),0);assert.equal(await page.locator('#incomeDate').inputValue(),'2099-06-01');
   if(branch==='TAWANA'&&width===390)await page.screenshot({path:'/private/tmp/finance-history-income-390.png'});
   await page.locator('#incomeCash').fill('700');await page.locator('#saveIncome').click();await page.waitForFunction(()=>!document.querySelector('#historyIncomeDialog').open);
   assert.equal(await page.locator('#historyView').isVisible(),true);assert.equal(await page.locator('#entryView').isVisible(),false);assert.equal(await page.evaluate(()=>__saved.length),2);
  }else assert.equal(await page.locator('#daySummary button').count(),0,'POS income must not be editable');
  if(branch==='TAWANA'&&width===390)await page.screenshot({path:'/private/tmp/finance-history-390.png',fullPage:true});
  await page.locator('#addDayExpense').click();await page.waitForFunction(()=>BOY_FINANCE_ENTRY.state.entryDay==='2099-06-01'&&!BOY_FINANCE_ENTRY.state.switching);assert.equal(await page.locator('#entryDate').inputValue(),'2099-06-01');
  assert.equal(await page.locator('[data-product]').inputValue(),'');assert.equal(await page.evaluate(()=>__saved.length),2);
  await page.locator('[data-view="entry"]').click();assert.equal(await page.locator('[data-product]').inputValue(),'');
  await page.locator('#branchMenu').click();assert.equal(await page.locator('#expenseNavigation a[href^="expenses.html?branch="]').count(),5);
  assert.equal(await page.locator('#expenseNavigation').getByRole('link',{name:'ค่าใช้จ่ายบ้าน'}).getAttribute('href'),'household-expenses.html?v=20261213-unified');
  assert.deepEqual(errors,[]);await page.close();console.log(branch+' '+width+': separate saves, posting date, delivery, history and layout passed');
 }
 {
  const day1='2099-11-30',day2='2099-12-01';
  const {page,errors}=await setup(browser,'TAWANA',390);
  const selectDay=async date=>{await page.locator('#entryDate').fill(date);await page.waitForFunction(d=>BOY_FINANCE_ENTRY.state.entryDay===d&&!BOY_FINANCE_ENTRY.state.switching,date);};
  await page.evaluate(d=>__publicBills[d]=[{id:'previous',status:'confirmed',total_amount:100,lines:Array.from({length:10},(_,i)=>({description:'เดิม '+(i+1),amount:10}))}],day1);
  await selectDay(day1);
  await page.locator('#postedExpenseSummary').getByText(/บันทึกแล้ว 10 รายการ/).waitFor();
  await page.locator('.posted-details summary').click();await page.locator('#postedExpenseLines .day-bill li').last().waitFor();assert.equal(await page.locator('#postedExpenseLines .day-bill li').count(),10);
  assert.equal(await page.locator('#addEntryLineTop').count(),0);await page.locator('#addEntryLine').click();
  await fill(page);await page.locator('#addEntryLine').click();await fill(page,1);
  await page.locator('#entryNext').click();await page.waitForFunction(d=>BOY_FINANCE_ENTRY.state.entryDay===d&&!BOY_FINANCE_ENTRY.state.switching,day2);
  await page.locator('#postedExpenseSummary').getByText(/ยังไม่มีรายจ่าย/).waitFor();
  assert.equal(await page.locator('[data-product]').inputValue(),'');
  await fill(page);
  await page.locator('#entryPrev').click();await page.waitForFunction(d=>BOY_FINANCE_ENTRY.state.entryDay===d&&!BOY_FINANCE_ENTRY.state.switching,day1);
  assert.equal(await page.locator('#entryLines .expense-card').count(),2);
  assert.match(await page.locator('#saveExpenses').textContent(),/บันทึก 2 รายการ.*30/);
  await page.locator('#saveExpenses').click();await page.locator('#confirmEntrySave').click();
  await page.locator('#postedExpenseSummary').getByText(/บันทึกแล้ว 12 รายการ/).waitFor();
  assert.equal(await page.evaluate(()=>__saved[0].lines.length),2);
  assert.equal(await page.evaluate(d=>__publicBills[d][0].lines.length,day1),10);
  assert.equal(await page.locator('#entryDate').inputValue(),day1);
  await selectDay(day2);assert.equal(await page.locator('[data-product]').inputValue(),'แตงโม');
  const serverDrafts=await page.evaluate(()=>structuredClone(__drafts));
  await page.addInitScript(drafts=>{Object.defineProperty(window,'__drafts',{configurable:true,get:()=>drafts,set:()=>{}});},serverDrafts);
  await page.reload();await page.waitForFunction(()=>BOY_FINANCE_ENTRY.state.draftLoaded);
  assert.equal(await page.locator('#entryDate').inputValue(),day2);
  assert.equal(await page.locator('[data-product]').inputValue(),'แตงโม');
  assert.deepEqual(errors,[]);await page.close();
  console.log('selected date: 10 old lines stay untouched, 2 append together, alternate draft survives reload');
 }
 const draftKey='BOY_ENTRY_V1:TAWANA:owner:draft',pendingKey='BOY_ENTRY_V1:TAWANA:owner:pending';
 const seedDraft={revision:4,dirty:true,data:{date:'2026-11-23',lines:[{description:'ร่างที่ยังไม่ได้โหลด',line_total:72}]}};
 const seedPending={date:'2026-11-23',id:'original',lines:[{description:'รายการรอยืนยัน',line_total:32}]};
 const slow=await setup(browser,'TAWANA',390,{[draftKey]:seedDraft,[pendingKey]:seedPending},true,'',null,null,true);
 await slow.page.locator('#workNav a[href="stock.html"]').waitFor();
 assert.equal(await slow.page.evaluate(()=>BOY_FINANCE_ENTRY.state.draftLoaded),false);
 await slow.page.evaluate(()=>dispatchEvent(new Event('pagehide')));
 await slow.page.locator('#workNav a[href="stock.html"]').click();await slow.page.waitForURL('**/stock.html');
 assert.equal(await slow.page.evaluate(k=>localStorage.getItem(k),draftKey),JSON.stringify(seedDraft));
 assert.equal(await slow.page.evaluate(k=>localStorage.getItem(k),pendingKey),JSON.stringify(seedPending));
 assert.deepEqual(slow.errors,[]);await slow.page.close();
 console.log('task navigation: local draft and exact pending save untouched during delayed startup');
 let{page}=await setup(browser,'TAWANA',390);await fill(page);await page.evaluate(()=>window.__fail=true);
 await page.locator('#saveExpenses').click();await page.locator('#confirmEntrySave').click();await page.waitForFunction(()=>document.querySelector('#saveExpenses').textContent.includes('ลองส่ง'));
 assert.equal(await page.locator('#entryLines').getAttribute('inert'),'');const first=await page.evaluate(()=>__calls.find(x=>x.name==='record_finance_expenses').args.payload);
 assert.match(await page.locator('#entryReviewError').textContent(),/ข้อมูลยังอยู่/);
 await page.locator('#confirmEntrySave').click();await page.waitForFunction(()=>__saved.length===1);assert.deepEqual(await page.evaluate(()=>__saved[0]),first);
 await page.getByText(/บันทึกรายจ่ายแล้ว 1 รายการ · ต้นทุน Big C กำลังอัปเดต/).first().waitFor();await page.close();
 console.log('statement timeout: durable exact retry and separate cost status passed');
 for(const branch of ['TAWANA','BURGER','GRILL','BIGC-CENTRAL-PATTAYA','BIGC-SOUTH-PATTAYA']){
  ({page}=await setup(browser,branch,390));
  assert.equal(await page.locator('[data-field="quantity"]').isVisible(),true,'quantity must be visible before selection');
  await page.locator('[data-field="quantity"]').fill('3');
  await page.locator('[data-product]').fill('ขนมปัง');
  await page.locator('.entry-product-choice').filter({hasText:'ขนมปังยี่ห้อทดสอบ'}).tap();
  assert.equal(await page.locator('[data-field="quantity"]').inputValue(),'3');
  assert.equal(await page.locator('[data-field="unit_id"]').inputValue(),'pack');
  assert.match(await page.locator('.entry-product-status').textContent(),/ขนมปังรวม/);
  await page.locator('[data-field="receiving_mode"]').selectOption('delivery');await page.locator('[data-field="line_total"]').fill('100');
  const mapped=await page.evaluate(()=>BOY_FINANCE_ENTRY.payloadLines()[0]);
  assert.equal(mapped.expense_item_id,'mapped-exp');assert.equal(mapped.quantity,3);assert.equal(mapped.receiving_mode,'delivery');
  await page.locator('[data-product]').fill('ไม่พบสินค้าในฐาน');
  await page.locator('#saveExpenses').click();assert.match(await page.locator('#entryNotice').textContent(),/เลือกประเภทหลัก/);
  assert.equal(await page.evaluate(()=>__calls.filter(x=>x.name==='record_finance_expenses').length),0);
  await page.locator('[data-field="category_id"]').selectOption('cat');
  await page.locator('[data-product]').fill('แก้ชื่อรายจ่ายทั่วไป');
  await page.locator('[data-field="line_total"]').fill('105');
  assert.equal(await page.locator('[data-field="category_id"]').inputValue(),'cat');
  assert.equal(await page.locator('.entry-product-choices').isHidden(),true);
  assert.match(await page.locator('.entry-product-status').textContent(),/รายจ่ายทั่วไป · ไม่เพิ่มสต็อก/);
  const generic=await page.evaluate(()=>BOY_FINANCE_ENTRY.payloadLines()[0]);
  assert.equal(generic.custom_expense,true);assert.equal(generic.item_id,null);
  assert.equal(generic.expense_item_id,null);assert.equal(generic.receiving_mode,'immediate');
  assert.equal(generic.unit_id,null);
  await page.locator('#saveExpenses').click();await page.locator('#entryReview').waitFor({state:'visible'});
  await page.locator('#cancelEntryReview').click();
  await page.locator('[data-product]').fill('ชื่อซ้ำ');
  await page.locator('#saveExpenses').click();assert.match(await page.locator('#entryNotice').textContent(),/เลือกสินค้าจากรายการแนะนำ/);
  await page.locator('[data-product]').fill('ชื่อซ้ำ');await page.locator('.entry-product-choice').filter({hasText:'ITEM-DUP-B'}).tap();
  assert.equal(await page.evaluate(()=>BOY_FINANCE_ENTRY.state.lines[0].item_id),'duplicate-b');
  await page.locator('[data-product]').fill('แก้ว');await page.locator('.entry-product-choice').filter({hasText:'ITEM-CUP'}).tap();
  assert.equal(await page.locator('[data-field="category_id"]').inputValue(),'pack-cat');assert.equal(await page.locator('[data-field="subcategory_id"]').inputValue(),'pack-sub');
  await page.locator('[data-product]').fill('ส้ม');assert.equal(await page.locator('[data-field="category_id"]').inputValue(),'');assert.equal(await page.locator('[data-field="subcategory_id"]').inputValue(),'');
  await page.locator('.entry-product-choice').filter({hasText:'ITEM-ORANGE'}).tap();
  assert.equal(await page.locator('[data-field="category_id"]').inputValue(),'cat');assert.equal(await page.locator('[data-field="subcategory_id"]').inputValue(),'sub');
  const orange=await page.evaluate(()=>BOY_FINANCE_ENTRY.payloadLines()[0]);assert.equal(orange.category_id,'cat');assert.equal(orange.subcategory_id,'sub');
  if(branch==='TAWANA')await page.screenshot({path:'/private/tmp/finance-orange-category-390.png',fullPage:true});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  await page.close();console.log(branch+': typed expenses without an extra tap, touch picker, pooled stock and duplicate names passed');
 }
 ({page}=await setup(browser,'GRILL',390));await fill(page);
 await page.locator('[data-field="subcategory_id"]').selectOption('__add_category__');await page.locator('#expenseCategoryDialog [name="name"]').fill('เพิ่มจากฟอร์ม');
 await page.locator('#expenseCategoryDialog [type="submit"]').click();await page.waitForFunction(()=>document.querySelector('[data-field="subcategory_id"]').value==='created-sub');
 await page.locator('.is-investment').check();await page.locator('.investment-project').fill('โครงการทดสอบ');await page.locator('.investment-category').selectOption('construction');
 assert.equal(await page.evaluate(()=>BOY_FINANCE_ENTRY.payloadLines()[0].expense_class),'capital');
 assert.equal(await page.evaluate(()=>BOY_FINANCE_ENTRY.payloadLines()[0].project_name),'โครงการทดสอบ');
 await page.locator('.is-investment').uncheck();assert.equal(await page.evaluate(()=>BOY_FINANCE_ENTRY.payloadLines()[0].expense_class),'operating');
 assert.equal(await page.evaluate(()=>BOY_FINANCE_ENTRY.payloadLines()[0].subcategory_id),'created-sub');
 await page.close();console.log('inline category ID and investment enable/disable payloads passed');
 ({page}=await setup(browser,'BIGC-SOUTH-PATTAYA',390));await fill(page);
 await page.locator('#addEntryLine').click();const construction=page.locator('.expense-card').last();
 const investmentToggle=construction.getByRole('checkbox',{name:'เงินลงทุน / ก่อสร้าง'});
 assert.equal(await investmentToggle.isVisible(),true);assert.equal(await investmentToggle.isChecked(),false);
 await investmentToggle.check();await construction.getByLabel('รายการเงินลงทุน').fill('ค่าเดินสายไฟ');
 assert.equal(await construction.getByLabel('ชื่อโครงการ (ไม่บังคับ)').inputValue(),'');
 await construction.locator('[data-field="line_total"]').fill('500');
 await page.locator('#saveExpenses').click();await construction.getByText('เลือกหมวดลงทุน: ค่าเดินสายไฟ').waitFor();
 await construction.locator('.investment-category').selectOption('construction');
 assert.equal(await construction.locator('[data-product], [data-field="receiving_mode"], [data-field="category_id"]').count(),0);
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
 await page.locator('#saveExpenses').click();await page.locator('#confirmEntrySave').click();await page.waitForFunction(()=>window.__saved.length===1);
 const batch=await page.evaluate(()=>__saved[0]);assert.equal(batch.branch_code,'BIGC-SOUTH-PATTAYA');
 assert.deepEqual(batch.lines.map(x=>[x.expense_class,x.receiving_mode,x.item_id,x.investment_category||'']),[['operating','delivery','fruit',''],['capital','immediate',null,'construction']]);
 assert.equal(batch.lines[1].project_name||'','');
 await page.close();console.log('BigC South: unnamed construction saves separately; category still required and normal purchase intact');
 const seed={'BOY_ENTRY_V1:TAWANA:owner:draft':{revision:-1,dirty:true,data:{date:'2099-01-01',lines:[{id:'old',description:'ร่างห้ามหาย',line_total:20}]}},'BOY_TAWANA_DRAFT_2099-01-01':{exp:[{i:'เก่าห้ามหาย'}]}};
 ({page}=await setup(browser,'TAWANA',390,seed));assert.equal(await page.locator('#recoveryPanel').isVisible(),true);assert.equal(await page.locator('#legacyRecovery').isVisible(),true);assert.equal(await page.locator('[data-product]').inputValue(),'ร่างห้ามหาย');
 await page.locator('#compareDrafts').click();await page.locator('#useCloudDraft').click();await page.waitForFunction(()=>document.querySelector('#recoveryPanel').hidden);
 assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('BOY_ENTRY_V1:TAWANA:owner:backups'))[0].data.lines[0].description),'ร่างห้ามหาย');
 assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('BOY_TAWANA_DRAFT_2099-01-01')).exp[0].i),'เก่าห้ามหาย');await page.close();console.log('conflict: backup and untouched legacy draft passed');
 const staleCatalog=JSON.parse(JSON.stringify(catalog));staleCatalog.items.find(x=>x.id==='fruit').category_id='pack-cat';
 ({page}=await setup(browser,'TAWANA',390,{'BOY_ENTRY_V1:TAWANA:owner:catalog':{data:staleCatalog,at:Date.now()}},true,'&view=history&date=2099-06-01'));
 assert.equal(await page.locator('#historyView').isVisible(),true);assert.equal(await page.locator('#historyDate').inputValue(),'2099-06-01');
 assert.equal(await page.evaluate(()=>__calls.find(x=>x.name==='get_daily_catalog').args.known_version),null,'old-shaped cache must revalidate in one request');
 await page.locator('#addDayExpense').click();await fill(page);assert.equal(await page.locator('[data-field="category_id"]').inputValue(),'cat');
 await page.locator('[data-view="history"]').click();await page.locator('#historyDate').fill('2099-06-02');await page.locator('#reloadDay').click();await page.locator('#addDayExpense').click();
 await page.waitForFunction(()=>BOY_FINANCE_ENTRY.state.entryDay==='2099-06-02'&&!BOY_FINANCE_ENTRY.state.switching);
 assert.equal(await page.locator('[data-product]').inputValue(),'');
 await page.locator('#otherExpenseDrafts button').click();await page.waitForFunction(()=>BOY_FINANCE_ENTRY.state.entryDay==='2099-06-01'&&!BOY_FINANCE_ENTRY.state.switching);
 assert.equal(await page.locator('[data-product]').inputValue(),'แตงโม');
 await page.close();console.log('history deep link, old cache upgrade and date-bound draft passed');
 for(const branch of ['TAWANA','BURGER','GRILL','BIGC-CENTRAL-PATTAYA','BIGC-SOUTH-PATTAYA']){
  const draftKey='BOY_ENTRY_V1:'+branch+':owner:draft',pendingKey='BOY_ENTRY_V1:'+branch+':owner:pending';
  for(const partial of [false,true]){
   const draft={revision:0,dirty:true,data:{date:'2026-11-23',lines:[{id:'midnight',description:partial?'ยังไม่ส่ง':'',quantity:partial?'3':'',line_total:partial?'100':''}]}};
   ({page}=await setup(browser,branch,390,{[draftKey]:draft},true,'','2026-11-23T16:59:00Z'));
   assert.equal(await page.locator('#entryDate').inputValue(),'2026-11-23');
   const original=await page.evaluate(()=>JSON.stringify(BOY_FINANCE_ENTRY.state.lines));
   const calls=await page.evaluate(()=>__calls.length);
   await page.clock.setFixedTime(new Date('2026-11-23T17:01:00Z'));
   await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
   await page.waitForFunction(date=>BOY_FINANCE_ENTRY.state.entryDay===date&&!BOY_FINANCE_ENTRY.state.switching,partial?'2026-11-23':'2026-11-24');
   if(partial)assert.equal(await page.evaluate(()=>JSON.stringify(BOY_FINANCE_ENTRY.state.lines)),original);
   assert.equal(await page.evaluate(n=>__calls.slice(n).every(x=>['get_finance_entry_sync_version','get_finance_entry_workspace','get_branch_finance_day'].includes(x.name)),calls),true,'midnight wake must not post or reload catalog');
   await page.reload();await page.waitForFunction(()=>window.BOY_FINANCE_ENTRY?.state.catalog&&document.querySelector('.expense-card'));
   await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
   assert.equal(await page.locator('#entryDate').inputValue(),partial?'2026-11-23':'2026-11-24');
   assert.equal(await page.locator('[data-product]').inputValue(),partial?'ยังไม่ส่ง':'');
   assert.equal(await page.evaluate(()=>__saved.length),0);await page.close();
  }
  const pending={request_id:'exact-old-request',date:'2026-11-23',lines:[{id:'queued',description:'รอยืนยัน',line_total:100}]};
  ({page}=await setup(browser,branch,390,{[pendingKey]:pending},true,'','2026-11-23T17:01:00Z'));
  assert.equal(await page.locator('#entryDate').inputValue(),'2026-11-23');
  assert.deepEqual(await page.evaluate(k=>JSON.parse(localStorage.getItem(k)),pendingKey),pending);
  assert.equal(await page.evaluate(()=>__saved.length),0);await page.close();
  console.log(branch+': midnight empty rollover, retained draft reload and untouched exact pending request passed');
 }
 const partialSeed={'BOY_ENTRY_V1:TAWANA:owner:draft':{revision:0,dirty:true,data:{date:'2026-11-23',lines:[{id:'quantity-only',quantity:'3'}]}}};
 ({page}=await setup(browser,'TAWANA',390,partialSeed,true,'&view=history&date=2026-11-24','2026-11-23T17:01:00Z'));
 await page.locator('#addDayExpense').click();await page.waitForFunction(()=>BOY_FINANCE_ENTRY.state.entryDay==='2026-11-24'&&!BOY_FINANCE_ENTRY.state.switching);
 assert.equal(await page.locator('[data-field="quantity"]').inputValue(),'');
 await page.locator('#otherExpenseDrafts button').click();await page.waitForFunction(()=>BOY_FINANCE_ENTRY.state.entryDay==='2026-11-23'&&!BOY_FINANCE_ENTRY.state.switching);
 assert.equal(await page.locator('[data-field="quantity"]').inputValue(),'3');
 await page.close();console.log('quantity-only partial draft cannot be redated by history navigation');
 {const shared={revision:6,data:{date:'2026-11-23',lines:Array.from({length:6},(_,i)=>({id:'shared-'+i,description:'เดิม '+(i+1),line_total:'10',custom_expense:true,category_id:'cat',expanded:false}))}};
 const backend=async(name,args)=>{
  if(name==='get_finance_entry_sync_version')return{data:{revision:shared.revision}};
  if(name==='get_finance_entry_workspace')return{data:{branch_id:'branch',revision:shared.revision,data:structuredClone(shared.data),revenue_mode:'manual'}};
  if(args.payload.expected_revision!==shared.revision)return{error:{code:'P0001',message:'ร่างถูกแก้จากอีกเครื่อง'}};
  shared.data=structuredClone(args.payload.data);return{data:{revision:++shared.revision}};
 };
 const first=await setup(browser,'TAWANA',390,{},true,'',null,backend),second=await setup(browser,'TAWANA',390,{},true,'',null,backend);
 await first.page.locator('#addEntryLine').click();await first.page.locator('[data-product]').last().fill('น้ำแข็ง');await first.page.locator('[data-field="line_total"]').last().fill('105');
 await first.page.locator('.entry-line-done').last().click();await first.page.waitForFunction(()=>document.querySelector('#draftState').textContent==='ร่างตรงกับฐานกลาง');
 assert.equal(shared.data.lines.length,7,'Done must commit draft immediately, without business posting');
 await second.page.locator('#refreshDraft').click();await second.page.waitForFunction(()=>BOY_FINANCE_ENTRY.state.lines.length===7);
 assert.equal(await second.page.locator('.entry-line-toggle').last().textContent(),'7. น้ำแข็ง105.00');
 assert.equal(await second.page.evaluate(()=>__calls.filter(x=>x.name==='get_daily_catalog').length),1,'refresh must not reload catalog');
 const reads=await second.page.evaluate(()=>__calls.filter(x=>x.name==='get_finance_entry_workspace').length);
 await second.page.locator('#refreshDraft').click();await second.page.waitForFunction(()=>!BOY_FINANCE_ENTRY.state.refreshing);
 assert.equal(await second.page.evaluate(()=>__calls.filter(x=>x.name==='get_finance_entry_workspace').length),reads,'unchanged revisions do not download full drafts');
 await second.page.locator('.entry-line-toggle').last().click();await second.page.locator('[data-field="note"]').last().fill('งานที่กำลังพิมพ์ห้ามทับ');
 shared.data.lines.push({id:'remote-8',description:'รายการอีกเครื่อง',line_total:'20'});shared.revision++;
 await second.page.locator('#refreshDraft').click();await second.page.waitForFunction(()=>BOY_FINANCE_ENTRY.state.conflict);
 assert.equal(await second.page.locator('[data-field="note"]').last().inputValue(),'งานที่กำลังพิมพ์ห้ามทับ');assert.equal(shared.data.lines.length,8);
 await second.page.locator('#compareDrafts').click();await second.page.locator('#useCloudDraft').click();await second.page.waitForFunction(()=>BOY_FINANCE_ENTRY.state.lines.length===8);
 assert.match(await second.page.evaluate(()=>JSON.stringify(JSON.parse(localStorage.getItem('BOY_ENTRY_V1:TAWANA:owner:backups')))),/งานที่กำลังพิมพ์ห้ามทับ/);
 assert.equal(await first.page.evaluate(()=>__saved.length),0);assert.equal(await second.page.evaluate(()=>__saved.length),0);
 await first.page.close();await second.page.close();console.log('two-device shared draft: immediate Done, pull, conflict and backup passed');}
 const invalidSeed={'BOY_ENTRY_V1:TAWANA:owner:draft':{revision:0,dirty:true,data:{date:'2026-11-23',lines:[{id:'missing-category',description:'ชิฟฟ่อนใบเตย',line_total:'63',custom_expense:true,expanded:false}]}}};
 ({page}=await setup(browser,'TAWANA',390,invalidSeed));await page.locator('#saveExpenses').click();
 assert.equal(await page.locator('.entry-line-body').isVisible(),true);assert.match(await page.locator('.entry-line-error').textContent(),/เลือกประเภทหลัก.*ชิฟฟ่อนใบเตย/);
 assert.match(await page.locator('#entrySaveNotice').textContent(),/ชิฟฟ่อนใบเตย/);assert.equal(await page.locator('#entryReview').isVisible(),false);
 await page.screenshot({path:'/private/tmp/finance-entry-error-390.png',fullPage:true});
 await page.locator('[data-field="category_id"]').selectOption('cat');await page.locator('#saveExpenses').click();assert.equal(await page.locator('#entryReview').isVisible(),true);
 assert.equal(await page.evaluate(()=>__saved.length),0);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
 await page.screenshot({path:'/private/tmp/finance-entry-validation-390.png',fullPage:true});await page.close();console.log('collapsed invalid row opens with visible error; corrected category reaches review without posting');
 ({page}=await setup(browser,'BURGER',390,{},false));
 assert.equal(await page.locator('.entry-shell').isVisible(),false);
 assert.equal(await page.evaluate(()=>document.documentElement.dataset.financeReady),undefined);
 assert.equal(await page.evaluate(()=>__calls.length),0);
 await page.close();console.log('auth pending: no private content or branch requests before authorization');
}finally{await browser.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
