(() => {
  'use strict';
  const get=id=>document.getElementById(id);
  const dialog=get('homeCategories'), parent=get('homeParent'), name=get('homeName');
  const save=get('homeSave'), note=get('homeNote'), close=get('homeClose');
  let categories=[], generation=0, saving=false;
  async function rpc(method,args) {
    const client=window.BOY_AUTH_CLIENT || window.BOY_MASTER_STORE?.client?.();
    if(!client || (!window.BOY_AUTH_CLIENT && !(await client.auth.getSession()).data?.session)) throw Error('กรุณาเข้าสู่ระบบออนไลน์ก่อนเพิ่มหมวดหมู่บ้าน');
    const {data,error}=await client.schema('boy_central').rpc(method,args).abortSignal(AbortSignal.timeout(15000));
    if(error) throw error;
    return data;
  }
  const problem=e=>/^[ก-๙]/.test(e.message)?e.message:'เชื่อมต่อไม่ได้ กรุณาปิดแล้วเปิดหมวดหมู่บ้านอีกครั้ง';
  parent.onchange=()=>{get('homeLabel').textContent=parent.value?'ชื่อประเภทย่อย':'ชื่อประเภทหลัก';};
  function render(selected) {
    const mains=categories.filter(c=>!c.parent_id).sort((a,b)=>a.name.localeCompare(b.name,'th'));
    parent.replaceChildren(new Option('＋ สร้างประเภทหลัก',''),...mains.map(c=>new Option(c.name,c.id)));
    parent.value=selected;
    parent.onchange();
    get('homeList').replaceChildren(...mains.map(c=>{
      const row=document.createElement('li'), sub=document.createElement('small');
      row.textContent=c.name;
      sub.textContent=categories.filter(s=>s.parent_id===c.id).map(s=>s.name).join(' · ');
      row.append(sub);
      return row;
    }));
  }
  get('houseScope').onclick=get('houseEditor').onclick=async()=>{
    const seq=++generation;
    save.disabled=true;
    name.value='';
    categories=[];
    render('');
    note.textContent='กำลังโหลดหมวดหมู่…';
    dialog.showModal();
    try {
      const target_date=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Bangkok'}).format(new Date());
      const result=await rpc('get_household_workspace',{target_date,monthly:false});
      if(seq!==generation) return;
      categories=result.categories;
      render('');
      note.textContent='';
      save.disabled=false;
    } catch(e){if(seq===generation) note.textContent=problem(e);}
  };
  close.onclick=()=>dialog.close();
  dialog.oncancel=e=>{if(saving)e.preventDefault();};
  get('homeForm').onsubmit=async e=>{
    e.preventDefault();
    if(save.disabled) return;
    const value=name.value.trim(), parent_id=parent.value||null;
    if(!value){note.textContent='กรอกชื่อประเภท';return;}
    saving=save.disabled=close.disabled=name.disabled=parent.disabled=true;
    note.textContent='กำลังบันทึก…';
    try {
      const row=await rpc('add_household_category',{payload:{name:value,parent_id}});
      const exists=categories.some(c=>c.id===row.id);
      if(!exists) categories.push(row);
      render(parent_id||row.id);
      name.value='';
      note.textContent=(exists?'มีหมวดหมู่นี้แล้ว: ':'บันทึกแล้ว: ')+row.name;
    } catch(e){note.textContent=problem(e);}
    finally{saving=save.disabled=close.disabled=name.disabled=parent.disabled=false;}
  };
})();
