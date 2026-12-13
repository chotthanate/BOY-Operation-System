(() => {
 'use strict';
 const $=id=>document.getElementById(id);
 const baht=new Intl.NumberFormat('th-TH',{style:'currency',currency:'THB'});
 const today=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Bangkok'}).format(new Date());
 const dates=new Intl.DateTimeFormat('th-TH',{dateStyle:'medium',timeZone:'Asia/Bangkok'});
 const el=(tag,text)=>Object.assign(document.createElement(tag),{textContent:text});
 const fields=['cardDescription','cardDate','cardAmount'];
 let key,clearKey,client,busy=false,clearing=false,clearTarget=null,historyLoad=0;
 function status(message){$('cardStatus').textContent=message;$('cardStatus').hidden=!message;}
 const pending=()=>JSON.parse(localStorage.getItem(key)||'null');
 const pendingClear=()=>JSON.parse(localStorage.getItem(clearKey)||'null');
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
  const rows=data.rows.filter(row=>Number(row.remaining)>0);
  $('retryCardClear').hidden=!pendingClear();
  $('cardRows').replaceChildren(...(rows.length?rows.map(row=>{
   const li=el('li',''),label=el('span',row.description);
   label.append(el('small',dayLabel(row.purchase_date)+' · ยอดเดิม '+baht.format(row.amount)));
   const actions=el('span',''),button=el('button','ตัดยอด');actions.className='card-row-actions';
   button.type='button';button.className='entry-secondary';button.disabled=!!pendingClear();
   button.setAttribute('aria-label','ตัดยอด '+row.description);button.onclick=()=>openClear(row);
   actions.append(el('strong',baht.format(row.remaining)),button);li.append(label,actions);return li;
  }):[el('li','ไม่มียอดคงเหลือสำหรับหัก')]));
  $('personalCardFormPanel').hidden=$('personalCardHistory').hidden=$('cardClearHistory').hidden=false;
 }
 const dayLabel=date=>dates.format(new Date(date+'T12:00:00+07:00'));
 async function loadHistory(){
  const target=$('cardClearHistoryRows'), request=++historyLoad;
  target.textContent='กำลังโหลดประวัติ…';
  try{
   const rounds=await rpc('list_personal_card_clear_history');
   if(request!==historyLoad)return;
   target.replaceChildren(...(rounds.length?rounds.map(round=>{
    const details=el('details',''),kind=round.kind==='manual'?'ตัดยอดเอง':'หักรอบเบิก';
    details.append(el('summary',dates.format(new Date(round.cleared_at))+' · '+kind+' · '+baht.format(round.amount)));
    const list=el('ul','');list.className='card-list';
    for(const row of round.lines){
     const li=el('li',''),label=el('span',row.description);label.append(el('small',dayLabel(row.purchase_date)));
     li.append(label,el('strong',baht.format(row.amount)));list.append(li);
    }
    details.append(list);if(round.note)details.append(el('p',round.note));return details;
   }):[el('p','ยังไม่มีรายการที่ตัดยอด')]));
  }catch(error){if(request===historyLoad)target.textContent='โหลดประวัติไม่สำเร็จ · ปิดแล้วเปิดใหม่เพื่อลองอีกครั้ง';}
 }
 function clearError(message=''){$('cardClearError').textContent=message;$('cardClearError').hidden=!message;}
 function openClear(row){
  if(clearing||$('cardClearDialog').open)return;
  try{
   const prior=pendingClear();if(!prior&&!row)return;
   clearTarget=row||null;
   $('cardClearTitle').textContent=prior?'ตรวจผลการตัดยอดเดิม':'ตัดยอดคงเหลือ';
   $('cardClearItem').textContent=prior?'ยอดที่รอตรวจ '+baht.format(prior.amount):row.description+' · คงเหลือ '+baht.format(row.remaining);
   const amount=$('cardClearAmount'),note=$('cardClearNote');
   amount.value=prior?.amount??row.remaining;amount.max=prior?.expected_remaining??row.remaining;amount.disabled=note.disabled=!!prior;
   note.value=prior?.note??'';$('confirmCardClear').textContent=prior?'ตรวจผล':'ยืนยันตัดยอด';
   clearError();$('cardClearDialog').showModal();
  }catch(e){status(e.message||'เปิดการตัดยอดไม่สำเร็จ');}
 }
 async function clearBalance(event){
  event.preventDefault();if(clearing)return;
  const confirm=$('confirmCardClear'),cancel=$('cancelCardClear'),dialog=$('cardClearDialog');
  let payload,submitted=false;clearing=true;confirm.disabled=cancel.disabled=true;clearError();
  try{
   payload=pendingClear();
   if(!payload){
    if(!clearTarget)return;
    payload={request_id:crypto.randomUUID(),charge_id:clearTarget.id,expected_remaining:clearTarget.remaining,
     amount:$('cardClearAmount').value,note:$('cardClearNote').value.trim()};
    localStorage.setItem(clearKey,JSON.stringify(payload));
   }
   submitted=true;
   const result=await rpc('clear_personal_card_balance',{payload});
   if(result?.status!=='success')throw Error('ฐานกลางยังไม่ยืนยัน');
   localStorage.removeItem(clearKey);dialog.close();status('ตัดยอดแล้ว '+baht.format(result.offset));
   await load().catch(()=>status('ตัดยอดแล้ว แต่ยังโหลดยอดล่าสุดไม่ได้'));
   if($('cardClearHistory').open)void loadHistory();
  }catch(error){
   if(submitted&&['P0001','22P02','42501'].includes(error.code)){
    localStorage.removeItem(clearKey);dialog.close();status(error.message||'ตัดยอดไม่สำเร็จ');
    await load().catch(()=>{});
   }else{
   if(submitted){$('retryCardClear').hidden=false;$('cardClearAmount').disabled=$('cardClearNote').disabled=true;confirm.textContent='ตรวจผล';}
    clearError(error.message||'ยังไม่ทราบผล กรุณาตรวจคำขอเดิม');
   }
  }finally{clearing=false;confirm.disabled=cancel.disabled=false;}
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
   localStorage.removeItem(key);inputs(null);status('บันทึกรายการแล้ว');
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
  key='BOY_CARD_PENDING_V1:'+user.id;clearKey='BOY_CARD_CLEAR_PENDING_V1:'+user.id;$('cardDate').max=today();
  $('personalCardForm').onsubmit=save;
  $('cardClearForm').onsubmit=clearBalance;
  $('retryCardClear').onclick=()=>openClear(null);
  $('cancelCardClear').onclick=()=>$('cardClearDialog').close();
  $('cardClearDialog').addEventListener('cancel',event=>{if(clearing)event.preventDefault();});
  $('cardClearHistory').addEventListener('toggle',()=>{if($('cardClearHistory').open)void loadHistory();});
  try{inputs(pending());await load();}catch(error){status(error.message||'โหลดรายการบัตรไม่สำเร็จ');}
 }
 if(window.BOY_AUTH_CONTEXT)init();else window.addEventListener('boy-auth-ready',init,{once:true});
})();
