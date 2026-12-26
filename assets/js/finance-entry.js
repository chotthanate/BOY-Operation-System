(() => {
 'use strict';
 const $=s=>document.querySelector(s), query=new URLSearchParams(location.search);
 let branch=window.BOY_BRANCHES.get(query.get('branch')||'TAWANA');
 const today=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Bangkok'}).format(new Date());
 const money=v=>Number(v||0).toLocaleString('th-TH',{minimumFractionDigits:2,maximumFractionDigits:2});
 const read=(k,f=null)=>{try{return JSON.parse(localStorage.getItem(k)||'null')??f;}catch{return f;}};
 const write=(k,v,optional=false)=>{
  try{if(window.BOY_SESSION_STORAGE?.saveLocal)return window.BOY_SESSION_STORAGE.saveLocal(k,JSON.stringify(v),optional);localStorage.setItem(k,JSON.stringify(v));return true;}
  catch(error){if(optional)return false;throw Error('พื้นที่เก็บร่างในเบราว์เซอร์ไม่พร้อม ยังไม่ได้ส่งรายการ กรุณาลองใหม่');}
 };
 const state={client:null,session:null,catalog:null,branchId:null,revision:0,lines:[],draftLoaded:false,dirty:false,busy:false,conflict:false,save:Promise.resolve(),timer:0,started:false,observedDay:today(),income:null,incomeRevision:0,incomeConflict:false,dayCache:new Map(),parkedSaves:new Map(),cloudDates:new Set()};
 const key=s=>'BOY_ENTRY_V1:'+branch.code+':'+state.session.user.id+':'+s;
 const line=()=>({id:crypto.randomUUID(),description:'',item_id:null,expense_item_id:null,category_id:'',subcategory_id:'',quantity:'',unit_id:'',line_total:'',supplier_name:'',note:'',payment_method:'cash',receiving_mode:'immediate',expanded:true,is_investment:query.get('investment')==='1'});
 const node=(tag,attrs={},children=[])=>{const n=document.createElement(tag);Object.entries(attrs).forEach(([k,v])=>{if(k==='text')n.textContent=v;else if(k==='class')n.className=v;else if(k==='hidden')n.hidden=v;else n.setAttribute(k,v);});children.filter(Boolean).forEach(c=>n.append(c));return n;};
 const button=(text,cls,action)=>{const b=node('button',{type:'button',class:cls,text});b.onclick=action;return b;};
 const notice=text=>{for(const id of ['entryNotice','entrySaveNotice','entryReviewError']){const n=$('#'+id);n.textContent=text;n.hidden=!text;}};
 const isDate=value=>/^\d{4}-\d{2}-\d{2}$/.test(value||'')&&Number.isFinite(Date.parse(value));
 const snapshot=()=>({date:state.entryDay||$('#entryDate').value,lines:state.lines});
 const dateArgs=date=>({branch_code:branch.code,target_date:date});
 const dayDraftKey=date=>key('draft:'+date);
 const readPending=(date=state.entryDay)=>{const legacy=read(key('pending'));return read(key('pending:'+date))||(legacy?.date===date?legacy:null);};
 const pendingKey=(date=state.entryDay)=>read(key('pending'))?.date===date?key('pending'):key('pending:'+date);
 function localSave(){if(!state.session||!state.draftLoaded)return;write(dayDraftKey(state.entryDay),{revision:state.revision,data:snapshot(),dirty:state.dirty,...(state.reviewOnly?{reviewOnly:true}:{})});}
 function localDays(){
  const prefix=key('draft:'), out=[];
  for(const k of Object.keys(localStorage)){
   const date=k.startsWith(prefix)?k.slice(prefix.length):null, draft=date&&read(k);
   if(isDate(date)&&hasExpenseEntries(draft?.data||{}))out.push(date);
  }
  return out.sort().reverse();
 }
 function showDraftDates(){
  if(!state.session||!state.draftLoaded)return;
  const dates=new Set([...localDays(),...(state.cloudDates||[]),...(state.legacyLocal&&!read(dayDraftKey(state.legacyLocal.data.date))?[state.legacyLocal.data.date]:[])]);
  const prefix=key('pending:');
  for(const k of Object.keys(localStorage))if(k.startsWith(prefix)&&isDate(k.slice(prefix.length)))dates.add(k.slice(prefix.length));
  if(isDate(read(key('pending'))?.date))dates.add(read(key('pending')).date);
  const list=$('#otherExpenseDrafts');list.replaceChildren(...[...dates].filter(d=>d!==state.entryDay).sort().reverse().map(d=>button((readPending(d)?'รอส่ง ':'ร่าง ')+shortDay(d),'entry-secondary',()=>switchExpenseDay(d))));
  list.hidden=!list.childElementCount;
 }
 const shortDay=date=>isDate(date)?new Intl.DateTimeFormat('th-TH',{day:'numeric',month:'short',timeZone:'Asia/Bangkok'}).format(new Date(date+'T12:00:00Z')):date;
 function beforeNavigate(){
  if(state.busy||state.switching){notice('กรุณารอสักครู่ก่อนเปลี่ยนหน้า');return false;}
  if(!state.draftLoaded)return true;
  try{document.activeElement?.blur();localSave();}catch(error){showError(error);return false;}
  if(state.dirty&&!state.conflict)void saveDraft().catch(showError);
  return true;
 }
 function backups(){
  const saved=read(key('backups'),[]);$('#backupPanel').hidden=!saved.length;$('#backupList').replaceChildren();
  saved.forEach((b,i)=>$('#backupList').append(button(new Date(b.at).toLocaleString('th-TH')+' · '+(b.data.lines||[]).length+' รายการ','entry-secondary',()=>{
   if(state.busy||state.switching)return notice('รอให้ระบบทำงานเสร็จก่อนเปิดร่างสำรอง');
   if(!confirm('เก็บสำเนาร่างปัจจุบัน แล้วเปิดร่างสำรองนี้หรือไม่?'))return;
   void (async()=>{await switchExpenseDay(b.data.date);if(state.entryDay!==b.data.date||readPending())return;
    backup(snapshot());useDraft(b.data,true);state.dirty=true;state.reviewOnly=true;localSave();render();notice('เปิดสำเนาในเครื่องแล้ว กรุณาตรวจประวัติก่อนส่ง');
   })().catch(showError);
  })));
 }
 function backup(...drafts){
  const rows=read(key('backups'),[]);
  for(const data of drafts)if(hasExpenseEntries(data)&&!rows.some(b=>comparableDraft(b.data)===comparableDraft(data)))
   rows.push({at:new Date().toISOString(),data:JSON.parse(JSON.stringify(data))});
  write(key('backups'),rows);backups();
 }
 function hasExpenseEntries(data){
  // Partial input is still a draft; UI-only state and a blank card are not.
  return (data.lines||[]).some(row=>['description','quantity','purchase_price','line_total','supplier_name','note','item_id','expense_item_id','category_id','subcategory_id','unit_id','project_name','investment_category'].some(k=>String(row[k]??'').trim()!=='')||row.is_investment||row.payment_method&&row.payment_method!=='cash'||row.receiving_mode&&row.receiving_mode!=='immediate');
 }
 function draftPostingDate(data,currentDay,preserveDate=false){return preserveDate||hasExpenseEntries(data)?data.date||currentDay:currentDay;}
 function useDraft(data,preserveDate=false){state.entryDay=draftPostingDate(data,today(),preserveDate);$('#entryDate').value=state.entryDay;state.lines=Array.isArray(data.lines)&&data.lines.length?data.lines.map(x=>({...line(),...x})): [line()];}
 function checkExpenseDay(){
  if(!state.session||!state.catalog)return;
  const current=today();if(state.observedDay===current)return;
  // Do not consume the day change while an exact request or conflict is open.
  if(state.busy||state.switching||state.conflict||readPending()||$('#entryReview').open||$('#draftCompare').open||$('#purchaseUnitDialog').open)return;
  state.observedDay=current;
  if(hasExpenseEntries(snapshot()))return;
  void switchExpenseDay(current);
 }
 async function rpc(name,args){
  if(!navigator.onLine)throw Error('ออฟไลน์ · ข้อมูลยังเก็บอยู่ในเครื่อง');
  let timer;const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('ใช้เวลานานเกินไป · ข้อมูลยังอยู่ กดลองส่งอีกครั้งเพื่อตรวจผล')),20000);});
  let response;try{response=await Promise.race([state.client.schema('boy_central').rpc(name,args),timeout]);}finally{clearTimeout(timer);}
  const {data,error}=response;
  if(error){const timedOut=error.code==='57014'||/statement timeout/i.test(error.message||'');
   const e=Error(timedOut?'บันทึกใช้เวลานานเกินไป · ข้อมูลยังอยู่ กดลองส่งอีกครั้ง':error.message);
   e.definitive=!!error.code&&!timedOut;throw e;}return data;
 }
 async function catalog(force=false){
  const cached=read(key('catalog'));
  // Validate the version once on opening; unchanged catalogs return metadata only.
  const data=await rpc('get_daily_catalog',{target_branch_code:branch.code,known_version:!force&&cached?.schema===2?cached.data.version:null});
  const result=data.not_modified?cached.data:data;write(key('catalog'),{schema:2,data:result,at:Date.now()},true);return result;
 }
 function changed(){if(!state.draftLoaded||state.busy||state.switching)return;state.dirty=true;localSave();updateTotal();$('#draftState').textContent='เก็บในเครื่องแล้ว';clearTimeout(state.timer);state.timer=setTimeout(()=>saveDraft().catch(showError),1500);}
 let supplierTarget;
 function supplierOptions(){
  $('#entrySupplierOptions').replaceChildren(...state.catalog.suppliers.map(x=>node('option',{value:x.name})));
 }
 function openSupplier(row){
  if(state.busy||state.switching)return;
  localSave();supplierTarget={date:state.entryDay,id:row.id};
  $('#supplierFrame').src='master-data.html?entity=suppliers&quick=supplier';
  $('#supplierDialog').showModal();
 }
 $('#closeSupplierDialog').onclick=()=>$('#supplierDialog').close();
 $('#supplierDialog').addEventListener('close',()=>{supplierTarget=null;$('#supplierFrame').removeAttribute('src');});
 window.addEventListener('message',async e=>{
  if(e.origin!==location.origin||e.source!==$('#supplierFrame').contentWindow||!supplierTarget||!$('#supplierDialog').open)return;
  if(e.data?.type==='boy-supplier-cancel'){$('#supplierDialog').close();return;}
  if(e.data?.type!=='boy-supplier-saved'||typeof e.data.name!=='string'||!e.data.name)return;
  const target=supplierTarget;$('#supplierDialog').close();
  try{
   const next=await catalog(true);state.catalog.suppliers=next.suppliers;supplierOptions();
   const row=state.entryDay===target.date&&!state.switching&&!state.busy&&state.lines.find(l=>l.id===target.id);
   const matches=next.suppliers.filter(s=>s.name.trim().toLocaleLowerCase('th')===e.data.name.trim().toLocaleLowerCase('th'));
   if(row&&matches.length===1){row.supplier_name=matches[0].name;changed();render();}
   notice(matches.length===1?'เพิ่มซัพพลายเออร์แล้ว':'บันทึกในข้อมูลกลางแล้ว · ตรวจชื่อผู้ขายในรายการ');
  }catch(e){notice('เพิ่มในข้อมูลกลางแล้ว แต่ยังโหลดรายชื่อใหม่ไม่ได้');}
 });
 async function saveDraft(){
  state.save=state.save.catch(()=>{}).then(async()=>{
   if($('#draftCompare').open||state.reviewOnly)return;
   if(state.conflict)throw Error('ร่างถูกแก้จากอีกเครื่อง กรุณาตรวจเทียบก่อนส่ง');
   if(!state.dirty||readPending())return;
   const data=JSON.parse(JSON.stringify(snapshot()));
   $('#draftState').textContent='กำลังซิงค์ร่าง…';
   const result=await rpc('save_finance_entry_day_draft',{payload:{...dateArgs(data.date),expected_revision:state.revision,data}});
   state.revision=result.revision;state.reviewOnly=false;
   state.dirty=JSON.stringify(data)!==JSON.stringify(snapshot());localSave();
   if(hasExpenseEntries(data))state.cloudDates.add(data.date);else state.cloudDates.delete(data.date);
   $('#draftState').textContent=state.dirty?'เก็บในเครื่องแล้ว':'ร่างตรงกับฐานกลาง';
  });return state.save;
 }
 function showError(error){
  if(/ร่างถูกแก้จากอีกเครื่อง|ตรวจเทียบร่าง/.test(error.message)){
   state.conflict=true;$('#recoveryPanel').hidden=false;
   if($('#entryReview').open){$('#entryReview').close();$('#compareDrafts').focus();}
  }
  $('#draftState').textContent=state.conflict?'รอตรวจเทียบ':'ร่างอยู่ในเครื่อง';
  notice(error.message||'เชื่อมต่อไม่สำเร็จ ข้อมูลยังอยู่ในเครื่อง');
  if(error.lineId){
   const row=state.lines.find(x=>x.id===error.lineId);if(row){row.expanded=true;render();const card=[...document.querySelectorAll('.expense-card')].find(x=>x.dataset.lineId===row.id);
    card.classList.add('entry-invalid');card.querySelector('.entry-line-body').prepend(node('p',{class:'entry-line-error',role:'alert',text:error.message}));card.scrollIntoView({block:'center'});
   }
  }
 }
 const canonicalDraftValue=value=>Array.isArray(value)?value.map(canonicalDraftValue):value&&typeof value==='object'?
  Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonicalDraftValue(value[k])])):value;
 const comparableDraft=data=>JSON.stringify({date:data.date||'',lines:(data.lines||[]).filter(x=>hasExpenseEntries({lines:[x]})).map(({expanded,legacy_original,...row})=>canonicalDraftValue(row))});
 function acceptWorkspace(remote,date=state.entryDay){
  state.revision=remote.revision;useDraft({...remote.data,date},true);state.dirty=false;state.reviewOnly=false;state.conflict=false;$('#recoveryPanel').hidden=true;localSave();render();$('#draftState').textContent='ร่างตรงกับฐานกลาง';
 }
 function openDayWorkspace(date,workspace,local=read(dayDraftKey(date))){
  state.revision=workspace.revision;state.dirty=false;state.reviewOnly=false;state.conflict=false;
  let data=workspace.data;
  if(local?.dirty&&comparableDraft(local.data)!==comparableDraft({...workspace.data,date})){
   data=local.data;state.dirty=true;state.reviewOnly=!!local.reviewOnly;state.conflict=local.revision!==workspace.revision;
   if(state.conflict)state.revision=local.revision;
  }
  const pending=readPending(date);
  if(pending){data={date,lines:pending.lines};notice('มีรายการรอส่ง กดส่งซ้ำเพื่อยืนยัน โดยไม่สร้างบิลซ้ำ');}
  useDraft({...data,date},true);state.draftLoaded=true;localSave();render();
  $('#recoveryPanel').hidden=!state.conflict;
  $('#draftState').textContent=state.conflict?'รอตรวจเทียบ':state.dirty?'ร่างในเครื่อง':pending?'รอตรวจผล':hasExpenseEntries(snapshot())?'ซิงก์ร่างแล้ว':'ยังไม่มีรายการใหม่';
 }
 async function switchExpenseDay(date){
  if(!state.draftLoaded||!isDate(date)||state.busy||state.switching||$('#entryReview').open||$('#draftCompare').open){
   $('#entryDate').value=state.entryDay||today();return;
  }
  if(date===state.entryDay){void loadPostingDay(true);return;}
  $('#entryDate').value=state.entryDay;
  state.switching=true;clearTimeout(state.timer);renderDateLocks();$('#entryLines').inert=true;
  try{
   document.activeElement?.blur();
   localSave();
   await state.save.catch(()=>{});
   // A different date can be opened even if the current one is offline or
   // awaiting a retry. Keep its exact local copy and revision first.
   if(state.dirty&&!state.conflict&&!state.reviewOnly&&!readPending()&&navigator.onLine){
    const data=JSON.parse(JSON.stringify(snapshot())), revision=state.revision;
    const background=rpc('save_finance_entry_day_draft',{payload:{...dateArgs(data.date),expected_revision:revision,data}}).then(result=>{
     if(JSON.stringify(read(dayDraftKey(data.date))?.data)!==JSON.stringify(data))return;
     write(dayDraftKey(data.date),{revision:result.revision,data,dirty:false});
     if(hasExpenseEntries(data))state.cloudDates.add(data.date);else state.cloudDates.delete(data.date);
     showDraftDates();
    }).catch(()=>{}).finally(()=>state.parkedSaves.delete(data.date));
    state.parkedSaves.set(data.date,background);
   }
   await state.parkedSaves.get(date);
   const local=read(dayDraftKey(date))||(state.legacyLocal?.data.date===date?state.legacyLocal:null);
   const request=rpc('get_finance_entry_workspace',dateArgs(date));
   notice('');
   const workspace=await request.catch(()=>null);
   openDayWorkspace(date,workspace||{revision:local?.revision??0,data:local?.data||{}},workspace?local:null);
   if(!workspace){state.dirty=!!local?.dirty;state.reviewOnly=!!local?.reviewOnly;localSave();notice('ยังเชื่อมต่อร่างฐานกลางไม่ได้ · แสดงร่างในเครื่อง');}
   else if(hasExpenseEntries(workspace.data))state.cloudDates.add(date);else state.cloudDates.delete(date);
   void loadPostingDay();
  }catch(e){showError(e);}
  finally{state.switching=false;render();}
 }
 function refreshDraft(force=false){
  if(state.refreshing)return state.refreshing;
  if(!state.session||!state.catalog||state.busy||state.switching||state.conflict||readPending()||document.hidden||$('#entryReview').open||$('#draftCompare').open||$('#supplierDialog').open||$('#purchaseUnitDialog').open)return Promise.resolve();
  if(!force&&Date.now()-(state.lastDraftCheck||0)<5000)return Promise.resolve();
  state.lastDraftCheck=Date.now();const revision=state.revision,date=state.entryDay;
  state.refreshing=(async()=>{
   const version=await rpc('get_finance_entry_sync_version',dateArgs(date));
   if(version.revision===state.revision)return;
   const remote=await rpc('get_finance_entry_workspace',dateArgs(date));
   // A read started before typing/saving must never overwrite that newer work.
   if(state.busy||state.switching||state.entryDay!==date||readPending()||$('#draftCompare').open||state.revision!==revision)return;
   if(state.dirty){
    if(comparableDraft(snapshot())===comparableDraft({...remote.data,date})){state.revision=remote.revision;state.dirty=false;state.reviewOnly=false;localSave();$('#draftState').textContent='ร่างตรงกับฐานกลาง';return;}
    state.conflict=true;$('#recoveryPanel').hidden=false;$('#draftState').textContent='รอตรวจเทียบ';return notice('มีร่างใหม่จากอีกเครื่อง ร่างที่แก้อยู่ยังเก็บในเครื่อง กรุณาตรวจเทียบก่อนบันทึก');
   }
   if(document.activeElement?.matches('#entryLines input,#entryLines select,#entryLines textarea,#entryDate'))return;
   acceptWorkspace(remote);notice('อัปเดตร่างล่าสุดแล้ว');
  })().catch(error=>{notice('ตรวจร่างล่าสุดไม่สำเร็จ · '+error.message);}).finally(()=>{state.refreshing=null;});return state.refreshing;
 }
 function scheduleDraftCheck(){clearTimeout(state.refreshTimer);if(!document.hidden&&state.session&&state.catalog)state.refreshTimer=setTimeout(async()=>{await refreshDraft();scheduleDraftCheck();},12000);}
 function resumeDraft(){checkExpenseDay();if(!state.switching)refreshDraft();scheduleDraftCheck();}
 let draftComparison;
 const compareDialog=$('#draftCompare'), compareDevice=$('#useDeviceDraft'),compareCloud=$('#useCloudDraft');
 function draftVersion(title,data){
  const lines=(data.lines||[]).filter(row=>hasExpenseEntries({lines:[row]}));
  const cents=lines.reduce((total,row)=>total+Math.round(Number(row.line_total||0)*100),0);
  return node('details',{},[
   node('summary',{text:title+' · '+lines.length+' รายการ · '+money(cents/100)+' บาท'}),
   node('ol',{},lines.map(row=>node('li',{text:(row.description||'ยังไม่ระบุรายการ')+' · '+money(row.line_total)+' บาท'})))
  ]);
 }
 function compareError(text){const el=$('#draftCompareError');el.textContent=text;el.hidden=!text;}
 async function compareDrafts(){
  if(state.busy||state.switching||readPending()||compareDialog.open)return;
  const date=state.entryDay;
  const trigger=$('#compareDrafts');
  trigger.disabled=true;clearTimeout(state.timer);
  try{
   await state.save.catch(()=>{});
   if(state.entryDay!==date||state.busy||state.switching||readPending())return;
   localSave();
   const local=JSON.parse(JSON.stringify(snapshot()));
   const session={date,local,remote:null};
   draftComparison=session;
   $('#draftCompareDate').textContent=date;
   compareError('กำลังโหลดร่างฐานกลาง…');
   $('#draftCompareVersions').replaceChildren(draftVersion('เครื่องนี้',local));
   $('#draftCompareHint').hidden=true;compareDevice.disabled=compareCloud.disabled=true;
   compareDialog.showModal();
   const remote=await rpc('get_finance_entry_workspace',dateArgs(date));
   if(draftComparison!==session||!compareDialog.open)return;
   session.remote={...remote,data:{...remote.data,date}};
   $('#draftCompareVersions').append(draftVersion('ฐานกลาง',session.remote.data));
   $('#draftCompareHint').hidden=false;compareError('');
   compareCloud.disabled=false;compareDevice.disabled=!hasExpenseEntries(local);
  }catch(error){if(compareDialog.open)compareError(error.message||'โหลดร่างฐานกลางไม่สำเร็จ');else showError(error);}
  finally{trigger.disabled=false;}
 }
 function selectDraftVersion(useDevice){
  const comparison=draftComparison;
  if(!comparison?.remote||comparison.date!==state.entryDay||state.busy||state.switching||readPending())return;
  try{
   const {local,remote,date}=comparison;
   // Keep both copies before changing the working draft. No cloud write here.
   backup(local,remote.data);
   if(useDevice){
    write(dayDraftKey(date),{revision:remote.revision,data:local,dirty:true,reviewOnly:true});
    useDraft(local,true);state.revision=remote.revision;state.dirty=true;state.reviewOnly=true;state.conflict=false;
    $('#recoveryPanel').hidden=true;render();$('#draftState').textContent='ใช้ร่างเครื่องนี้';
   }else acceptWorkspace(remote,date);
   compareDialog.close();
   notice(useDevice?'ใช้ร่างเครื่องนี้แล้ว · ตรวจรายการก่อนยืนยันบันทึก':'เปิดร่างฐานกลางแล้ว · สำเนาทั้งสองชุดอยู่ในร่างสำรอง');
   void loadPostingDay(true);
   if(useDevice)$('#saveExpenses').focus();
  }catch(error){compareError(error.message||'เก็บสำเนาไม่สำเร็จ ยังไม่ได้เปลี่ยนร่าง');}
 }
 function invalidLine(row,message,field){const error=Error(message);error.lineId=row.id;error.field=field;return error;}
 function field(label,tag,value,attrs,onChange){
  const input=node(tag,attrs);input.value=value??'';
  input.addEventListener(tag==='select'?'change':'input',()=>onChange(input.value));
  return node('label',{},[node('span',{text:label}),input]);
 }
 const amountFields=['quantity','purchase_price','line_total'];
 const positive=value=>String(value??'').trim()!==''&&Number.isFinite(Number(value))&&Number(value)>0;
 function amountCalculation(row,edited){
  if(edited){
   const previous=Array.isArray(row.amount_inputs)?row.amount_inputs:amountFields.filter(k=>k!=='purchase_price'&&positive(row[k]));
   row.amount_inputs=[...previous.filter(k=>amountFields.includes(k)&&k!==edited&&positive(row[k])),...(positive(row[edited])?[edited]:[])].slice(-2);
   if(!positive(row[edited])&&row.amount_derived&&row.amount_derived!==edited)row[row.amount_derived]='';
   if(!positive(row[edited])&&row.amount_derived===edited)row.amount_inputs=row.amount_inputs.slice(-1);
   row.amount_derived='';
  }
  const inputs=row.amount_inputs||['quantity','line_total'].filter(k=>positive(row[k]));
  if(inputs.length!==2||!inputs.every(k=>positive(row[k])))return '';
  const target=amountFields.find(k=>!inputs.includes(k)),q=Number(row.quantity),p=Number(row.purchase_price),t=Number(row.line_total);
  const result=target==='line_total'?q*p:target==='purchase_price'?t/q:t/p;
  if(!positive(result))return '';
  const rounded=target==='line_total'?Math.round((result+Number.EPSILON*Math.max(1,result))*100)/100:Number(result.toFixed(6));
  if(!positive(rounded))return '';
  return {target,value:String(rounded)};
 }
 function amountControls(row){
  const wrap=node('div',{class:'entry-amounts entry-wide'});
  const hint=node('small',{class:'entry-amount-hint',role:'status',text:'กรอก 2 ช่อง ระบบคำนวณอีกช่อง'});
  let result=amountCalculation(row);
  function hintText(){
   const labels={quantity:'จำนวน',purchase_price:'ราคาต่อหน่วย',line_total:'ยอดรวม'};
   hint.textContent=result?labels[result.target]+' · คำนวณอัตโนมัติ':'กรอก 2 ช่อง ระบบคำนวณอีกช่อง';
  }
  for(const [key,label] of [['quantity','จำนวน'],['purchase_price','ราคาต่อหน่วย'],['line_total','ยอดรวม']]){
   wrap.append(field(label,'input',result?.target===key?result.value:row[key],{
    type:'number',min:'0',step:key==='line_total'?'0.01':'any',inputmode:'decimal','data-field':key
   },value=>{
    row[key]=value;
    const oldDerived=row.amount_derived;
    result=amountCalculation(row,key);
    if(result){row[result.target]=result.value;row.amount_derived=result.target;}
    for(const other of amountFields)if(other!==key&&(other===oldDerived||other===result?.target))
     wrap.querySelector('[data-field="'+other+'"]').value=row[other]??'';
    hintText();changed();
   }));
  }
  hintText();wrap.append(hint);return wrap;
 }
 function selectField(label,value,rows,attrs,change,placeholder='เลือก'){
  const select=node('select',attrs);select.append(node('option',{value:'',text:placeholder}));
  rows.forEach(x=>select.append(node('option',{value:x.id,text:x.name})));select.value=value||'';
  select.onchange=()=>change(select.value);return node('label',{},[node('span',{text:label}),select]);
 }
 const normalized=value=>String(value||'').normalize('NFKC').trim().replace(/\s+/g,' ').toLocaleLowerCase('th');
 const productLabels=product=>[product.name,product.legacy_name,product.option,product.code];
 function exactProducts(value){
  const name=normalized(value);
  return name?state.catalog.items.filter(x=>productLabels(x).some(label=>normalized(label)===name)):[];
 }
 function productChoices(value){
  const query=normalized(value);if(!query)return state.catalog.items;
  const tokens=s=>s.split(/[\s()[\]·]+/u).filter(Boolean);
  const words=tokens(query);if(!words.length)return [];
  const compact=words.join('');
  return state.catalog.items.map(product=>{
   let rank=Infinity;
   for(const label of productLabels(product)){
    const text=normalized(label),joined=tokens(text).join('');
    if(text===query)rank=Math.min(rank,0);
    else if(text.startsWith(query)||joined.startsWith(compact))rank=Math.min(rank,1);
    else if(text.includes(query)||joined.includes(compact))rank=Math.min(rank,2);
    else if(words.every(word=>joined.includes(word)))rank=Math.min(rank,3);
   }
   return {product,rank};
  }).filter(hit=>hit.rank<Infinity).sort((a,b)=>a.rank-b.rank).map(hit=>hit.product);
 }
 function productCategories(product){
  const categories=state.catalog.categories||[],byId=id=>categories.find(c=>c.id===id);
  const category=byId(product.category_id),sub=byId(product.subcategory_id)||(category?.parent_id?category:null);
  const main=sub?byId(sub.parent_id):category;
  return {category_id:main&&!main.parent_id?main.id:'',subcategory_id:sub&&main&&!main.parent_id?sub.id:''};
 }
 function productFor(row){return state.catalog.items.find(x=>row.item_id?x.id===row.item_id&&!x.expense_item_id:row.expense_item_id&&x.expense_item_id===row.expense_item_id);}
 function requirements(row){
  const product=productFor(row),physical=!!(product&&(product.is_physical||product.stock_target_item_id||product.track_stock||(!product.expense_item_id&&product.is_physical!==false)));
  if(row.is_investment)return {product,physical:false,quantity:false,unit:false};
  return {product,physical,quantity:!product||physical||product.requires_quantity,unit:!product||physical||product.requires_unit};
 }
 const purchaseSource=product=>product?.purchased_item_id||(!product?.expense_item_id?product?.id:null);
 const purchaseBase=product=>product?.purchase_base_unit_id||product?.base_unit_id;
 function purchaseUnits(req){
  if(!req.physical)return state.catalog.units;
  const product=req.product;
  const ids=new Set([product.purchase_unit_id,...state.catalog.item_units
   .filter(x=>x.item_id===purchaseSource(product)&&x.purchase===true).map(x=>x.unit_id)]);
  return state.catalog.units.filter(u=>ids.has(u.id));
 }
 let unitTarget;
 const unitDialog=$('#purchaseUnitDialog'),unitForm=$('#purchaseUnitForm'),unitChoice=$('#purchaseUnitChoice');
 const unitName=$('#purchaseUnitNewName'),unitRate=$('#purchaseUnitRate'),unitSave=$('#savePurchaseUnit');
 const unitCancel=$('#cancelPurchaseUnit'),unitError=$('#purchaseUnitError');
 function updateUnitRateLabel(){
  const name=unitChoice.value==='new'?unitName.value.trim():unitChoice.selectedOptions[0]?.textContent;
  $('#purchaseUnitRateLabel').textContent=name&&unitChoice.value?'1 '+name+' = กี่'+unitTarget.base.name:'1 หน่วยซื้อ = กี่'+unitTarget.base.name;
 }
 function openPurchaseUnit(row,req,trigger){
  const base=state.catalog.units.find(u=>u.id===purchaseBase(req.product));
  if(!base||state.busy||state.switching||state.conflict||readPending()||productFor(row)!==req.product)return;
  try{localSave();}catch(e){showError(e);return;}
  unitTarget={date:state.entryDay,id:row.id,itemId:purchaseSource(req.product),base,trigger};
  unitForm.reset();unitError.hidden=true;$('#purchaseUnitItem').textContent=req.product.name;
  const enabled=new Set(purchaseUnits(req).map(u=>u.id));
  unitChoice.replaceChildren(node('option',{value:'',text:'เลือกหน่วย'}),
   ...state.catalog.units.filter(u=>!enabled.has(u.id)).sort((a,b)=>a.name.localeCompare(b.name,'th')).map(u=>node('option',{value:u.id,text:u.name})),
   node('option',{value:'new',text:'＋ สร้างหน่วยใหม่'}));
  unitChoice.onchange();unitDialog.showModal();
 }
 unitChoice.onchange=()=>{
  const creating=unitChoice.value==='new';$('#purchaseUnitNewField').hidden=!creating;unitName.required=creating;
  const existing=state.catalog.item_units.find(u=>u.item_id===unitTarget.itemId&&u.unit_id===unitChoice.value);
  unitRate.value=unitChoice.value===unitTarget.base.id?'1':existing?.conversion??'';
  unitRate.readOnly=!!unitRate.value;unitError.hidden=true;updateUnitRateLabel();
 };
 unitName.oninput=updateUnitRateLabel;
 unitCancel.onclick=()=>unitDialog.close();
 unitDialog.addEventListener('cancel',e=>{if(unitSave.disabled)e.preventDefault();});
 unitDialog.addEventListener('close',()=>{if(!unitDialog.open){unitTarget?.trigger.focus({preventScroll:true});unitTarget=null;}});
 unitForm.onsubmit=async e=>{
  e.preventDefault();if(!unitTarget||unitSave.disabled)return;
  const target=unitTarget,creating=unitChoice.value==='new';
  unitSave.disabled=unitCancel.disabled=unitChoice.disabled=unitName.disabled=unitRate.disabled=true;
  unitSave.textContent='กำลังเพิ่ม…';unitError.hidden=true;
  try{
   const added=await rpc('add_expense_purchase_unit',{payload:{branch_code:branch.code,item_id:target.itemId,base_unit_id:target.base.id,
    unit_id:creating?null:unitChoice.value,unit_name:creating?unitName.value.trim():null,conversion:unitRate.value}});
   const c=state.catalog;
   if(!c.units.some(u=>u.id===added.id))c.units.push({id:added.id,name:added.name});
   c.item_units=c.item_units.filter(u=>u.item_id!==added.item_id||u.unit_id!==added.id);
   c.item_units.push({item_id:added.item_id,unit_id:added.id,purchase:true,conversion:added.conversion});
   const cached=read(key('catalog'));
   if(cached?.data.version===c.version)write(key('catalog'),{...cached,data:{...cached.data,units:c.units,item_units:c.item_units}},true);
   const row=state.entryDay===target.date&&state.lines.find(l=>l.id===target.id&&purchaseSource(productFor(l))===target.itemId&&!l.is_investment);
   if(row){row.unit_id=added.id;changed();}
   unitDialog.close();render();
   if(row)$('#entryLines').querySelector(`[data-line-id="${CSS.escape(row.id)}"] [data-field="unit_id"]`)?.focus({preventScroll:true});
  }catch(error){unitError.textContent=error.message||'เพิ่มหน่วยซื้อไม่สำเร็จ กรุณาลองใหม่';unitError.hidden=false;}
  finally{unitSave.disabled=unitCancel.disabled=unitChoice.disabled=unitName.disabled=unitRate.disabled=false;unitSave.textContent='เพิ่มและเลือกหน่วย';}
 };
 function selectProduct(row,value,explicit=null){
  const matches=exactProducts(value);
  if(!explicit&&matches.length>1)return notice('ชื่อรายการซ้ำ กรุณาเลือกชื่อพร้อมรหัสจากรายการ');
  const product=explicit||matches[0];if(!product)return;
  row.description=product.name;row.custom_expense=false;
  row.item_id=product&&!product.expense_item_id?product.id:null;row.expense_item_id=product?.expense_item_id||null;
  if(product){
   Object.assign(row,productCategories(product));
   const sourceId=product.purchased_item_id||product.id;
   row.unit_id=product.purchase_unit_id||state.catalog.item_units.find(x=>x.item_id===sourceId&&x.purchase!==false)?.unit_id||product.base_unit_id||'';
   const suppliers=(state.catalog.item_suppliers||[]).filter(x=>x.item_id===sourceId).map(x=>state.catalog.suppliers.find(s=>s.id===x.supplier_id)?.name).filter(Boolean);
   row.supplier_name=window.BOY_EXPENSE_APP.onlySupplier(suppliers)||'';
   if(!requirements(row).physical){row.receiving_mode='immediate';if(!product.requires_quantity){row.quantity='';delete row.amount_inputs;delete row.amount_derived;delete row.purchase_price;}}
  }
  notice('');changed();render();
 }
 function renderProductChoices(picker,row,value){
  const list=picker.querySelector('.entry-product-choices');list.replaceChildren();list.hidden=false;
  const matches=productChoices(value);
  matches.slice(0,20).forEach(product=>{
   const choice=button('','entry-product-choice',()=>selectProduct(row,product.name,product));choice.setAttribute('role','option');
   choice.append(node('strong',{text:product.name}),node('small',{text:[product.code,product.stock_target_name?'เข้าสต็อก '+product.stock_target_name:product.expense_item_id?'ค่าใช้จ่าย':'สินค้า'].join(' · ')}));list.append(choice);
  });
  if(!matches.length)list.hidden=true;
  if(matches.length>20)list.append(node('small',{text:'พิมพ์เพิ่มเพื่อค้นหารายการอื่น'}));
  return matches.length;
 }
 function render(){
  const list=$('#entryLines');list.replaceChildren();const c=state.catalog;if(!c)return;
  state.lines.forEach((row,index)=>{
   const card=node('article',{class:'expense-card','data-line-id':row.id});
   const toggle=button('','entry-line-toggle',()=>{row.expanded=!row.expanded;render();});
   toggle.append(node('span',{text:(index+1)+'. '+(row.is_investment?'เงินลงทุน · ':'')+(row.description||'ยังไม่ระบุรายการ')}),node('b',{text:money(row.line_total)}));
   const remove=button('×','entry-line-remove',()=>{if(!confirm('ลบรายการนี้ออกจากร่างหรือไม่?'))return;state.lines=state.lines.filter(x=>x!==row);if(!state.lines.length)state.lines=[line()];changed();render();});remove.setAttribute('aria-label','ลบรายการ '+(index+1));
   card.append(node('div',{class:'entry-line-heading'},[toggle]));
   const body=node('div',{class:'entry-line-body',hidden:!row.expanded});
   const investment=node('div',{class:'entry-investment'});investment.innerHTML=window.BOY_EXPENSE_APP.investmentFields(row,{direct:true});
   const updateInvestment=event=>{
    const toggleChanged=event.target.matches('.is-investment');
    if(toggleChanged&&event.type!=='change')return;
    const selected=investment.querySelector('.is-investment').checked;
    Object.assign(row,window.BOY_EXPENSE_APP.readInvestment(investment));row.is_investment=selected;row.expense_class=selected?'capital':'operating';changed();
    if(toggleChanged){render();if(document.activeElement===document.body)document.querySelector(`[data-line-id="${CSS.escape(row.id)}"] .is-investment`)?.focus({preventScroll:true});}
   };
   investment.addEventListener('input',updateInvestment);investment.addEventListener('change',updateInvestment);
   const req=requirements(row),source=req.product;
   if(row.is_investment){
    body.append(field('รายการเงินลงทุน','input',row.description,{'data-field':'description',placeholder:'เช่น ค่าเดินสายไฟ'},v=>{row.description=v;row.item_id=null;row.expense_item_id=null;row.custom_expense=false;row.category_id='';row.subcategory_id='';changed();}));
   }else{
   const picker=node('div',{class:'entry-product-picker'});
   const textStatus=(value,count)=>!value.trim()?'':(count??productChoices(value).length)?'เลือกสินค้าจากรายการแนะนำ':'รายจ่ายทั่วไป · ไม่เพิ่มสต็อก';
   const product=field('รายการสินค้า / ค่าใช้จ่าย','input',row.description,{autocomplete:'off','data-product':'true',placeholder:'พิมพ์ชื่อหรือค้นหาสินค้า','aria-autocomplete':'list'},value=>{
    const wasLinked=!!(row.item_id||row.expense_item_id), matches=exactProducts(value);
    row.description=value;row.item_id=null;row.expense_item_id=null;row.custom_expense=!!value.trim()&&!matches.length;row.receiving_mode='immediate';
    if(wasLinked){
     row.category_id='';row.subcategory_id='';row.unit_id='';
     const main=body.querySelector('[data-field="category_id"]'),sub=body.querySelector('[data-field="subcategory_id"]'),unit=body.querySelector('[data-field="unit_id"]');
     if(main){main.value='';main.dataset.beforeAdd='';}if(sub){sub.replaceChildren(node('option',{value:'',text:'ไม่ระบุ'}));sub.insertAdjacentHTML('beforeend',window.BOY_EXPENSE_APP.addCategoryOption('sub'));sub.dataset.beforeAdd='';}
     if(unit){unit.replaceChildren(node('option',{value:'',text:'เลือก'}),...c.units.map(u=>node('option',{value:u.id,text:u.name})));body.querySelector('[data-unit-hint]').hidden=true;}
     const addUnit=body.querySelector('.purchase-unit-shortcut');if(addUnit)addUnit.hidden=true;
    }
    changed();
    picker.querySelector('.entry-product-status').textContent=textStatus(value,renderProductChoices(picker,row,value));
    const receiving=body.querySelector('[data-field="receiving_mode"]');if(receiving){receiving.value='immediate';receiving.disabled=true;body.querySelector('[data-receiving-hint]').hidden=false;}
   });
   product.className='entry-item-field';const input=product.querySelector('input'),choices=node('div',{class:'entry-product-choices',role:'listbox',hidden:true});
   const control=node('div',{class:'entry-product-control'},[input,button('⌄','entry-product-open',()=>{if(choices.hidden)renderProductChoices(picker,row,input.value);else choices.hidden=true;})]);
   control.querySelector('button').setAttribute('aria-label','เลือกสินค้า');product.append(control);
   choices.onpointerdown=e=>{picker.choosing=!!e.target.closest('.entry-product-choice');if(picker.choosing&&e.pointerType==='mouse')e.preventDefault();};
   choices.onpointercancel=()=>{picker.choosing=false;};
   input.onfocus=()=>renderProductChoices(picker,row,input.value);
   input.onchange=e=>{if(!picker.choosing&&!row.item_id&&!row.expense_item_id&&exactProducts(e.target.value).length===1)selectProduct(row,e.target.value);};
   picker.addEventListener('focusout',e=>{if(!picker.choosing&&!picker.contains(e.relatedTarget))choices.hidden=true;});
   input.onkeydown=e=>{if(e.key==='Escape')choices.hidden=true;};
   const status=source?(source.stock_target_name?'เข้าสต็อก: '+source.stock_target_name:req.physical?'ผูกสินค้าแล้ว':'รายการค่าใช้จ่าย'):textStatus(row.description);
   picker.append(product,choices,node('small',{class:'entry-product-status',text:status}));body.append(picker);
   }
   const grid=node('div',{class:'entry-fields'});
   if(!row.is_investment){
   const mains=c.categories.filter(x=>!x.parent_id),subs=c.categories.filter(x=>x.parent_id===row.category_id);
   const main=selectField('ประเภทหลัก',row.category_id,mains,{'data-field':'category_id'},value=>{if(value==='__add_category__')return;row.category_id=value;row.subcategory_id='';changed();render();});
   main.querySelector('select').insertAdjacentHTML('beforeend',window.BOY_EXPENSE_APP.addCategoryOption('main'));
   const sub=selectField('ประเภทย่อย',row.subcategory_id,subs,{'data-field':'subcategory_id'},value=>{if(value==='__add_category__')return;row.subcategory_id=value;changed();},'ไม่ระบุ');
   sub.querySelector('select').insertAdjacentHTML('beforeend',window.BOY_EXPENSE_APP.addCategoryOption('sub'));grid.append(main,sub);
   }
   if(req.quantity)grid.append(amountControls(row));
   else grid.append(field('ยอดรวม','input',row.line_total,{type:'number',min:'0',step:'0.01',inputmode:'decimal','data-field':'line_total'},v=>{row.line_total=v;changed();}));
   if(req.unit){
    const options=purchaseUnits(req), base=c.units.find(u=>u.id===purchaseBase(source));
    // Keep a prior draft's selection visible until the operator can replace it.
    const unavailable=row.unit_id&&!options.some(u=>u.id===row.unit_id);
    const saved=unavailable?{id:row.unit_id,name:(c.units.find(u=>u.id===row.unit_id)?.name||'หน่วยเดิม')+' (กรุณาเลือกใหม่)'}:null;
    const hint=node('small',{'data-unit-hint':'true'});
    const showRate=v=>{
     const rate=c.item_units.find(u=>u.item_id===purchaseSource(source)&&u.unit_id===v)?.conversion;
     const name=options.find(u=>u.id===v)?.name;
     hint.textContent=req.physical&&name&&base&&rate&&v!==base.id&&!(source.expense_item_id&&v===source.purchase_unit_id)?
      '1 '+name+' = '+Number(rate).toLocaleString('th-TH',{maximumFractionDigits:6})+' '+base.name:'';
     hint.hidden=!hint.textContent;
    };
    const select=selectField('หน่วยซื้อ',row.unit_id,saved?[...options,saved]:options,{'data-field':'unit_id'},v=>{row.unit_id=v;showRate(v);changed();},options.length?'เลือก':'ยังไม่ได้ตั้งหน่วยซื้อ');
    showRate(row.unit_id);
    const group=node('div',{class:'purchase-unit-field'},[select,hint]);
    if(req.physical&&purchaseSource(source)&&base&&window.BOY_AUTH_CONTEXT?.profile?.company_role==='admin'){
     const add=button('＋ เพิ่มหน่วยซื้อ','purchase-unit-shortcut',()=>openPurchaseUnit(row,req,add));group.append(add);
    }
    grid.append(group);
   }
   if(!row.is_investment){
    const receiving=selectField('การรับสินค้า',req.physical?row.receiving_mode:'immediate',[{id:'immediate',name:'รับสินค้าทันที'},{id:'delivery',name:'รอจัดส่ง'}],{'data-field':'receiving_mode'},v=>{row.receiving_mode=v;changed();});
    receiving.querySelector('select').disabled=!req.physical;
    receiving.append(node('small',{'data-receiving-hint':'1',hidden:req.physical,text:'เลือกสินค้าจากรายการเพื่อใช้รอจัดส่ง'}));
    grid.append(receiving);
   }
   grid.append(selectField('ชำระด้วย',row.payment_method,[{id:'cash',name:'เงินสด'},{id:'transfer',name:'เงินโอน'},{id:'credit_card',name:'บัตรเครดิต'},{id:'reimbursement_pending',name:'รอเบิกค่าใช้จ่าย'}],{'data-field':'payment_method'},v=>{row.payment_method=v;changed();}));
   grid.append(field('ผู้ขาย / Supplier','input',row.supplier_name,{list:'entrySupplierOptions','data-field':'supplier_name'},v=>{row.supplier_name=v;changed();}));
   if(window.BOY_AUTH_CONTEXT?.profile?.company_role==='admin')grid.append(button('＋ เพิ่มซัพพลายเออร์','entry-secondary supplier-shortcut',()=>openSupplier(row)));
   grid.append(field('หมายเหตุ','input',row.note,{'data-field':'note'},v=>{row.note=v;changed();}));
   body.append(grid,investment);
   remove.textContent='ลบรายการนี้';remove.className='entry-secondary entry-line-delete';
   body.append(node('div',{class:'entry-actions'},[remove,button('✓ เก็บในร่าง','entry-secondary entry-line-done',()=>{row.expanded=false;changed();render();clearTimeout(state.timer);saveDraft().catch(showError);})]));card.append(body);list.append(card);
  });
  updateTotal();showDraftDates();renderDateLocks();
  const pending=readPending();const locked=!!pending||state.busy||state.switching;
  $('#entryLines').inert=locked;$('#addEntryLine').disabled=locked;
  $('#saveExpenses').disabled=state.busy||state.switching;
 }
 function renderDateLocks(){for(const id of ['entryDate','entryPrev','entryNext','entryToday'])$('#'+id).disabled=!state.draftLoaded||state.busy||state.switching;}
 function updateTotal(){
  $('#batchTotal').textContent='รวม '+money(state.lines.reduce((n,x)=>n+Number(x.line_total||0),0))+' บาท';
  const count=state.lines.filter(x=>hasExpenseEntries({lines:[x]})).length;
  $('#saveExpenses').textContent=readPending()?'ลองส่งรายการค้างอีกครั้ง':count?'ตรวจและบันทึก '+count+' รายการ · '+shortDay(state.entryDay):'บันทึกรายจ่าย';
 }
 function payloadLines(){
  return state.lines.filter(x=>hasExpenseEntries({lines:[x]})).map(x=>{
   if(!x.description.trim()||!(Number(x.line_total)>0))throw invalidLine(x,'กรอกชื่อรายการและยอดเงินให้ครบ: '+(x.description||'รายการที่ยังไม่ระบุชื่อ'),'line_total');
   const req=requirements(x),source=req.product;
   if(!x.is_investment&&x.receiving_mode==='delivery'&&!req.physical)throw invalidLine(x,'เลือกรายการสินค้าที่รับได้ก่อนตั้งรอจัดส่ง: '+x.description,'description');
   if(!x.is_investment&&!source&&(x.item_id||x.expense_item_id||exactProducts(x.description).length))
    throw invalidLine(x,'เลือกสินค้าจากรายการแนะนำ: '+x.description,'description');
   if(!x.is_investment&&!state.catalog.categories.some(c=>c.id===x.category_id&&!c.parent_id))throw invalidLine(x,'เลือกประเภทหลัก: '+x.description,'category_id');
   if(!x.is_investment&&x.subcategory_id&&!state.catalog.categories.some(c=>c.id===x.subcategory_id&&c.parent_id===x.category_id))throw invalidLine(x,'เลือกประเภทย่อยให้ตรงกับประเภทหลัก: '+x.description,'subcategory_id');
   if(!x.is_investment&&((source&&req.quantity)&&!(Number(x.quantity)>0)||(source&&req.unit)&&!x.unit_id))throw invalidLine(x,'กรอกจำนวนและหน่วยซื้อ: '+x.description,'quantity');
   if(req.physical&&!purchaseUnits(req).some(u=>u.id===x.unit_id))throw invalidLine(x,'เลือกหน่วยซื้อที่ตั้งค่าไว้: '+x.description,'unit_id');
   if(x.is_investment&&!Object.hasOwn(window.BOY_EXPENSE_APP.investmentCategories,x.investment_category))throw invalidLine(x,'เลือกหมวดลงทุน: '+x.description,'investment_category');
   const suppliers=state.catalog.suppliers.filter(s=>s.name.trim().toLocaleLowerCase('th')===(x.supplier_name||'').trim().toLocaleLowerCase('th'));
   return {...x,custom_expense:!x.is_investment&&!source,expense_class:x.is_investment?'capital':'operating',item_id:x.is_investment?null:x.item_id,expense_item_id:x.is_investment?null:x.expense_item_id,
    category_id:x.is_investment?null:x.category_id,subcategory_id:x.is_investment?null:x.subcategory_id,receiving_mode:x.is_investment?'immediate':x.receiving_mode,supplier_id:suppliers.length===1?suppliers[0].id:null,quantity:x.is_investment?0:Number(x.quantity||0),line_total:Number(x.line_total),unit_id:x.is_investment?null:x.unit_id||null};
  });
 }
 async function saveExpenses(){
  if(state.busy||state.switching)return;state.busy=true;clearTimeout(state.timer);$('#confirmEntrySave').disabled=true;document.body.classList.add('busy');
  $('#entryLines').inert=true;$('#entryDate').disabled=$('#addEntryLine').disabled=$('#saveExpenses').disabled=true;
  try{
   let pending=readPending();const outboxKey=pendingKey();
   if(!pending){if(state.conflict)throw Error('ตรวจเทียบร่างจากอีกเครื่องก่อนส่ง');const lines=payloadLines();if(!lines.length)throw Error('เพิ่มรายการรายจ่ายก่อนบันทึก');
    // Submit the explicitly chosen device draft against the reviewed revision.
    // Do not replace the cloud draft first if the posting later fails.
    if(!state.reviewOnly)await saveDraft();
    pending={branch_code:branch.code,date:state.entryDay,request_id:crypto.randomUUID(),expected_revision:state.revision,lines,draft_scope:'day'};
    if(!write(outboxKey,pending))throw Error('เก็บรายการรอส่งในเครื่องไม่ได้ · ยังไม่ได้ส่งรายจ่าย');}
   const result=await rpc('record_finance_expenses',{payload:pending});
   if(result.status!=='Success')throw Error('ฐานกลางยังไม่ยืนยัน');
   window.BOY_BRANCHES?.trial?.('saved');
   state.revision=result.draft_revision;state.dirty=false;state.reviewOnly=false;state.conflict=false;state.lines=[line()];localSave();
   localStorage.removeItem(outboxKey);state.cloudDates.delete(pending.date);$('#recoveryPanel').hidden=true;$('#entryReview').close();
   $('#draftState').textContent='บันทึกแล้ว';notice('บันทึกรายจ่ายแล้ว '+pending.lines.length+' รายการ · '+(result.cost_update_queued&&!result.duplicate?'ต้นทุน Big C กำลังอัปเดต':'สำเนาชีตอยู่ในคิว'));state.dayCache.delete(pending.date);
   void loadPostingDay(true);
   if(result.duplicate||pending.draft_scope!=='day')try{const workspace=await rpc('get_finance_entry_workspace',dateArgs(pending.date));state.revision=workspace.revision;useDraft({...workspace.data,date:pending.date},true);localSave();}catch(_){notice('ยืนยันว่าบันทึกรายจ่ายแล้ว แต่ยังโหลดร่างล่าสุดไม่ได้');}
  }catch(e){if(e.definitive)localStorage.removeItem(pendingKey());showError(e);}
  finally{state.busy=false;document.body.classList.remove('busy');$('#confirmEntrySave').disabled=false;render();}
 }
 const incomeAmounts=[['incomeCash','cash'],['incomeTransfer','transfer'],['incomeGovernment','government']];
 const otherIncomeLimit=100;
 state.otherIncome=[];
 const blankOtherIncome=()=>({note:'',amount:''});
 function otherIncomeRows(details,total){
  return Array.isArray(details)?details.map(x=>({note:x.note??'',amount:String(x.amount??'')})):Number(total)>0?[{note:'',amount:String(total)}]:[];
 }
 function showIncomeError(message=''){const n=$('#incomeError');n.textContent=message;n.hidden=!message;}
 function renderOtherIncome(){
  const target=$('#otherIncomeRows');
  target.replaceChildren(...state.otherIncome.map((row,i)=>{
   const note=node('input',{type:'text',maxlength:'300',placeholder:'ไม่บังคับ'});
   const amount=node('input',{type:'number',min:'0.01',step:'0.01',inputmode:'decimal'});
   note.value=row.note;amount.value=row.amount;
   note.oninput=()=>{row.note=note.value;saveIncomeDraft();};
   amount.oninput=()=>{row.amount=amount.value;syncOtherIncomeTotal();saveIncomeDraft();};
   const remove=button('×','entry-secondary',()=>{state.otherIncome.splice(i,1);renderOtherIncome();incomeLock();$('#addOtherIncome').focus();saveIncomeDraft();});
   remove.setAttribute('aria-label','ลบรายรับอื่นรายการที่ '+(i+1));
   return node('div',{class:'other-income-row'},[node('label',{text:'หมายเหตุ'},[note]),node('label',{text:'จำนวนเงิน'},[amount]),remove]);
  }));syncOtherIncomeTotal();
 }
 function syncOtherIncomeTotal(){
  const cents=state.otherIncome.reduce((sum,row)=>sum+Math.round(Number(row.amount||0)*100),0);
  $('#otherIncomeTotal').textContent=state.otherIncome.length?money(cents/100)+' บาท':'';
 }
 function saveIncomeDraft(){
  if(!state.session||!state.incomeLoaded||state.incomeLoading||state.incomeBusy||state.incomeConflict)return;
  showIncomeError();
  try{
   const values=Object.fromEntries(incomeAmounts.map(([id])=>[id,$('#'+id).value]));
   write(key('income-draft:'+$('#incomeDate').value),{values,other_entries:state.otherIncome,revision:state.incomeRevision});
  }catch(e){showIncomeError(e.message);}
 }
 function toggleIncome(open){$('#incomeFields').hidden=!open;$('#incomeHeading').setAttribute('aria-expanded',String(open));$('#incomeHeadingAction').textContent=open?'ย่อ':state.income?'แก้ไข':'＋';$('#incomeHeadingAction').classList.toggle('income-add',!open&&!state.income);$('#incomeHeadingAction').setAttribute('aria-label',open?'ย่อ':state.income?'แก้ไขรายรับ':'เพิ่มรายรับ');}
 function showIncome(income){
  state.incomeLoaded=true;state.income=income;state.incomeRevision=income?.revision||0;state.incomeConflict=false;$('#incomeCard').classList.toggle('saved',!!income);
  for(const [id,prop] of incomeAmounts)$('#'+id).value=income?.[prop]??'';
  state.otherIncome=otherIncomeRows(income?.other_entries,income?.other);renderOtherIncome();
  showIncomeError();
  $('#incomeSummary').textContent=income?'บันทึกแล้ว · '+money(Number(income.cash)+Number(income.transfer)+Number(income.government)+Number(income.other))+' บาท':'ยังไม่ได้บันทึก';
  $('#incomeSummary').textContent=shortDay($('#incomeDate').value)+' · '+$('#incomeSummary').textContent;
  toggleIncome(false);
 }
 async function day(date,force=false){
  const cached=state.dayCache.get(date);
  if(!force&&cached&&Date.now()-cached.at<30000)return cached.data||cached.promise;
  const entry={at:Date.now()};
  entry.promise=rpc('get_branch_finance_day',{branch_code:branch.code,target_date:date}).then(data=>{
   entry.data=data;return data;
  }).catch(e=>{if(state.dayCache.get(date)===entry)state.dayCache.delete(date);throw e;});
  state.dayCache.set(date,entry);return entry.promise;
 }
 function incomeLock(){
  const pending=read(key('income-pending'));
  const locked=!!pending||!!state.incomeBusy||!!state.incomeLoading||!state.incomeLoaded||state.incomeConflict;
  document.querySelectorAll('#incomeFields input:not(#incomeDate), #otherIncomeRows button').forEach(x=>x.disabled=locked);
  $('#incomeDate').disabled=!!pending||!!state.incomeBusy;
  $('#addOtherIncome').disabled=locked||state.otherIncome.length>=otherIncomeLimit;
  $('#saveIncome').disabled=!!state.incomeBusy||!!state.incomeLoading||(!pending&&(!state.incomeLoaded||state.incomeConflict));
  $('#saveIncome').textContent=pending?'ลองส่งรายรับที่ค้างอีกครั้ง':'บันทึกรายรับ';
 }
 async function loadIncome(){const request=state.incomeLoadRequest=(state.incomeLoadRequest||0)+1;try{
  showIncomeError();
  const pending=read(key('income-pending'));
  if(pending){$('#incomeDate').value=pending.date;for(const [id,p] of incomeAmounts)$('#'+id).value=pending[p]??'';state.otherIncome=otherIncomeRows(pending.other_entries,pending.other);renderOtherIncome();toggleIncome(true);return showIncomeError('มีรายรับรอการยืนยัน กดส่งซ้ำเพื่อยืนยันรายการเดิม');}
  state.incomeLoaded=false;state.incomeLoading=true;incomeLock();
  const date=$('#incomeDate').value,result=await day(date,true);
  if(request===state.incomeLoadRequest&&$('#incomeDate').value===date){showIncome(result.income);restoreIncomeDraft(date,result.income);}
 }catch(e){if(request===state.incomeLoadRequest){toggleIncome(true);showIncomeError(e.message);}}
 finally{if(request===state.incomeLoadRequest){state.incomeLoading=false;incomeLock();}}}
 function restoreIncomeDraft(date,income){
  const draft=read(key('income-draft:'+date));if(!draft)return;
  state.incomeConflict=draft.revision!==(income?.revision||0);
  if(state.incomeConflict){
   const message=$('#incomeError');showIncomeError('รายรับถูกแก้จากอีกเครื่อง ร่างในเครื่องยังอยู่');
   message.append(button('เปิดยอดล่าสุดและเก็บสำเนาร่าง','entry-secondary',()=>{
    try{const saved=read(key('income-backups'),[]);saved.push({date,...draft});write(key('income-backups'),saved);localStorage.removeItem(key('income-draft:'+date));showIncome(income);toggleIncome(true);incomeLock();}
    catch(e){notice(e.message);}
   }));toggleIncome(true);return;
  }
  for(const [id] of incomeAmounts)$('#'+id).value=draft.values[id]??'';
  // Older drafts used one numeric input and cannot express itemized notes.
  state.otherIncome=Array.isArray(draft.other_entries)?otherIncomeRows(draft.other_entries):
   Array.isArray(income?.other_entries)&&income.other_entries.length?otherIncomeRows(income.other_entries):otherIncomeRows(null,draft.values.incomeOther);
  renderOtherIncome();toggleIncome(true);
 }
 async function saveIncome(){
  const b=$('#saveIncome');if(b.disabled)return;
  try{
   let payload=read(key('income-pending'));
   if(!payload){if(state.incomeConflict)return;if(!$('#incomeDate').value)throw Error('เลือกวันที่รายรับ');
    payload={request_id:crypto.randomUUID(),branch_code:branch.code,date:$('#incomeDate').value,expected_revision:state.incomeRevision};
    for(const [id,p] of incomeAmounts){payload[p]=Number($('#'+id).value||0);if(!Number.isFinite(payload[p])||payload[p]<0)throw Error('รายรับต้องไม่ติดลบ');}
    let cents=0;payload.other_entries=[];
    state.otherIncome.forEach((row,i)=>{
     const input=$('#otherIncomeRows').children[i].querySelector('input[type="number"]');
     if(!row.note.trim()&&!row.amount&&!input.validity.badInput)return;
     const value=Math.round(Number(row.amount)*100);
     if(!input.validity.valid||!Number.isSafeInteger(value)||value<=0){input.focus();throw Error('กรอกจำนวนเงินของรายรับอื่นรายการที่ '+(i+1)+' ให้ถูกต้อง');}
     cents+=value;payload.other_entries.push({note:row.note.trim(),amount:value/100});
    });
    payload.other=cents/100;
    if(!$('#incomeTransfer').value&&!confirm('ยังไม่ได้กรอกเงินโอน ยืนยันบันทึกเป็น 0 บาทหรือไม่?'))return;
    write(key('income-pending'),payload);}
   b.disabled=true;state.incomeBusy=true;incomeLock();const result=await rpc('save_branch_manual_income',{payload});if(result.status!=='Success')throw Error('ฐานกลางยังไม่ยืนยัน');
   localStorage.removeItem(key('income-pending'));localStorage.removeItem(key('income-draft:'+payload.date));$('#incomeDate').value=payload.date;showIncome(result.income);state.dayCache.delete(payload.date);notice('บันทึกรายรับแล้ว · สำเนาชีตอยู่ในคิว');
   if(result.duplicate)try{showIncome((await day(payload.date,true)).income);}catch(_){notice('ยืนยันว่าบันทึกรายรับแล้ว แต่ยังโหลดยอดล่าสุดไม่ได้');}
   if($('#historyIncomeDialog').open){$('#historyIncomeDialog').close();loadDay();}
  }catch(e){if(e.definitive)localStorage.removeItem(key('income-pending'));if(/อีกเครื่อง/.test(e.message)){loadIncome();}else showIncomeError(e.message);}
  finally{state.incomeBusy=false;b.disabled=false;incomeLock();}
 }
 let historyMode='day',historyRequest=0;
 function historyUrl(){
  const url=new URL(location.href);url.searchParams.set('view','history');
  if(filter.value)url.searchParams.set('filter',filter.value);else url.searchParams.delete('filter');
  if(historyMode==='month'){url.searchParams.set('month',$('#historyMonth').value);url.searchParams.delete('date');}
  else{url.searchParams.set('date',$('#historyDate').value);url.searchParams.delete('month');}
  history.replaceState(null,'',url);
 }
 function setHistoryMode(mode,load=true){
  historyMode=mode;
  for(const [id,value] of [['historyByDay','day'],['historyByMonth','month']]){
   $('#'+id).classList.toggle('active',mode===value);$('#'+id).setAttribute('aria-pressed',String(mode===value));
  }
  $('#historyDateField').hidden=mode!=='day';$('#historyMonthField').hidden=mode!=='month';$('#addDayExpense').hidden=mode!=='day';
  $('#historyPrev').setAttribute('aria-label',mode==='day'?'วันก่อนหน้า':'เดือนก่อนหน้า');
  $('#historyNext').setAttribute('aria-label',mode==='day'?'วันถัดไป':'เดือนถัดไป');
  if(load)loadDay();
 }
 function moveHistoryDate(delta){
  const month=historyMode==='month',input=$(month?'#historyMonth':'#historyDate');
  const value=input.value||(month?today().slice(0,7):today());
  const date=new Date((month?value+'-01':value)+'T12:00:00Z');
  if(month)date.setUTCMonth(date.getUTCMonth()+delta);else date.setUTCDate(date.getUTCDate()+delta);
  input.value=date.toISOString().slice(0,month?7:10);loadDay();
 }
 function view(name){
  $('#entryView').hidden=name!=='entry';$('#historyView').hidden=name!=='history';document.querySelectorAll('[data-view]').forEach(x=>x.classList.toggle('active',x.dataset.view===name));
  $('#branchMenu').hidden=name==='history';
  if(name==='history')loadDay();else{
   historyRequest++;
   const url=new URL(location.href);url.searchParams.set('view',name);url.searchParams.delete('date');url.searchParams.delete('month');history.replaceState(null,'',url);
   if(!$('#incomeCard').hidden&&!state.incomeLoaded)loadIncome();
   void loadPostingDay();
  }
 }
 async function addExpenseForDay(){
  const date=$('#historyDate').value;
  if(filter.value&&filter.value!==branch.code)return historyTarget(filter.value,date,false);
  view('entry');await switchExpenseDay(date);$('#entryDate').scrollIntoView({block:'center'});
 }
 function editDayIncome(date,result){
  if(read(key('income-pending')))return notice('ยืนยันรายรับที่รอส่งก่อนเปลี่ยนวันที่');
  state.incomeLoadRequest=(state.incomeLoadRequest||0)+1;state.incomeLoading=false;
  $('#incomeDate').value=date;$('#incomeDate').readOnly=true;showIncome(result.income);restoreIncomeDraft(date,result.income);toggleIncome(true);incomeLock();$('#historyIncomeBody').append($('#incomeCard'));$('#historyIncomeDialog').showModal();
 }
 let correction;
 const paymentLabels={cash:'เงินสด',transfer:'เงินโอน',credit_card:'บัตรเครดิต',reimbursement_pending:'รอเบิกค่าใช้จ่าย'};
 const paymentLabel=value=>String(value||'').split(',').map(x=>paymentLabels[x]||x).join(' / ');
 const correctionFields=['correctDescription','correctAmount','correctPayment','correctWholeBill','correctCategory','correctSubcategory',
  'correctQuantity','correctUnit','correctSupplier','correctNote','correctReason'];
 function correctionOptions(id,rows,value,fallback=''){
  const control=$('#'+id);control.replaceChildren(node('option',{value:'',text:'ไม่ระบุ'}));
  for(const row of rows)control.append(node('option',{value:row.id,text:row.name}));
  if(value&&!rows.some(row=>row.id===value))control.append(node('option',{value,text:fallback||'ค่าเดิม'}));
  control.value=value||'';
 }
 function correctionSubs(value){
  const main=$('#correctCategory').value;
  correctionOptions('correctSubcategory',state.catalog.categories.filter(x=>main&&x.parent_id===main),value);
  $('#correctSubcategory').disabled=!!correction.fieldLocks.correctCategory||!main;
 }
 function correctionPaymentHint(){
  const payment=correction.bill.editable_payment,count=correction.bill.lines.length;
  const changing=payment&&$('#correctPayment').value!==payment.method;
  $('#correctBillConfirm').hidden=!(changing&&count>1);
  $('#correctWholeBill').required=!$('#correctBillConfirm').hidden;
  const hint=$('#correctPaymentHint');
  hint.textContent=changing&&count>1?`มีผลทั้งบิล ${count} รายการ · ${money(correction.bill.total_amount)} บาท`:'';
  hint.hidden=!hint.textContent;
 }
 $('#correctPayment').onchange=()=>{$('#correctWholeBill').checked=false;correctionPaymentHint();};
 $('#correctCategory').onchange=()=>correctionSubs('');
 function openCorrection(bill,row,date,reload){
  const details=row.edit, payment=bill.editable_payment, quantityLocked=!details||!bill.can_correct_quantity||row.linked_item;
  const fieldLocks={correctPayment:!payment,correctCategory:!details||bill.accounting_class==='capital',
   correctSubcategory:!details||bill.accounting_class==='capital',correctUnit:quantityLocked,correctSupplier:!details,correctNote:!details};
  correction={bill,row,date,reload,pending:null,fieldLocks};
  correctionFields.forEach(id=>$('#'+id).disabled=!!fieldLocks[id]);
  $('#correctDescription').value=row.description||'';
  $('#correctAmount').value=row.amount;
  $('#correctAmount').readOnly=!bill.can_correct_amount;
  $('#correctQuantity').readOnly=quantityLocked;
  $('#correctQuantity').value=Number(row.quantity)||'';
  correctionOptions('correctUnit',state.catalog.units,details?.unit_id,row.unit);
  correctionOptions('correctCategory',state.catalog.categories.filter(x=>!x.parent_id),details?.category_id);
  correctionSubs(details?.subcategory_id);
  correctionOptions('correctPayment',payment?Object.entries(paymentLabels).map(([id,name])=>({id,name})):[],
   payment?.method||bill.payment_method,paymentLabel(bill.payment_method));
  $('#correctPayment').required=!!payment;
  $('#correctWholeBill').checked=false;correctionPaymentHint();
  $('#correctSupplier').value=row.supplier||'';
  $('#correctNote').value=details?.note||'';
  $('#correctAmount').title=bill.can_correct_amount?'':'ยอดนี้แก้ตรงไม่ได้ เพราะมีผลกับสต็อกหรือการชำระ';
  const locks=$('#correctLocks');
  locks.textContent=[!payment&&bill.payment_method?'ช่องทางชำระเงินแก้ไม่ได้หากเคลียร์เบิกแล้วหรือบิลมีหลายช่องทาง':'',
   !bill.can_correct_amount?'ยอดเงินที่ผูกกับสต็อกหรือการชำระแล้วต้องใช้รายการปรับปรุง':'',
   quantityLocked&&row.linked_item?'จำนวนและหน่วยของสินค้าที่ผูกไว้ต้องแก้ผ่านการปรับสต็อก':''].filter(Boolean).join(' · ');
  locks.hidden=!locks.textContent;
  $('#correctReason').value='';$('#correctError').hidden=true;
  $('#expenseCorrection').showModal();
 }
 $('#cancelCorrection').onclick=()=>$('#expenseCorrection').close();
 $('#expenseCorrection').addEventListener('cancel',e=>{if($('#saveCorrection').disabled)e.preventDefault();});
 $('#expenseCorrectionForm').onsubmit=async e=>{
  e.preventDefault();if(!correction||$('#saveCorrection').disabled)return;
  const task=correction,input=$('#correctDescription'),amount=$('#correctAmount'),reason=$('#correctReason'),error=$('#correctError'),save=$('#saveCorrection');
  const payload=task.pending||{line_id:task.row.id,request_id:crypto.randomUUID(),description:input.value.trim(),amount:amount.value,reason:reason.value.trim(),expected_amount:task.row.amount,expected_description:task.row.description};
  if(!task.pending){
   const edit=task.row.edit,payment=task.bill.editable_payment;
   const addChange=(key,value,before)=>{if(value!==before){payload.expected_details=edit;payload[key]=value;}};
   if(edit){
    addChange('note',$('#correctNote').value.trim(),edit.note||'');
    addChange('supplier_name',$('#correctSupplier').value.trim(),task.row.supplier||'');
    if(!task.fieldLocks.correctCategory){
     addChange('category_id',$('#correctCategory').value,edit.category_id||'');
     addChange('subcategory_id',$('#correctSubcategory').value,edit.subcategory_id||'');
    }
    if(!task.fieldLocks.correctUnit){
     addChange('unit_id',$('#correctUnit').value,edit.unit_id||'');
     addChange('quantity',Number($('#correctQuantity').value||0),Number(edit.quantity||0));
    }
   }
   if(payment&&$('#correctPayment').value!==payment.method)Object.assign(payload,{payment_method:$('#correctPayment').value,
    expected_payment_method:payment.method,expected_payment_status:payment.status,expected_payment_amount:payment.amount,
    confirm_whole_bill:$('#correctWholeBill').checked});
  }
  if(!payload.description){error.textContent='กรอกชื่อรายการ';error.hidden=false;return;}
  task.pending=payload;[...correctionFields,'saveCorrection','cancelCorrection'].forEach(id=>$('#'+id).disabled=true);
  try{
   const result=await rpc('correct_expense_line',{payload});
   if(result?.status!=='success')throw Error('ฐานกลางยังไม่ยืนยัน');
   task.pending=null;$('#expenseCorrection').close();state.dayCache.delete(task.date);
   notice('บันทึกการแก้ไขแล้ว');void task.reload();
  }catch(e){
   if(e.definitive)task.pending=null;
   error.textContent=e.message;error.hidden=false;
  }finally{
   correctionFields.forEach(id=>$('#'+id).disabled=!!task.pending||!!task.fieldLocks[id]||(id==='correctSubcategory'&&!$('#correctCategory').value));
   save.disabled=false;$('#cancelCorrection').disabled=false;
  }
 };
 function dayBill(bill,correctionContext=null){
  const article=node('article',{class:'day-bill '+(bill.status==='confirmed'?'':'voided')});article.append(node('header',{},[node('strong',{text:money(bill.total_amount)+' บาท'}),node('span',{text:[bill.status==='confirmed'?'บันทึกแล้ว':'ยกเลิก',bill.accounting_class==='capital'?'เงินลงทุน':'',bill.receiving_status==='pending'?'รอรับสินค้า':bill.receiving_status==='received'?'รับแล้ว':'',paymentLabel(bill.payment_method)].filter(Boolean).join(' · ')})]));
  const ol=node('ol');(bill.lines||[]).forEach(x=>ol.append(node('li',{},[node('div',{class:'day-line'},[node('strong',{text:x.description}),node('b',{text:money(x.amount)})]),node('small',{text:[Number(x.quantity)?x.quantity+' '+(x.unit||''):'',x.supplier,x.edit?.note].filter(Boolean).join(' · ')}),
   correctionContext&&bill.status==='confirmed'&&x.id?button('แก้ไขรายการ','entry-secondary',()=>openCorrection(correctionContext.original||bill,x,correctionContext.date,correctionContext.reload)):null])));
  article.append(ol);return article;
 }
 let postingRequest=0;
 async function loadPostingDay(force=false,keepExpanded=false){
  const date=state.entryDay;if(!date)return;
  const request=++postingRequest,list=$('#postedExpenseLines'),summary=$('#postedExpenseSummary');
  list.replaceChildren();summary.textContent='กำลังโหลดรายการที่บันทึกแล้ว…';
  try{
   const result=await day(date,force);
   if(request!==postingRequest||date!==state.entryDay)return;
   const bills=(result.expenses||[]).filter(bill=>bill.status==='confirmed');
   const count=bills.reduce((n,bill)=>n+(bill.lines||[]).length,0);
   if(!bills.length){summary.textContent='ยังไม่มีรายจ่ายที่บันทึกในวันนี้';return;}
   summary.textContent='บันทึกแล้ว '+count+' รายการ · '+money(bills.reduce((n,bill)=>n+Number(bill.total_amount),0))+' บาท';
   const preview=node('ol',{class:'posted-preview'});
   bills.flatMap(bill=>bill.lines||[]).slice(0,2).forEach(row=>preview.append(node('li',{},[node('span',{text:row.description}),node('b',{text:money(row.amount)})])));
   const more=node('details',{class:'posted-details'},[node('summary',{text:'ดูทั้งหมด '+count+' รายการ'})]);
   list.append(preview,more);
   const context=result.can_correct_expenses?{date,reload:()=>loadPostingDay(true,true)}:null;
   more.addEventListener('toggle',()=>{if(more.open&&more.childElementCount===1)more.append(...bills.map(bill=>dayBill(bill,context)));preview.hidden=more.open;});
   if(keepExpanded)more.open=true;
  }catch(e){
   if(request!==postingRequest||date!==state.entryDay)return;
   summary.textContent='โหลดรายการที่บันทึกแล้วไม่สำเร็จ';
   list.append(button('โหลดใหม่','entry-secondary',()=>loadPostingDay(true)));
  }
 }
 const filter=$('#historyBranch'), search=$('#historySearch');
 let historySnapshot=null;
 function historyTarget(code,date,edit){
  if(!beforeNavigate())return;
  if(code==='HOUSEHOLD')location.assign('household-expenses.html?date='+date);
  else location.assign('expenses.html?'+new URLSearchParams({branch:code,date,...(edit?{view:'history',filter:code}:{})}));
 }
 async function branchHistory(store,date,monthly){
  const code=store.code;
  if(code==='HOUSEHOLD'){
   const data=await rpc('get_household_workspace',{target_date:date,monthly});
   const days=new Map();
   for(const row of data.entries){
    if(!days.has(row.expense_date))days.set(row.expense_date,[]);
    days.get(row.expense_date).push({total_amount:row.amount,status:'confirmed',payment_method:row.payment_method,
     lines:[{...row,unit:row.unit_name,supplier:row.supplier_name}]});
   }
   return [...days].map(([date,bills])=>({date,bills,store}));
  }
  if(monthly){
   const result=await rpc('get_branch_expense_month',{branch_code:code,target_month:date});
   return result.days.map(d=>({...d,store}));
  }
  const result=code===branch.code?await day(date,true):await rpc('get_branch_finance_day',{branch_code:code,target_date:date});
  return [{date,bills:result.expenses,store,result}];
 }
 function renderHistory(){
  if(!historySnapshot)return;
  const {groups,failed,warning}=historySnapshot;
  const selected=filter.value,term=search.value.trim().toLowerCase(),amount=Number(term.replaceAll(',',''));
  const matches=v=>v!=null&&Number.isFinite(amount)&&Math.round(Number(v)*100)===Math.round(amount*100);
  const list=$('#dayEntries'),summary=$('#daySummary');
  $('#historyWarning').textContent=[warning,failed.length?'ยอดยังไม่ครบ · โหลดไม่ได้: '+failed.join(', ')+' กรุณาโหลดใหม่':''].filter(Boolean).join(' · ');
  $('#addDayExpense').disabled=false;
  const storeName=filter.selectedOptions[0]?.textContent;
  $('#addDayExpense').textContent='＋ เพิ่มรายจ่าย · '+(selected?storeName:branch.name);
  list.replaceChildren();summary.replaceChildren();
  const visible=groups.filter(d=>!selected||d.store.code===selected);
  let total=0,capital=0,count=0;
  for(const {date,bills,store,result} of visible){
   const current=store.code===branch.code;
   const context=current&&result?.can_correct_expenses?{date,reload:loadDay}:null;
   const section=node('section',{class:'history-day-group'});
   const open=button('ดูรายวัน','entry-secondary',()=>{
    if(!current)return historyTarget(store.code,date,true);
    filter.value=store.code;search.value='';$('#historyDate').value=date;setHistoryMode('day');
   });
   const heading=new Date(date+'T12:00:00Z').toLocaleDateString('th-TH',{day:'numeric',month:'short',year:'numeric'});
   section.append(node('header',{},[node('strong',{text:store.name+' · '+heading}),!current||!result?open:null]));
   for(const bill of bills){
    const lines=(bill.lines||[]).filter(x=>!term||String(x.description).toLowerCase().includes(term)||
     matches(x.amount)||matches(x.unit_price)||(Number(x.quantity)>0&&matches(x.amount/x.quantity)));
    if(!lines.length)continue;
    const subtotal=lines.reduce((n,x)=>n+Math.round(Number(x.amount)*100),0);
    if(bill.status==='confirmed'){
     count+=lines.length;
     if(bill.accounting_class==='capital')capital+=subtotal;else total+=subtotal;
    }
    section.append(dayBill({...bill,lines,total_amount:subtotal/100},context?{...context,original:bill}:null));
   }
   if(section.childElementCount>1)list.append(section);
  }
  if(!list.children.length)list.textContent=failed.length?'ไม่มีผลจากข้อมูลที่โหลดได้':term?'ไม่พบรายการที่ค้นหา':'ยังไม่มีรายจ่ายในช่วงที่เลือก';
  if(!visible.length&&failed.length)return;
  summary.append(node('div',{class:'day-totals'},[
   node('span',{text:(term?'ยอดที่ค้นพบ ':'รายจ่าย ')+money(total/100)+' บาท'}),
   capital?node('span',{text:'เงินลงทุน '+money(capital/100)+' บาท'}):null,node('span',{text:count+' รายการ'})
  ]));
  const row=visible.find(g=>g.store.code===branch.code&&g.result);
  if(row&&!term&&(selected||filter.options.length<=2||filter.options.length===3&&filter.options[2].value==='HOUSEHOLD'))showHistoryIncome(row.result,row.date);
 }
 function showHistoryIncome(result,date){
   const income=result.income?Number(result.income.cash)+Number(result.income.transfer)+Number(result.income.government)+Number(result.income.other):Number(result.pos_income||0);
   $('#daySummary .day-totals').prepend(node('span',{text:'รายรับ '+branch.name+' '+money(income)}));
   if(result.revenue_mode==='manual'&&result.can_record_income!==false)$('#daySummary').append(button(result.income?'แก้ไขรายรับ':'เพิ่มรายรับ','entry-secondary',()=>editDayIncome(date,result)));
   const other=otherIncomeRows(result.income?.other_entries,result.income?.other);
   if(other.length)$('#daySummary').append(node('div',{class:'other-income day-other-income'},[
    node('strong',{text:'รายรับอื่น · '+money(result.income.other)+' บาท'}),
    node('ul',{},other.map(x=>node('li',{},[node('span',{text:x.note||'ไม่มีหมายเหตุ'}),node('span',{text:money(x.amount)+' บาท'})])))
   ]));
 }
 async function loadDay(){
  const request=++historyRequest,monthly=historyMode==='month',input=$(monthly?'#historyMonth':'#historyDate').value;
  $('#addDayExpense').disabled=true;
  historySnapshot=null;historyUrl();$('#daySummary').replaceChildren();$('#historyWarning').textContent='';
  $('#dayEntries').textContent=input?'กำลังโหลด…':'เลือกช่วงเวลา';
  if(!input)return;
  let stores=[branch],warning='';
  try{
   const rows=await rpc('operations_view',{payload:{mode:'branches'}});
   if(request!==historyRequest)return;
   stores=window.BOY_BRANCHES.merge(rows).filter(b=>b.can_enter_expenses);
   if(!stores.some(b=>b.code===branch.code))stores.unshift(branch);
   const auth=window.BOY_AUTH_CONTEXT;
   if(['admin','manager'].includes(auth?.profile?.company_role)||auth?.localAccess)
    stores.push({code:'HOUSEHOLD',name:'ค่าใช้จ่ายบ้าน'});
  }catch{warning='โหลดรายชื่อสาขาไม่ได้ · แสดงเฉพาะ'+branch.name;}
  if(request!==historyRequest)return;
  const chosen=filter.options.length===1?query.get('filter'):filter.value;
  filter.replaceChildren(new Option('ทุกสาขา',''),...stores.map(s=>new Option(s.name,s.code)));
  if(stores.some(s=>s.code===chosen))filter.value=chosen;
  historyUrl();
  const results=await Promise.allSettled(stores.map(s=>branchHistory(s,monthly?input+'-01':input,monthly)));
  if(request!==historyRequest)return;
  const groups=[],failed=[];
  results.forEach((r,i)=>{if(r.status==='fulfilled')groups.push(...r.value);else failed.push(stores[i].name);});
  if(groups.some(g=>g.store.code!==branch.code))groups.sort((a,b)=>b.date.localeCompare(a.date));
  historySnapshot={groups,failed,warning};renderHistory();
 }
 filter.onchange=()=>{historyUrl();renderHistory();};
 search.oninput=renderHistory;
 function mountBranchMenu(){
  const auth=window.BOY_AUTH_CONTEXT;
  const pinHouseholdLink=auth?.localAccess===true&&!!auth.user?.id&&
   (!state.session||state.session.user?.id===auth.user.id);
  window.BOY_EXPENSE_APP.init(branch.code,{branchOnly:true,onNavigate:beforeNavigate,pinHouseholdLink});
  $('#branchMenu').onclick=()=>window.BOY_EXPENSE_APP.toggleMenu();
 }
 async function start(){
  if(state.started)return;state.started=true;
  try{
   const c=window.BOY_CENTRAL_CONFIG;state.client=window.BOY_AUTH_CLIENT||window.supabase.createClient(c.url,c.publishableKey,{auth:{persistSession:true,autoRefreshToken:true,lockAcquireTimeout:5000,...(window.BOY_SESSION_STORAGE?{storage:window.BOY_SESSION_STORAGE.storage}:{})}});
   const session=await state.client.auth.getSession();state.session=session.data.session;if(!state.session)throw Error('เข้าสู่ระบบออนไลน์ก่อนบันทึก');
   if(!branch){
    const allowed=await window.BOY_BRANCHES.operations(state.client,{mode:'branches'});
    branch=window.BOY_BRANCHES.merge(allowed).find(b=>b.code===query.get('branch')&&b.can_enter_expenses);
    if(!branch)throw Error('ไม่พบสาขาหรือไม่มีสิทธิ์ลงรายจ่าย');
   }
   $('#branchTitle').textContent=branch.name;document.title='รายจ่าย · '+branch.name+' | BOY Operations';$('#entryDate').value=$('#incomeDate').value=$('#historyDate').value=today();$('#historyMonth').value=today().slice(0,7);
   $('#expenseReceivingLink').href='burger.html?'+new URLSearchParams({branch:branch.code,page:'receipts',work:'stock',online:'1'});
   $('#expenseReceivingLink').onclick=event=>{if(!beforeNavigate())event.preventDefault();};
   window.BOY_WORK_NAV?.mount('#workNav',{active:'expenses',branch:branch.code,onNavigate:beforeNavigate});
   mountBranchMenu();
   const legacy=branch.code==='TAWANA'?'tawana.html':branch.code==='BIGC-CENTRAL-PATTAYA'?'bigc.html':'burger.html?branch='+branch.code;
   const url=new URL(legacy,location.href);url.searchParams.set('legacy','1');$('#legacyLink').href=url.href;
   if(branch.expensePath&&!$('#legacyNavigation')){
    const link=node('a',{id:'legacyNavigation',href:url.href},[node('span',{text:'↶'}),node('strong',{text:'กู้ร่าง / ข้อมูลเก่า'})]);
    link.addEventListener('click',event=>{if(!beforeNavigate())event.preventDefault();});$('#historyView .entry-panel').append(link);
   }
   $('#claimsLink').onclick=$('#legacyLink').onclick=event=>{if(!beforeNavigate())event.preventDefault();};
   if(Object.keys(localStorage).some(k=>k.startsWith(branch.code==='TAWANA'?'BOY_TAWANA_DRAFT_':branch.code==='BIGC-CENTRAL-PATTAYA'?'BOY_BIGC_EXPENSE_DRAFT_':'boy-'+branch.slug+'-draft:')||k.startsWith('boy-'+branch.slug+'-outbox:')||k.startsWith('BOY_CENTRAL_DAILY:'+branch.code+':request:')))$('#legacyRecovery').hidden=false;
   const [workspace,cat]=await Promise.all([rpc('get_finance_entry_workspace',dateArgs(null)),catalog()]);state.branchId=workspace.branch_id;
   try{localStorage.setItem('BOY_LAST_BRANCH:'+state.session.user.id,branch.code);}catch{}state.catalog=cat;
   state.cloudDates=new Set((workspace.draft_dates||[]).filter(isDate));
   // Explicitly reveal this subtree only after the branch-authorized response;
   // WebKit may retain inherited hidden visibility after removing the auth style.
   document.documentElement.dataset.financeReady='true';
   const units=new Map(cat.units.map(x=>[x.id,x.name]));cat.items.forEach(x=>{x.option=x.name+' · '+(units.get(x.base_unit_id)||'ค่าใช้จ่าย')+' · '+x.code;$('#entryProductOptions').append(node('option',{value:x.option}));});
   supplierOptions();
   window.BOY_EXPENSE_APP.configureCategories({branchCode:branch.code,categories:async()=>state.catalog.categories,rpc,
    onCreated:async(result,context)=>{state.catalog.categories=result.categories.filter(x=>x.category_type==='item');write(key('catalog'),{schema:2,data:state.catalog,at:Date.now()},true);const row=state.lines.find(x=>x.id===context.lineId);if(row&&result.categories.some(x=>x.id===result.id)){row.category_id=result.parent_id||result.id;row.subcategory_id=result.parent_id?result.id:'';}changed();render();}});
   const legacyLocal=read(key('draft'));
   state.legacyLocal=isDate(legacyLocal?.data?.date)&&hasExpenseEntries(legacyLocal.data)?legacyLocal:null;
   const pending=read(key('pending'));
   const prefix=key('pending:');
   const pendingDays=Object.keys(localStorage).filter(k=>k.startsWith(prefix)).map(k=>k.slice(prefix.length)).filter(isDate).sort().reverse();
   const cloudDay=workspace.selected_date||workspace.data?.date;
   const legacyDay=state.legacyLocal&&!read(dayDraftKey(state.legacyLocal.data.date))?state.legacyLocal.data.date:null;
   const linkedDate=query.get('view')==='history'?null:query.get('date');
   const date=[linkedDate,pending?.date,pendingDays[0],legacyDay,cloudDay,localDays()[0],today()].find(isDate);
   let active=workspace;
   if(date!==cloudDay)active=await rpc('get_finance_entry_workspace',dateArgs(date));
   openDayWorkspace(date,active,read(dayDraftKey(date))||(date===legacyDay?state.legacyLocal:null));
   state.observedDay=today();backups();
   $('#saveExpenses').disabled=false;
   $('#incomeCard').hidden=workspace.revenue_mode!=='manual'||workspace.can_record_income===false;$('#governmentField').hidden=branch.code==='TAWANA';
   if(query.get('view')==='history'){
    if(/^\d{4}-\d{2}-\d{2}$/.test(query.get('date')||''))$('#historyDate').value=query.get('date');
    if(/^\d{4}-(0[1-9]|1[0-2])$/.test(query.get('month')||'')){$('#historyMonth').value=query.get('month');setHistoryMode('month',false);}
    view('history');
   }else{void loadPostingDay();if(!$('#incomeCard').hidden)await loadIncome();}
   scheduleDraftCheck();
  }catch(e){showError(e);$('#draftState').textContent='เชื่อมต่อไม่สำเร็จ';$('#entryNotice').append(document.createElement('br'),button('ลองเชื่อมต่อใหม่','entry-secondary',()=>{state.started=false;start();}));
   if(!state.session&&branch){
    if(window.BOY_AUTH_CONTEXT?.localAccess){
     $('#branchTitle').textContent=branch.name;
     mountBranchMenu();
    }
    $('#entryNotice').append(node('a',{href:'burger.html?online=1&next='+encodeURIComponent('expenses.html?branch='+branch.code),text:'เข้าสู่ระบบออนไลน์'}));
   }
  }
 }
 $('#entryDate').onchange=()=>switchExpenseDay($('#entryDate').value);
 function moveExpenseDay(delta){const date=new Date(state.entryDay+'T12:00:00Z');date.setUTCDate(date.getUTCDate()+delta);return switchExpenseDay(date.toISOString().slice(0,10));}
 $('#entryPrev').onclick=()=>moveExpenseDay(-1);$('#entryNext').onclick=()=>moveExpenseDay(1);$('#entryToday').onclick=()=>switchExpenseDay(today());
 $('#saveExpenses').disabled=$('#addEntryLine').disabled=true;renderDateLocks();
 function addEntryLine(){
  const count=state.lines.length;
  if(count!==1||hasExpenseEntries(snapshot())){state.lines.forEach(x=>x.expanded=false);state.lines.push(line());changed();render();}
  $('#entryLines').lastElementChild?.querySelector('[data-product],input')?.focus();
 }
 $('#addEntryLine').onclick=addEntryLine;
 $('#saveExpenses').onclick=()=>{try{const pending=state.session&&readPending();if(state.conflict&&!pending){void compareDrafts();return;}const lines=pending?.lines||payloadLines();if(!lines.length)throw Error('เพิ่มรายการก่อนบันทึก');$('#entryReviewSummary').textContent=branch.name+' · '+new Intl.DateTimeFormat('th-TH',{dateStyle:'medium',timeZone:'Asia/Bangkok'}).format(new Date((pending?.date||state.entryDay)+'T12:00:00Z'))+' · '+lines.length+' รายการ · '+money(lines.reduce((n,x)=>n+Number(x.line_total),0))+' บาท';
 const waiting=lines.filter(x=>x.receiving_mode==='delivery').length,claims=lines.filter(x=>x.payment_method==='reimbursement_pending').length;
 if(waiting||claims)$('#entryReviewSummary').append(node('small',{text:[waiting?'รอรับ '+waiting+' รายการ':'',claims?'รอเบิก '+claims+' รายการ':''].filter(Boolean).join(' · ')}));
 $('#entryReview').showModal();}catch(e){showError(e);}};
 $('#confirmEntrySave').onclick=saveExpenses;$('#cancelEntryReview').onclick=()=>$('#entryReview').close();
 $('#incomeHeading').onclick=()=>toggleIncome($('#incomeFields').hidden);$('#incomeDate').onchange=loadIncome;$('#saveIncome').onclick=saveIncome;
 for(const [id] of incomeAmounts)$('#'+id).oninput=saveIncomeDraft;
 $('#addOtherIncome').onclick=()=>{if(state.otherIncome.length>=otherIncomeLimit)return;state.otherIncome.push(blankOtherIncome());renderOtherIncome();incomeLock();$('#otherIncomeRows').lastElementChild.querySelector('input').focus();saveIncomeDraft();};
 document.querySelectorAll('[data-view]').forEach(b=>b.onclick=()=>view(b.dataset.view));$('#historyDate').onchange=loadDay;$('#reloadDay').onclick=loadDay;
 $('#historyMonth').onchange=loadDay;
 $('#historyPrev').onclick=()=>moveHistoryDate(-1);$('#historyNext').onclick=()=>moveHistoryDate(1);
 $('#historyByDay').onclick=()=>{if(historyMode!=='day')setHistoryMode('day');};
 $('#historyByMonth').onclick=()=>{if(historyMode!=='month'){$('#historyMonth').value=$('#historyDate').value.slice(0,7)||today().slice(0,7);setHistoryMode('month');}};
 $('#addDayExpense').onclick=addExpenseForDay;$('#closeHistoryIncome').onclick=()=>$('#historyIncomeDialog').close();
 $('#historyIncomeDialog').addEventListener('close',()=>{$('#incomeDate').readOnly=false;$('#incomeSlot').append($('#incomeCard'));});
 $('#compareDrafts').onclick=compareDrafts;
 $('#cancelDraftCompare').onclick=()=>compareDialog.close();
 compareDialog.addEventListener('close',()=>{if(!compareDialog.open)draftComparison=null;});
 compareCloud.onclick=()=>selectDraftVersion(false);
 compareDevice.onclick=()=>selectDraftVersion(true);
 $('#refreshDraft').onclick=()=>state.conflict?compareDrafts():refreshDraft(true);
 window.doSync=changed;window.addEventListener('pagehide',localSave);
 // Update an existing offline worker without clearing drafts or interrupting
 // the current form. This also works when the branch page was never reopened.
 if(navigator.onLine&&'serviceWorker' in navigator){
  navigator.serviceWorker.getRegistration().then(registration=>{
   if(registration?.active?.scriptURL===new URL('burger-sw.js',location.href).href)return registration.update();
  }).catch(()=>{});
 }
 window.addEventListener('online',()=>{if(state.session&&state.draftLoaded){if(state.dirty&&!state.switching&&!readPending())saveDraft().catch(showError);void loadPostingDay(true);}});
 window.addEventListener('pageshow',resumeDraft);window.addEventListener('focus',resumeDraft);
 document.addEventListener('visibilitychange',()=>{if(!document.hidden)resumeDraft();else clearTimeout(state.refreshTimer);});
 if(window.BOY_AUTH_CONTEXT)start();else window.addEventListener('boy-auth-ready',start,{once:true});
 window.BOY_FINANCE_ENTRY={state,start,saveExpenses,saveIncome,payloadLines,snapshot};
})();
