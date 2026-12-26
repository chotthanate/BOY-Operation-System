(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const node = (tag, text) => {
    const el = document.createElement(tag);
    el.textContent = text;
    return el;
  };
  const money = n => n.toLocaleString('th-TH',{style:'currency',currency:'THB'});
  const today = () => new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Bangkok'}).format(new Date());
  const month = $('month'), dialog = $('leave');
  month.value = today().slice(0,7);
  $('query').value = new URLSearchParams(location.search).get('employee') || '';
  let data, busy = false, request = 0, archive, notice = '';
  const archiveEnd = '2026-12-25';
  // Legacy records predate the central leave ledger. Read only; never post a leave twice.
  let endpoint;
  async function legacy(action, params) {
    if (!endpoint) {
      const source = await (await fetch('tawana.html',{signal:AbortSignal.timeout(8000)})).text();
      endpoint = source.match(/resolveWebAppUrl\("(https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec)"/)?.[1];
      if (!endpoint) throw Error('เปิดประวัติเดิมไม่สำเร็จ');
    }
    const res = await fetch(endpoint,{method:'POST',body:JSON.stringify({action,...params}),signal:AbortSignal.timeout(25000)});
    const result = await res.json();
    if (result.status !== 'success') throw Error('อ่านประวัติเดิมไม่สำเร็จ');
    return result;
  }
  async function rpc(payload) {
    const result = await window.BOY_AUTH_CLIENT.schema('boy_central').rpc('employee_workspace',{payload});
    if (result.error) throw result.error;
    return result.data;
  }
  const message = e => /^[ก-๙]/.test(e.message) ? e.message : 'ตรวจสอบข้อมูลไม่ได้ กรุณาโหลดใหม่ก่อนลองอีกครั้ง';
  function display() {
    const list = $('cards');
    const open = new Set([...list.querySelectorAll('details[open]')].map(el=>el.dataset.id));
    list.replaceChildren();
    const [year,m] = month.value.split('-').map(Number);
    const days = new Date(year,m,0).getDate();
    const visible = data.staff.filter(p => (!$('branch').value || p.branch===$('branch').value) &&
      [p.name,p.id,p.position].join(' ').toLowerCase().includes($('query').value.trim().toLowerCase()));
    $('status').textContent = [notice,visible.length+' คน', archive===false?'อ่านวันลาเดิมของทาวน่าไม่ได้ กรุณาโหลดใหม่':''].filter(Boolean).join(' · ');
    for (const p of visible) {
      const card = document.createElement('details');
      card.dataset.id = p.id;
      card.open = open.has(p.id);
      const summary = document.createElement('summary');
      const left = node('span','');
      left.append(node('strong',p.name),node('small',p.store));
      const right = node('span','');
      const info = node('div','');
      info.className = 'info';
      info.append(node('small',[p.id,p.position].filter(Boolean).join(' · ')));
      const rows = data.leaves.filter(r=>r.employee===p.id);
      const historical = p.branch==='TAWANA' && month.value<=archiveEnd.slice(0,7);
      const old = historical && archive?.get?.(p.id);
      const full = rows.filter(r=>r.hours==null).length + Number(old?.leaveDays||0);
      const hours = rows.reduce((n,r)=>n+Number(r.hours),Number(old?.leaveHours||0));
      const monthly = p.type==='รายเดือน';
      const rate = monthly ? Number(p.monthly)/days : Number(p.daily);
      const shift = Number(p.shift) || 10;
      if (historical && !archive) {
        right.append(node('strong','ระบบใหม่: '+full+' วัน · '+hours+' ชม.'),node('small',archive===false?'โหลดวันลาเดิมไม่ได้':'กำลังรวมวันลาเดิม…'));
      } else {
        right.append(node('strong','ลา '+full+' วัน · '+hours+' ชม.'));
        if (old?.leaveDays || old?.leaveHours) info.append(node('small','ประวัติเดิม: '+old.leaveDays+' วัน · '+old.leaveHours+' ชม.'));
        if (rate>0 && p.position?.toLowerCase()!=='owner') {
          const base = Math.max(0,days-full)*rate;
          const deduct = hours*rate/shift;
          const bonus = Math.max(0,2-rows.length-Number(old?.leaveDays||0))*rate;
          if (old?.leaveHours) info.append(node('small','ตรวจวันลารายชั่วโมงเดิมก่อนคำนวณโบนัส'));
          else {
            right.append(node('small','ประมาณ '+money(base-deduct+bonus)));
            info.append(node('small','ค่าแรง '+money(base)+' · หักรายชั่วโมง '+money(deduct)+' · โบนัส '+money(bonus)));
          }
        }
      }
      for (const r of rows) {
        const row = node('div',r.date+' · '+(r.hours==null?'เต็มวัน':r.hours+' ชม.')+' · '+r.store);
        row.className = 'row';
        const cancel = node('button','ยกเลิกลา');
        cancel.onclick = () => {
          if (!busy && confirm('ยกเลิกวันลา '+p.name+' '+r.date+'?'))
            change({action:'cancel',date:r.date,employee:p.id,leave:r.id});
        };
        row.append(cancel);
        info.append(row);
      }
      const add = node('button','＋ เพิ่มวันลา');
      add.onclick = () => openLeave(p);
      const edit = node('a','แก้ข้อมูลพนักงาน');
      edit.href='master-data.html?entity=employees&employee='+encodeURIComponent(p.id);
      edit.style.marginInlineStart='12px';
      info.append(add,edit);
      summary.append(left,right);
      card.append(summary,info);
      list.append(card);
    }
  }

  const pendingArchive = new Map();
  function cache(type,period,value) {
    const user = window.BOY_AUTH_CONTEXT?.user?.id;
    if(!user) return;
    try {
      const storage = type==='old'?localStorage:sessionStorage;
      const key = 'BOY_STAFF_V1:'+user+':'+period+':'+type;
      if(value) storage.setItem(key,JSON.stringify({at:Date.now(),value}));
      else {
        const record=JSON.parse(storage.getItem(key));
        if(record && Date.now()-record.at < (type==='old'?86400000:300000))return record.value;
      }
    } catch {}
  }
  function readArchive(period) {
    if(!pendingArchive.has(period)){
      const [year,m]=period.split('-').map(Number);
      pendingArchive.set(period,legacy('employeeOverview',{year,month:m}).then(d=>{
        if(!Array.isArray(d.employees)||!d.employees.length)throw Error();
        const entries=d.employees.map(({employeeId,leaveDays,leaveHours})=>{
          if(!employeeId||![leaveDays,leaveHours].every(n=>Number.isFinite(Number(n??0))))throw Error();
          return [employeeId,{leaveDays:Number(leaveDays||0),leaveHours:Number(leaveHours||0)}];
        });
        cache('old',period,entries);
        return entries;
      }).finally(()=>pendingArchive.delete(period)));
    }
    return pendingArchive.get(period);
  }
  function show(result,text,preview=false,force=false) {
    const period=month.value, version=request;
    $('cards').inert=preview;
    data=result;
    notice=text;
    const old=cache('old',period);
    archive=Array.isArray(old)?new Map(old):null;
    if(!preview)cache('current',period,result);
    const branch = $('branch'), prev = branch.value;
    branch.replaceChildren(new Option('ทุกสาขา',''));
    for (const [code,store] of new Map(data.staff.map(p=>[p.branch,p.store]))) branch.add(new Option(store,code));
    if ([...branch.options].some(o=>o.value===prev)) branch.value = prev;
    $('add').disabled = preview || !data.staff.length;
    display();
    if(preview){
      $('cards').querySelectorAll('button').forEach(b=>b.disabled=true);
      return;
    }
    if((force||!archive)&&period<=archiveEnd.slice(0,7)&&data.staff.some(p=>p.branch==='TAWANA')){
      readArchive(period).then(entries=>{
        if(version!==request)return;
        archive=new Map(entries);
        display();
      }).catch(()=>{
        if(version!==request)return;
        if(archive)notice='ใช้วันลาเดิมที่เก็บไว้ · รีเฟรชไม่สำเร็จ';
        else archive=false;
        display();
      });
    }
  }
  async function load(event) {
    if(busy)return;
    const version=++request;
    data=null;
    $('cards').replaceChildren();
    $('add').disabled=true;
    $('status').textContent='กำลังโหลด…';
    if(!month.value)month.value=today().slice(0,7);
    const saved=cache('current',month.value);
    if(saved?.staff && saved?.leaves)show(saved,'ข้อมูลในเครื่อง · กำลังอัปเดต',true);
    try {
      const result=await rpc({date:month.value+'-01'});
      if(version===request)show(result,'',false,event?.target===$('reload'));
    } catch(e) {
      if(version===request){
        data=null;
        $('cards').replaceChildren();
        $('status').textContent=message(e);
      }
    }
  }
  function openLeave(person) {
    if(busy || !data) return;
    $('day').value = today().startsWith(month.value)?today():month.value+'-01';
    $('type').value='full';
    $('type').onchange();
    $('hours').value='';
    $('error').textContent='';
    $('people').replaceChildren();
    for(const p of data.staff) {
      if($('branch').value && p.branch!==$('branch').value) continue;
      const label = document.createElement('label'), input = document.createElement('input');
      input.type='checkbox';
      input.value=p.id;
      input.checked=p===person;
      label.append(input,node('span',p.name+' · '+p.store+' · '+p.id));
      $('people').append(label);
    }
    dialog.showModal();
    $('people').querySelector(':checked')?.scrollIntoView({block:'nearest'});
  }
  async function change(payload,people=[]) {
    if(busy) return;
    ++request;
    busy=true;
    const form = dialog.querySelector('form');
    form.inert = month.disabled = $('reload').disabled = true;
    $('error').textContent='กำลังบันทึก…';
    try {
      const tawana = people.filter(p=>p.branch==='TAWANA');
      if (tawana.length && payload.date<=archiveEnd) {
        $('error').textContent='กำลังตรวจวันลาเดิม…';
        const old = await legacy('getLeavesByDate',{date:payload.date});
        if(old.leaves.some(l=>tawana.some(p=>p.name.trim()===l.name.trim()))) throw Error('มีวันลาเดิมในวันที่เลือก กรุณาตรวจสอบ');
      }
      const result = await rpc(payload);
      dialog.close();
      month.value = payload.date.slice(0,7);
      show(result,people.length?'บันทึกวันลาแล้ว '+people.length+' คน':'ยกเลิกวันลาแล้ว');
    } catch(e) {
      $(dialog.open?'error':'status').textContent=message(e);
    } finally {
      form.inert = month.disabled = $('reload').disabled = busy = false;
    }
  }
  dialog.oncancel = e=>{if(busy)e.preventDefault();};
  $('close').onclick=()=>dialog.close();
  $('type').onchange=()=>{
    $('duration').hidden=$('type').value==='full';
    $('hours').required=!$('duration').hidden;
    $('hours').disabled=$('duration').hidden;
  };
  dialog.querySelector('form').onsubmit=e=>{
    e.preventDefault();
    const people=[...$('people').querySelectorAll(':checked')].map(input=>data.staff.find(p=>p.id===input.value));
    if(!people.length){$('error').textContent='เลือกพนักงานก่อนบันทึก';return;}
    const hours=$('type').value==='full'?null:Number($('hours').value);
    change({action:'save',date:$('day').value,items:people.map(({id,branch})=>({id,branch,hours}))},people);
  };
  $('add').onclick=()=>openLeave();
  $('branch').onchange=$('query').oninput=()=>{if(data)display();};
  month.onchange=$('reload').onclick=load;
  window.addEventListener('boy-auth-ready',load,{once:true});
})();
