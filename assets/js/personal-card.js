(() => {
 'use strict';
 const $=id=>document.getElementById(id);
 const baht=new Intl.NumberFormat('th-TH',{style:'currency',currency:'THB'});
 const today=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Bangkok'}).format(new Date());
 const dates=new Intl.DateTimeFormat('th-TH',{dateStyle:'medium',timeZone:'Asia/Bangkok'});
 const el=(tag,text)=>Object.assign(document.createElement(tag),{textContent:text});
 const fields=['cardDescription','cardDate','cardAmount'];
 let key,client,busy=false;
 function status(message){$('cardStatus').textContent=message;$('cardStatus').hidden=!message;}
 const pending=()=>JSON.parse(localStorage.getItem(key)||'null');
 function inputs(saved){
  fields.forEach((id,i)=>{$(id).disabled=!!saved;$(id).value=saved?[saved.description,saved.purchase_date,saved.amount][i]:id==='cardDate'?today():'';});
  $('saveCard').textContent=saved?'ยืนยันรายการเดิมอีกครั้ง':'บันทึกรายการ';
 }
 async function rpc(name,args={}){
  const {data,error}=await client.schema('boy_central').rpc(name,args).abortSignal(AbortSignal.timeout(12000));
  if(error)throw error;return data;
 }
 async function load(){
  const data=await rpc('list_personal_card_charges');
  $('cardRemaining').textContent=baht.format(data.remaining);
  $('cardRows').replaceChildren(...(data.rows.length?data.rows.map(row=>{
   const li=el('li',''),label=el('span',row.description);
   label.append(el('small',dates.format(new Date(row.purchase_date+'T12:00:00+07:00'))+' · ยอดรูด '+baht.format(row.amount)));
   li.append(label,el('strong',Number(row.remaining)?baht.format(row.remaining):'หักครบแล้ว'));return li;
  }):[el('li','ยังไม่มีรายการบัตรส่วนตัว')]));
  $('personalCardFormPanel').hidden=$('personalCardHistory').hidden=false;
 }
 async function save(event){
  event.preventDefault();if(busy)return;busy=true;$('saveCard').disabled=true;
  try{
   let payload=pending();
   if(!payload){
    payload={request_id:crypto.randomUUID(),description:$('cardDescription').value.trim(),purchase_date:$('cardDate').value,amount:$('cardAmount').value};
    if(!payload.description){status('กรอกชื่อรายการ');return;}
    localStorage.setItem(key,JSON.stringify(payload));inputs(payload);
   }
   const result=await rpc('record_personal_card_charge',{payload});
   if(result?.status!=='success')throw Error('ฐานกลางยังไม่ยืนยัน');
   localStorage.removeItem(key);inputs(null);status('บันทึกรายการบัตรส่วนตัวแล้ว');
   await load().catch(()=>status('บันทึกแล้ว แต่ยังโหลดยอดล่าสุดไม่ได้'));
  }catch(error){
   if(['P0001','22007','22008','22P02','42501'].includes(error.code)){
    localStorage.removeItem(key);fields.forEach(id=>$(id).disabled=false);$('saveCard').textContent='บันทึกรายการ';
   }
   status(error.message||'บันทึกไม่สำเร็จ กรุณาตรวจผลด้วยคำขอเดิม');
  }finally{busy=false;$('saveCard').disabled=false;}
 }
 async function init(){
  const user=window.BOY_AUTH_CONTEXT?.user;
  client=window.BOY_AUTH_CLIENT;if(!client||!user)return;
  key='BOY_CARD_PENDING_V1:'+user.id;$('cardDate').max=today();
  $('personalCardForm').onsubmit=save;
  try{inputs(pending());await load();}catch(error){status(error.message||'โหลดรายการบัตรไม่สำเร็จ');}
 }
 if(window.BOY_AUTH_CONTEXT)init();else window.addEventListener('boy-auth-ready',init,{once:true});
})();
