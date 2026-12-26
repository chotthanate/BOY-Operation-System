(() => {
 'use strict';
 const $=id=>document.getElementById(id);
 const today=()=>{
  const p=Object.fromEntries(new Intl.DateTimeFormat('en-US',{year:'numeric',month:'2-digit',day:'2-digit',timeZone:'Asia/Bangkok'})
   .formatToParts(new Date()).map(x=>[x.type,x.value]));
  return p.year+'-'+p.month+'-'+p.day;
 };
 const validDate=d=>/^\d{4}-\d\d-\d\d$/.test(d||'')&&Number.isFinite(Date.parse(d));
 const baht=new Intl.NumberFormat('th-TH',{style:'currency',currency:'THB'});
 const dates=new Intl.DateTimeFormat('th-TH',{dateStyle:'medium',timeZone:'Asia/Bangkok'});
 const dateText=d=>dates.format(new Date(d+'T12:00:00+07:00'));
 const normalized=v=>String(v||'').trim().toLocaleLowerCase('th');
 const methods={cash:'เงินสด',transfer:'เงินโอน',credit_card:'บัตรเครดิต',reimbursement_pending:'รอเบิกค่าใช้จ่าย'};
 const el=(tag,text='')=>Object.assign(document.createElement(tag),{textContent:text});
 const opt=(value,text)=>Object.assign(el('option',text),{value});
 const button=(name,run)=>Object.assign(el('button',name),{type:'button',className:'entry-secondary',onclick:run});
 const blank=()=>({description:'',category_id:'',subcategory_id:'',quantity:'',unit_price:'',amount:'',unit_name:'',supplier_name:'',payment_method:'cash',note:'',expanded:true});
 const hasData=r=>['description','category_id','subcategory_id','quantity','unit_price','amount','unit_name','supplier_name','note'].some(k=>!!String(r[k]??'').trim())||(r.payment_method&&r.payment_method!=='cash');
 let client,base,day,lines=[],items=[],categories=[],canUse=false,busy=false,dailyToken=0,monthToken=0,edit=null,editDraft=null,savingCatalog=false;
 const key=s=>base+s;
 function read(k,fallback=null){try{return JSON.parse(localStorage.getItem(k)||'null')??fallback;}catch{return fallback;}}
 const write=(k,v)=>localStorage.setItem(k,JSON.stringify(v));
 const status=(message,id='houseStatus')=>{$(id).textContent=message;$(id).hidden=!message;};
 const definitive=e=>['P0001','P0002','22007','22008','22P02','23503','42501'].includes(e.code);
 async function rpc(name,args={}){
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),12000);
  try{const {data,error}=await client.schema('boy_central').rpc(name,args).abortSignal(controller.signal);if(error)throw error;return data;}
  finally{clearTimeout(timer);}
 }
 function setCatalog(data){
  items=data.items||[];categories=data.categories||[];
  $('houseItems').replaceChildren(...items.map(x=>opt(x.name,x.name)));
 }
 function setPeriod(date){
  const [year,month]=date.split('-');
  if(![...$('houseYear').options].some(x=>x.value===year))$('houseYear').append(opt(year,String(Number(year)+543)));
  $('houseYear').value=year;$('houseMonth').value=month;
 }
 function movePeriod(delta){
  const date=new Date(`${$('houseYear').value}-${$('houseMonth').value}-01T12:00:00Z`);
  date.setUTCMonth(date.getUTCMonth()+delta);setPeriod(date.toISOString().slice(0,10));void loadMonth();
 }
 function savedRows(data,target){
  $(target).replaceChildren(...(data.entries?.length?data.entries.map(row=>{
   const li=el('li'),label=el('span',row.description),byId=id=>categories.find(c=>c.id===id)?.name;
   label.append(el('small',[dateText(row.expense_date),row.reimbursed_at?'เบิกแล้ว':methods[row.payment_method],byId(row.category_id),byId(row.subcategory_id),
    row.quantity?row.quantity+' '+(row.unit_name||''):'',row.supplier_name].filter(Boolean).join(' · ')));
   if(row.note)label.append(el('small',row.note));
   li.append(label,el('strong',baht.format(row.amount)));
   if(!row.reimbursed_at){const editBtn=button('แก้ไขรายการ',()=>openEdit(row));editBtn.classList.add('house-row-edit');li.append(editBtn);}
   return li;
  }):[el('li','ยังไม่มีรายจ่ายบ้าน')]));
 }
 async function loadDay(){
  const token=++dailyToken,date=day;
  $('housePostedTitle').textContent='กำลังโหลดรายการที่บันทึกแล้ว…';$('housePostedRows').replaceChildren();
  try{
   const data=await rpc('get_household_workspace',{target_date:date,monthly:false});
   if(token!==dailyToken)return;
   setCatalog(data);
   $('housePostedTitle').textContent=data.entries.length?'บันทึกแล้ว '+data.entries.length+' รายการ · '+baht.format(data.total):'ยังไม่มีรายจ่ายในวันที่เลือก';
   if(!$('houseLines').contains(document.activeElement))render();
   savedRows(data,'housePostedRows');
   if(!canUse){canUse=true;$('houseEntry').hidden=false;$('houseTabs').hidden=false;}
  }catch(e){if(token===dailyToken){$('housePostedTitle').textContent='โหลดรายการไม่สำเร็จ';status(e.message);}}
 }
 async function loadMonth(){
  const token=++monthToken,month=$('houseYear').value+'-'+$('houseMonth').value;
  $('houseTotal').textContent='กำลังโหลดประวัติ…';$('houseRows').replaceChildren();
  try{
   const data=await rpc('get_household_workspace',{target_date:month+'-01',monthly:true});
   if(token!==monthToken)return;setCatalog(data);
   $('houseTotal').textContent=data.entries.length+' รายการ · รวม '+baht.format(data.total);
   if(data.entries.length)savedRows(data,'houseRows');else $('houseRows').append(el('li','ยังไม่มีรายจ่ายบ้านในเดือนนี้'));
  }catch(e){if(token===monthToken)$('houseTotal').textContent=e.message;}
 }
 function view(section){
  if(busy)return;
  for(const [id,tab] of [['houseEntry','houseEntryTab'],['houseHistory','houseHistoryTab']]){
   $(id).hidden=id!==section;$(tab).classList.toggle('active',id===section);
  }
  if(section==='houseHistory')void loadMonth();
  else render();
 }
 // Keep legacy arrays intact. Only upload edits based on the revision actually
 // observed by this tab; local snapshots never advance another tab's revision.
 let version=0,baseline='',queue=Promise.resolve(),delay,epoch=0,cloudDates=[],conflict=null;
 const content=rows=>rows.filter(hasData).map(({expanded,...row})=>row);
 const canonical=rows=>JSON.stringify(content(rows).map(row=>Object.fromEntries(Object.entries(row).sort(([a],[b])=>a.localeCompare(b)))));
 const syncLabel=text=>$('houseSync').textContent=text;
 function schedule(){
  clearTimeout(delay);if(!busy&&day&&!pending())delay=setTimeout(()=>synchronize().catch(()=>{}),1500);
 }
 function synchronize(force=false){
  const token=epoch,date=day;
  queue=queue.catch(()=>{}).then(async()=>{
   if(token!==epoch||pending()||(!force&&(busy||$('houseReview').open))||conflict)return;
   const call=p=>rpc('household_draft',{payload:{date,...p}});
   let remote=await call({});
   if(token!==epoch||pending())return;
   if(!Array.isArray(remote?.lines)||!Number.isInteger(remote.revision))throw Error('ตรวจร่างบ้านไม่สำเร็จ');
   cloudDates=remote.dates||[];draftDates();
   const here=canonical(lines),there=canonical(remote.lines);
   const localChanged=here!==baseline;
   if(there!==here&&version!==remote.revision){
    if(localChanged||force||$('houseLines').contains(document.activeElement)){
     conflict=remote;$('houseConflict').hidden=false;
     syncLabel('ร่างต่างกัน · ตรวจเทียบก่อนบันทึก');
     $('houseCompare').textContent='ในเครื่อง '+content(lines).length+' รายการ / ฐานกลาง '+remote.lines.length+' รายการ'+
      (remote.lines.length?' · '+remote.lines.map(r=>r.description+' '+baht.format(Number(r.amount)||0)).join(' · '):' · ตรวจรายการที่บันทึกแล้ว');
     return;
    }
    lines=remote.lines.length?remote.lines.map(r=>({...blank(),...r,expanded:false})):[blank()];
    if(!persist(false))throw Error('เก็บสำเนาไม่สำเร็จ');
    render();void loadDay();
   }else if(there!==here&&localChanged){
    remote=await call({revision:version,lines:content(lines)});
    if(token!==epoch)return;
   }
   version=remote.revision;baseline=canonical(remote.lines);
   write(key('sync:'+day),{version,baseline});
   syncLabel(canonical(lines)!==baseline?'เก็บในเครื่องแล้ว':remote.lines.length?'ซิงก์ร่างแล้ว · '+new Date().toLocaleTimeString('th-TH',{hour:'2-digit',minute:'2-digit'}):'ยังไม่มีรายการใหม่');
  }).catch(e=>{if(token===epoch)syncLabel('ร่างในเครื่อง · ตรวจการเชื่อมต่อ');throw e;});
  return queue;
 }
 function resolveDraft(local){
  if(!conflict||busy)return;
  const backup={device:lines,cloud:conflict};
  try{write(key('backup:'+day+':'+crypto.randomUUID()),backup);}catch{status('เก็บสำเนาไม่ได้ ยังไม่เปลี่ยนร่าง');return;}
  if(local&&!confirm('ใช้ร่างในเครื่องแทนร่างฐานกลาง? โปรดตรวจว่ารายการยังไม่ได้บันทึกจากอีกเครื่อง'))return;
  version=conflict.revision;baseline=canonical(conflict.lines);
  if(!local)lines=conflict.lines.length?conflict.lines.map(r=>({...blank(),...r})):[blank()];
  conflict=null;$('houseConflict').hidden=true;persist();render();void loadDay();
 }
 function persist(sync=true){
  if(!day)return true;
  try{
   if(lines.some(hasData)){write(key('draft:'+day),lines);write(key('lastDate'),day);}
   else localStorage.removeItem(key('draft:'+day));
   if(sync&&canonical(lines)!==baseline){syncLabel('เก็บในเครื่องแล้ว');schedule();}
   return true;
  }catch(_){status('เก็บร่างในเครื่องไม่สำเร็จ กรุณาตรวจพื้นที่จัดเก็บ');return false;}
 }
 const pending=()=>read(key('pending:'+day));
 function draftDates(){
  const dates=new Set(cloudDates.filter(d=>validDate(d)&&d!==day));
  for(const k of Object.keys(localStorage))for(const part of ['draft:','pending:']){
   const prefix=key(part),d=k.startsWith(prefix)?k.slice(prefix.length):null;
   if(validDate(d)&&d!==day)dates.add(d);
  }
  $('houseDraftDays').replaceChildren(...[...dates].sort().reverse().map(d=>button('ร่าง '+dateText(d),()=>selectDay(d))));
 }
 function selectDay(date){
  if(!validDate(date)||busy){$('houseDate').value=day;return;}
  if(day&&!persist()){$('houseDate').value=day;return;}
  if(day&&!conflict&&canonical(lines)!==baseline&&!pending())syncLabel('ร่างวันก่อนเก็บในเครื่องแล้ว');
  clearTimeout(delay);epoch++;conflict=null;$('houseConflict').hidden=true;
  const meta=read(key('sync:'+date));version=meta?.version||0;baseline=meta?.baseline||'[]';
  day=date;$('houseDate').value=date;lines=read(key('draft:'+day),[blank()]);
  if(!lines.length)lines=[blank()];
  if(!lines.some(hasData)&&pending())lines=(pending().lines||[]).map(r=>({...blank(),...r}));
  $('housePosted').open=false;render();void loadDay();syncLabel(pending()?'รอตรวจผลรายการเดิม':'กำลังตรวจร่าง…');synchronize().catch(()=>{});
 }
 function stepDay(delta){const d=new Date(day+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+delta);selectDay(d.toISOString().slice(0,10));}
 function totals(){
  const r=lines.filter(hasData);
  $('houseDraftTotal').textContent='รวม '+baht.format(r.reduce((n,x)=>n+Math.round((Number(x.amount)||0)*100),0)/100);
  $('saveHouseExpense').textContent=pending()?'ตรวจผลรายการเดิม':r.length?'บันทึก '+r.length+' รายการ':'บันทึกรายจ่ายบ้าน';
  $('saveHouseExpense').disabled=busy||(!r.length&&!pending());
 }
 function calculate(r,key){
  const fields=['quantity','unit_price','amount'];if(!fields.includes(key))return;
  const positive=k=>Number(r[k])>0;
  const prev=r.amount_inputs||fields.filter(k=>k!==key&&positive(k)&&k!==r.amount_derived);
  const pair=[...prev.filter(k=>k!==key&&positive(k)),...(positive(key)?[key]:[])].slice(-2);
  const old=r.amount_derived;
  if(old&&old!==key&&!pair.includes(old)&&pair.length<2)r[old]='';
  r.amount_inputs=pair;r.amount_derived='';
  if(pair.length<2)return;
  const auto=fields.find(k=>!pair.includes(k)),q=Number(r.quantity),p=Number(r.unit_price),a=Number(r.amount);
  const value=auto==='quantity'?a/p:auto==='unit_price'?a/q:q*p;
  r[auto]=Number.isFinite(value)?String(Number(value.toFixed(auto==='quantity'?6:auto==='unit_price'?4:2))):'';
  r.amount_derived=auto;
 }
 function editor(r,onChanged,inEdit=false){
  const grid=el('div');grid.className='entry-fields';
  const controls={};
  function field(k,label,options={}){
   const wrap=el('label',label),input=el(options.rows?'select':'input');
   if(options.wide)wrap.className='entry-wide';
   input.dataset.field=k;controls[k]=input;
   if(options.rows)input.append(...options.rows.map(x=>opt(x.id,x.name)));
   else Object.assign(input,{type:options.type||'text',...options.attrs});
   input.value=r[k]??'';wrap.append(input);
   input.addEventListener(options.rows?'change':'input',()=>{
    r[k]=input.value;
    if(k==='description'){
     const item=items.find(x=>normalized(x.name)===normalized(input.value));
     if(item?.id!==r.item_id && (item?.category_id || r.item_id)){
      r.category_id=item?.category_id||'';r.subcategory_id=item?.subcategory_id||'';
      controls.category_id.value=r.category_id;updateSubs();
     }
     r.item_id=item?.id||null;
     addItem.hidden=!normalized(input.value)||!!item;
    }
    if(k==='category_id'){r.subcategory_id='';updateSubs();}
    calculate(r,k);for(const name of ['quantity','unit_price','amount'])if(controls[name]&&name!==k)controls[name].value=r[name]??'';
    onChanged();
   });
   return wrap;
  }
  const none={id:'',name:'ไม่ระบุ'};
  function selectable(rows,value){return value&&!rows.some(x=>x.id===value)?[...rows,{id:value,name:'ประเภทเดิม'}]:rows;}
  const subs=()=>r.category_id?categories.filter(c=>c.parent_id===r.category_id):[];
  function updateSubs(){
   controls.subcategory_id.replaceChildren(...selectable([none,...subs()],r.subcategory_id).map(x=>opt(x.id,x.name)));
   controls.subcategory_id.value=r.subcategory_id||'';controls.subcategory_id.disabled=!r.category_id;
  }
  const nameRow=el('div');nameRow.className='entry-wide house-name-row';
  const addItem=button('＋',()=>openItem(r));
  addItem.className='entry-primary';
  addItem.setAttribute('aria-label','เพิ่มรายการนี้ในตั้งค่าบ้าน');
  addItem.hidden=!normalized(r.description)||items.some(x=>normalized(x.name)===normalized(r.description));
  nameRow.append(field('description','รายการ',{attrs:{maxLength:250,autocomplete:'off',placeholder:'พิมพ์ชื่อหรือเลือกจากรายการของบ้าน'}}),addItem);
  grid.append(nameRow);
  controls.description.setAttribute('list','houseItems');controls.description.required=inEdit;
  grid.append(field('category_id','ประเภทหลัก',{rows:selectable([none,...categories.filter(c=>!c.parent_id)],r.category_id)}),
   field('subcategory_id','ประเภทย่อย',{rows:[none]}));
  updateSubs();
  const amountGrid=el('div');amountGrid.className='entry-amounts entry-wide';
  for(const [k,name,step] of [['quantity','จำนวน','0.000001'],['unit_price','ราคาต่อหน่วย','0.0001'],['amount','ยอดรวม','0.01']])
   amountGrid.append(field(k,name,{type:'number',attrs:{min:k==='unit_price'?'0':step,step,inputMode:'decimal'}}));
  grid.append(amountGrid,field('unit_name','หน่วยซื้อ',{attrs:{maxLength:60}}),
   field('payment_method','ชำระด้วย',{rows:Object.entries(methods).map(([id,name])=>({id,name}))}),
   field('supplier_name','ผู้ขาย',{wide:true,attrs:{maxLength:200}}),field('note','หมายเหตุ',{wide:true,attrs:{maxLength:500}}));
  return grid;
 }
 function render(){
  const locked=!!pending()||read('BOY_HOUSEHOLD_PENDING_V1:'+window.BOY_AUTH_CONTEXT?.user?.id)?.expense_date===day;
  $('houseLines').replaceChildren(...lines.map((r,i)=>{
   const card=el('article');card.className='expense-card';
   const head=el('div');head.className='entry-line-heading';
   const title=button((i+1)+'. '+(r.description||'ยังไม่ระบุรายการ'),()=>{r.expanded=r.expanded===false;persist();render();});title.className='entry-line-toggle';
   head.append(title);card.append(head);
   if(r.expanded!==false){
    const body=el('div');body.className='entry-line-body';
    body.append(editor(r,()=>{persist();totals();title.textContent=(i+1)+'. '+(r.description||'ยังไม่ระบุรายการ');}));
    const actions=el('div');actions.className='entry-actions';
    actions.append(button('ลบรายการนี้',()=>{if(hasData(r)&&!confirm('ลบรายการนี้ออกจากร่างหรือไม่?'))return;lines=lines.filter(x=>x!==r);if(!lines.length)lines=[blank()];persist();render();}),
     button('✓ เก็บในร่าง',()=>{r.expanded=false;persist();render();synchronize().catch(()=>{});}));
    body.append(actions);body.inert=locked;card.append(body);
   }
   return card;
  }));
  $('addHouseLine').disabled=locked||lines.length>=100;
  draftDates();totals();
 }
 function asPayload(r){
  const description=r.description.trim();
  if(!description||!(Number(r.amount)>0))throw Error('กรอกชื่อรายการและยอดรวมให้ครบ');
  const optional=k=>String(r[k]??'').trim()||null;
  return {description,item_id:items.find(x=>normalized(x.name)===normalized(description))?.id||r.item_id||null,
   category_id:optional('category_id'),subcategory_id:optional('subcategory_id'),quantity:optional('quantity'),
   unit_price:optional('unit_price'),amount:optional('amount'),unit_name:optional('unit_name'),supplier_name:optional('supplier_name'),
   note:optional('note'),payment_method:r.payment_method||'cash'};
 }
 function openReview(){
  try{
   const legacy=read('BOY_HOUSEHOLD_PENDING_V1:'+window.BOY_AUTH_CONTEXT?.user?.id),existing=pending();
   const data=legacy?.expense_date===day?[legacy]:(existing?.lines||lines.filter(hasData).map(asPayload));
   if(!data.length)return;
   $('houseReviewSummary').textContent='ค่าใช้จ่ายบ้าน · '+dateText(day)+' · '+data.length+' รายการ · '+baht.format(data.reduce((n,r)=>n+Number(r.amount),0));
   status('','houseReviewError');$('houseReview').showModal();
  }catch(e){status(e.message);}
 }
 async function confirmSave(){
  if(busy)return;busy=true;$('confirmHouseSave').disabled=$('closeHouseReview').disabled=true;
  const legacyKey='BOY_HOUSEHOLD_PENDING_V1:'+window.BOY_AUTH_CONTEXT?.user?.id;
  const legacy=read(legacyKey),useLegacy=legacy?.expense_date===day;
  try{
   let payload=useLegacy?legacy:pending();
   if(!payload){
    if(!persist())throw Error('เก็บร่างในเครื่องไม่สำเร็จ');
    await synchronize(true);
    if(conflict||canonical(lines)!==baseline){$('houseReview').close();throw Error('ตรวจเทียบร่างก่อนบันทึก');}
    payload={request_id:crypto.randomUUID(),draft_revision:version,expense_date:day,lines:lines.filter(hasData).map(asPayload)};
    write(key('pending:'+day),payload);
   }
   const result=await rpc(useLegacy?'record_household_expense':'write_household_workspace',{payload});
   if(result?.status!=='success')throw Error('ฐานกลางยังไม่ยืนยัน กรุณาตรวจผลรายการเดิม');
   localStorage.removeItem(useLegacy?legacyKey:key('pending:'+day));localStorage.removeItem(key('draft:'+day));
   window.BOY_BRANCHES?.trial?.('saved');
   epoch++;baseline='[]';version=payload.draft_revision!=null?payload.draft_revision+1:0;
   try{write(key('sync:'+day),{version,baseline});}catch{localStorage.removeItem(key('sync:'+day));}
   syncLabel('บันทึกแล้ว');
   lines=[blank()];$('houseReview').close();status('บันทึกรายจ่ายบ้านแล้ว');setPeriod(day);$('housePosted').open=true;await loadDay();
  }catch(e){
   if(definitive(e)){localStorage.removeItem(useLegacy?legacyKey:key('pending:'+day));persist();}
   if(conflict)status(e.message);else status(e.message,'houseReviewError');
  }finally{busy=false;$('confirmHouseSave').disabled=$('closeHouseReview').disabled=false;render();}
 }
 function openEdit(row){
  if(busy)return;
  const previous=read(key('edit:'+row.id));
  edit=previous?{...row,revision:previous.expected_revision}:row;
  editDraft={...blank(),...row,...previous?.lines?.[0]};$('houseEditDate').value=previous?.expense_date||row.expense_date;
  $('houseEditFields').replaceChildren(editor(editDraft,()=>{},true));
  lockEditFields(!!previous);status(previous?'มีคำขอเดิมที่ยังไม่ทราบผล กดตรวจผลก่อนแก้เพิ่ม':'','houseEditError');$('houseEdit').showModal();
 }
 function lockEditFields(locked){
  $('houseEditFields').inert=locked;$('houseEditDate').readOnly=locked;
  $('confirmHouseEdit').textContent=locked?'ตรวจผลการแก้ไข':'บันทึกการแก้ไข';
 }
 async function saveEdit(event){
  event.preventDefault();if(busy||!edit)return;
  busy=true;$('confirmHouseEdit').disabled=$('closeHouseEdit').disabled=true;
  try{
   const details={edit_id:edit.id,expected_revision:edit.revision,expense_date:$('houseEditDate').value,lines:[asPayload(editDraft)]};
   const editKey=key('edit:'+edit.id),prior=read(editKey);
   const payload=prior||{...details,request_id:crypto.randomUUID()};write(editKey,payload);lockEditFields(true);
   const result=await rpc('write_household_workspace',{payload});
   if(result?.status!=='success')throw Error('ฐานกลางยังไม่ยืนยัน');
   localStorage.removeItem(editKey);$('houseEdit').close();status('บันทึกการแก้ไขแล้ว');
   await loadDay();if(!$('houseHistory').hidden)await loadMonth();
  }catch(e){if(definitive(e)){localStorage.removeItem(key('edit:'+edit.id));lockEditFields(false);}status(e.message,'houseEditError');}
  finally{busy=false;$('confirmHouseEdit').disabled=$('closeHouseEdit').disabled=false;totals();}
 }
 const picker=householdItemPicker($('houseItemName'),$('houseItemMain'),$('houseItemSub'),rpc,$('saveHouseItem'));
 let itemTarget=null;
 function openItem(row=null){
  itemTarget=row;
  $('houseItemName').value=row?.description?.trim()||'';
  status('','houseItemError');
  picker.reset({items,categories});
  if(row?.category_id){
   $('houseItemMain').value=row.category_id;
   $('houseItemMain').onchange();
   $('houseItemSub').value=row.subcategory_id||'';
  }
  $('houseItemDialog').showModal();
  if(row)$('houseItemMain').focus();
 }
 async function addCatalog(event,category){
  event.preventDefault();if(savingCatalog)return;
  const type=category?'Category':'Item',error='house'+type+'Error',dialog=$('house'+type+'Dialog');
  const name=$('house'+type+'Name').value.trim(),save=$('saveHouse'+type),cancel=$('closeHouse'+type);
  if(!name){status('กรอกชื่อรายการ',error);return;}
  if(!category&&name.length>120){status('กรอกชื่อรายการไม่เกิน 120 ตัวอักษร',error);return;}
  savingCatalog=true;save.disabled=cancel.disabled=true;status('',error);
  try{
   const value=await rpc(category?'add_household_category':'add_household_item',{payload:category?{name,parent_id:$('houseCategoryParent').value||null}:picker.payload()});
   const list=category?categories:items;const previous=list.find(x=>x.id===value.id);if(previous)Object.assign(previous,value);else list.push(value);
   setCatalog({items,categories});
   const target=!category&&itemTarget;
   if(target&&(lines.includes(target)||target===editDraft)){
    Object.assign(target,{description:value.name,item_id:value.id,category_id:value.category_id||'',subcategory_id:value.subcategory_id||''});
    if(target===editDraft)$('houseEditFields').replaceChildren(editor(target,()=>{},true));
    else persist();
   }
   dialog.close();render();
  }catch(e){status(e.message,error);}
  finally{savingCatalog=false;save.disabled=cancel.disabled=false;}
 }
 function init(){
  const user=window.BOY_AUTH_CONTEXT?.user;client=window.BOY_AUTH_CLIENT;if(!client||!user)return;
  // Ask the existing offline worker for its latest navigation rules. Do not
  // reload the open form or clear any locally saved drafts.
  if(navigator.onLine&&'serviceWorker' in navigator)navigator.serviceWorker.getRegistration().then(registration=>{
   if(registration?.active?.scriptURL===new URL('burger-sw.js',location.href).href)return registration.update();
  }).catch(()=>{});
  document.documentElement.dataset.householdReady='true';base='BOY_HOUSEHOLD_WORKSPACE_V1:'+user.id+':';
  const now=today(),currentYear=Number(now.slice(0,4));
  const month=new Intl.DateTimeFormat('th-TH',{month:'short',timeZone:'UTC'});
  $('houseMonth').replaceChildren(...Array.from({length:12},(_,i)=>opt(String(i+1).padStart(2,'0'),month.format(new Date(Date.UTC(2026,i,10))))));
  $('houseYear').replaceChildren(...Array.from({length:12},(_,i)=>currentYear+1-i).map(y=>opt(String(y),String(y+543))));setPeriod(now);
  $('houseDate').onchange=()=>selectDay($('houseDate').value);
  $('housePrevDay').onclick=()=>stepDay(-1);$('houseNextDay').onclick=()=>stepDay(1);$('houseToday').onclick=()=>selectDay(today());
  $('houseEntryTab').onclick=()=>view('houseEntry');$('houseHistoryTab').onclick=()=>view('houseHistory');
  $('houseReimbursementTab').onclick=e=>{if(busy||!persist())e.preventDefault();};
  window.BOY_EXPENSE_APP?.init('HOUSEHOLD',{branchOnly:true,onNavigate:()=>!busy&&persist()});
  $('houseBranchMenu').onclick=()=>window.BOY_EXPENSE_APP?.toggleMenu();
  $('houseMonth').onchange=$('houseYear').onchange=()=>void loadMonth();
  $('housePrevMonth').onclick=()=>movePeriod(-1);$('houseNextMonth').onclick=()=>movePeriod(1);
  $('addHouseLine').onclick=()=>{if(lines.length>=100)return;if(lines.length===1&&!hasData(lines[0])){$('houseLines').querySelector('input')?.focus();return;}
   lines.forEach(r=>r.expanded=false);lines.push(blank());persist();render();$('houseLines').lastElementChild?.querySelector('input')?.focus();};
  $('houseForm').onsubmit=e=>{e.preventDefault();if(!busy&&canUse)openReview();};
  $('confirmHouseSave').onclick=()=>void confirmSave();$('closeHouseReview').onclick=()=>$('houseReview').close();
  $('houseEditForm').onsubmit=saveEdit;$('closeHouseEdit').onclick=()=>$('houseEdit').close();
  for(const type of ['Item','Category']){
   const dialog=$('house'+type+'Dialog');
   $('openHouse'+type).onclick=()=>{
    if(type==='Item')return openItem();
    $('houseCategoryName').value='';status('','houseCategoryError');

    $('houseCategoryParent').replaceChildren(opt('','เป็นประเภทหลัก'),...categories.filter(c=>!c.parent_id).map(c=>opt(c.id,c.name)));
    dialog.showModal();};
   $('closeHouse'+type).onclick=()=>dialog.close();$('house'+type+'Form').onsubmit=e=>void addCatalog(e,type==='Category');
   dialog.addEventListener('cancel',e=>{if(savingCatalog)e.preventDefault();});
  }
  for(const id of ['houseReview','houseEdit'])$(id).addEventListener('cancel',e=>{if(busy)e.preventDefault();});
  const legacy=read('BOY_HOUSEHOLD_PENDING_V1:'+user.id),last=read(key('lastDate'));
  const initial=validDate(legacy?.expense_date)?legacy.expense_date:validDate(last)&&(read(key('draft:'+last))?.some(hasData)||read(key('pending:'+last)))?last:now;
  if(legacy&&validDate(legacy.expense_date)&&!read(key('draft:'+legacy.expense_date)))try{write(key('draft:'+legacy.expense_date),[{...blank(),...legacy}]);}catch(_){}
  $('houseUseCloud').onclick=()=>resolveDraft(false);$('houseUseLocal').onclick=()=>resolveDraft(true);
  window.BOY_WORK_NAV?.mount('#workNav',{active:'expenses',onNavigate:()=>!busy&&persist()});
  const check=()=>{if(!document.hidden&&navigator.onLine&&!busy&&!document.querySelector('dialog[open]')){
   if(!lines.some(hasData)&&!pending()&&day===observed&&observed!==today())selectDay(today());
   observed=today();synchronize().catch(()=>{});
  }};
  let observed=today();
  setInterval(check,12000);window.addEventListener('focus',check);document.addEventListener('visibilitychange',check);
  const requested=new URLSearchParams(location.search).get('date');
  selectDay(validDate(requested)?requested:initial);
 }
 if(window.BOY_AUTH_CONTEXT)init();else window.addEventListener('boy-auth-ready',init,{once:true});
})();
