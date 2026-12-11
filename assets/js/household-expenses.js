(() => {
 'use strict';
 const $=id=>document.getElementById(id);
 function today(){
  const parts=Object.fromEntries(new Intl.DateTimeFormat('en-US',{year:'numeric',month:'2-digit',day:'2-digit',timeZone:'Asia/Bangkok'})
   .formatToParts(new Date()).map(p=>[p.type,p.value]));
  return parts.year+'-'+parts.month+'-'+parts.day;
 }
 const baht=new Intl.NumberFormat('th-TH',{style:'currency',currency:'THB'});
 const dates=new Intl.DateTimeFormat('th-TH',{dateStyle:'medium',timeZone:'Asia/Bangkok'});
 const escName=value=>String(value||'').trim().toLocaleLowerCase('th');
 const fields=['houseDescription','houseDate','houseAmount','houseMethod','houseNote'];
 const methods={cash:'เงินสด',transfer:'เงินโอน',credit_card:'บัตรเครดิต'};
 const el=(tag,text)=>Object.assign(document.createElement(tag),{textContent:text});
 let client,key,items=[],busy=false,adding=false,loadToken=0;
 const pending=()=>JSON.parse(localStorage.getItem(key)||'null');
 function status(message){$('houseStatus').textContent=message;$('houseStatus').hidden=!message;}
 function lock(saved){
  fields.forEach(id=>$(id).disabled=!!saved);
  $('openHouseItem').disabled=!!saved;
  $('saveHouseExpense').textContent=saved?'ตรวจผลรายการเดิม':'บันทึกรายจ่ายบ้าน';
 }
 async function rpc(name,args={}){
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),12000);
  try{
   const {data,error}=await client.schema('boy_central').rpc(name,args).abortSignal(controller.signal);
   if(error)throw error;return data;
  }finally{clearTimeout(timer);}
 }
 function syncItems(){ $('houseItems').replaceChildren(...items.map(x=>Object.assign(el('option',''),{value:x.name}))); }
 function setPeriod(date){
  const [year,month]=date.split('-');
  if(!$('houseYear').querySelector(`option[value="${year}"]`))$('houseYear').append(Object.assign(el('option',String(Number(year)+543)),{value:year}));
  $('houseYear').value=year;$('houseMonth').value=month;
 }
 function movePeriod(delta){
  const date=new Date(`${$('houseYear').value}-${$('houseMonth').value}-01T12:00:00Z`);
  date.setUTCMonth(date.getUTCMonth()+delta);setPeriod(date.toISOString().slice(0,10));
  void load().catch(e=>status(e.message));
 }
 async function load(){
  const token=++loadToken,month=$('houseYear').value+'-'+$('houseMonth').value;
  if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))return;
  const data=await rpc('get_household_expenses',{target_month:month+'-01'});
  if(token!==loadToken)return;
  items=data.items||[];syncItems();
  $('houseTotal').textContent=(data.entries||[]).length+' รายการ · รวม '+baht.format(data.total);
  $('houseRows').replaceChildren(...(data.entries?.length?data.entries.map(row=>{
   const li=el('li',''),label=el('span',row.description);
   label.append(el('small',dates.format(new Date(row.expense_date+'T12:00:00+07:00'))+' · '+methods[row.payment_method]));
   if(row.note)label.append(el('small',row.note));
   li.append(label,el('strong',baht.format(row.amount)));return li;
  }):[el('li','ยังไม่มีรายจ่ายบ้านในเดือนนี้')]));
  $('houseEntry').hidden=$('houseHistory').hidden=false;
 }
 async function save(event){
  event.preventDefault();if(busy)return;busy=true;$('saveHouseExpense').disabled=true;
  try{
   let payload=pending();
   if(!payload){
    const description=$('houseDescription').value.trim();
    if(!description){status('กรอกชื่อรายการ');return;}
    payload={request_id:crypto.randomUUID(),description,item_id:items.find(x=>escName(x.name)===escName(description))?.id||null,
     expense_date:$('houseDate').value,amount:$('houseAmount').value,payment_method:$('houseMethod').value,note:$('houseNote').value.trim()};
    localStorage.setItem(key,JSON.stringify(payload));lock(payload);
   }
   const result=await rpc('record_household_expense',{payload});
   if(result?.status!=='success')throw Error('ฐานกลางยังไม่ยืนยัน');
   localStorage.removeItem(key);lock(null);$('houseForm').reset();$('houseDate').value=payload.expense_date;
   setPeriod(payload.expense_date);status('บันทึกรายจ่ายบ้านแล้ว');
   await load().catch(()=>status('บันทึกแล้ว แต่ยังโหลดประวัติล่าสุดไม่ได้'));
  }catch(e){
   if(['P0001','22007','22008','22P02','42501'].includes(e.code)){localStorage.removeItem(key);lock(null);}
   status(e.message||'ยังไม่ทราบผลการบันทึก กรุณากดตรวจผลรายการเดิม');
  }finally{busy=false;$('saveHouseExpense').disabled=false;}
 }
 async function addItem(event){
  event.preventDefault();if(adding)return;
  const name=$('houseItemName').value.trim(),error=$('houseItemError');
  if(!name){error.textContent='กรอกชื่อรายการ';error.hidden=false;return;}
  error.hidden=true;adding=true;$('saveHouseItem').disabled=$('closeHouseItem').disabled=true;
  try{
   const item=await rpc('add_household_item',{payload:{name}});
   if(!items.some(x=>x.id===item.id))items.push(item);
   syncItems();$('houseDescription').value=item.name;$('houseItemDialog').close();
  }catch(e){error.textContent=e.message||'เพิ่มรายการไม่สำเร็จ';error.hidden=false;}
  finally{adding=false;$('saveHouseItem').disabled=$('closeHouseItem').disabled=false;}
 }
 async function init(){
  const user=window.BOY_AUTH_CONTEXT?.user;
  client=window.BOY_AUTH_CLIENT;if(!client||!user)return;
  document.documentElement.dataset.householdReady='true';
  key='BOY_HOUSEHOLD_PENDING_V1:'+user.id;
  const day=today(),currentYear=Number(day.slice(0,4));
  $('houseDate').value=day;
  const thaiMonth=new Intl.DateTimeFormat('th-TH',{month:'short',timeZone:'UTC'});
  $('houseMonth').replaceChildren(...Array.from({length:12},(_,i)=>Object.assign(el('option',thaiMonth.format(new Date(Date.UTC(2026,i,10)))),{value:String(i+1).padStart(2,'0')})));
  $('houseYear').replaceChildren(...Array.from({length:12},(_,i)=>currentYear+1-i).map(y=>Object.assign(el('option',String(y+543)),{value:String(y)})));
  setPeriod(day);
  $('houseForm').onsubmit=save;$('houseItemForm').onsubmit=addItem;
  $('openHouseItem').onclick=()=>{$('houseItemName').value='';$('houseItemError').hidden=true;$('houseItemDialog').showModal();};
  $('closeHouseItem').onclick=()=>$('houseItemDialog').close();
  $('houseItemDialog').addEventListener('cancel',e=>{if(adding)e.preventDefault();});
  $('houseMonth').onchange=$('houseYear').onchange=()=>load().catch(e=>status(e.message));
  $('housePrevMonth').onclick=()=>movePeriod(-1);$('houseNextMonth').onclick=()=>movePeriod(1);
  try{
   const saved=pending();
   if(saved){const values=[saved.description,saved.expense_date,saved.amount,saved.payment_method,saved.note];
    fields.forEach((id,i)=>$(id).value=values[i]??'');lock(saved);}
   await load();
  }catch(e){status(e.message||'เปิดค่าใช้จ่ายบ้านไม่สำเร็จ');}
 }
 if(window.BOY_AUTH_CONTEXT)init();else window.addEventListener('boy-auth-ready',init,{once:true});
})();
