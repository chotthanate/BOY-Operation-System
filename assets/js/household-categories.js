(() => {
  'use strict';
  const get=id=>document.getElementById(id);
  const dialog=get('homeCategories'), parent=get('homeParent'), name=get('homeName');
  const save=get('homeSave'), note=get('homeNote'), close=get('homeClose');
  const picker=householdItemPicker(name,get('homeMain'),get('homeSub'),rpc,save);
  let types=[];
  let itemMode=false, categories=[], generation=0, saving=false;
  async function rpc(method,args) {
    const client=window.BOY_AUTH_CLIENT || window.BOY_MASTER_STORE?.client?.();
    if(!client || (!window.BOY_AUTH_CLIENT && !(await client.auth.getSession()).data?.session)) throw Error('กรุณาเข้าสู่ระบบออนไลน์ก่อนบันทึกข้อมูลบ้าน');
    const {data,error}=await client.schema('boy_central').rpc(method,args).abortSignal(AbortSignal.timeout(15000));
    if(error) throw error;
    return data;
  }
  const problem=e=>/^[ก-๙]/.test(e.message)?e.message:'เชื่อมต่อไม่ได้ กรุณาปิดแล้วเปิดใหม่อีกครั้ง';
  parent.onchange=()=>{get('homeLabel').textContent=parent.value?'ชื่อประเภทย่อย':'ชื่อประเภทหลัก';};
  function render(selected) {
    if(itemMode){
      get('homeList').replaceChildren(...[...categories].sort((a,b)=>a.name.localeCompare(b.name,'th')).map(item=>{
        const row=document.createElement('li');
        const edit=document.createElement('button');
        edit.type='button';edit.className='secondary';
        const labels=[item.category_id,item.subcategory_id].map(id=>types.find(c=>c.id===id)?.name).filter(Boolean);
        edit.textContent=item.name+' · '+(labels.join(' › ')||'ไม่ระบุ')+' ✎';
        edit.onclick=()=>{if(!saving){note.textContent='';picker.select(item);name.scrollIntoView({block:'center'});}};
        row.append(edit);
        return row;
      }));
      return;
    }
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
    itemMode=get('houseScope').dataset.kind==='item';
    get('homeTitle').textContent=itemMode?'รายการสินค้าและค่าใช้จ่าย · บ้าน':'หมวดหมู่ · บ้าน';
    parent.closest('label').hidden=itemMode;
    get('homeMapping').hidden=true;
    get('homeLabel').textContent=itemMode?'ชื่อรายการ':'ชื่อประเภทหลัก';
    save.textContent=itemMode?'บันทึกรายการบ้าน':'บันทึกหมวดหมู่บ้าน';
    save.disabled=true;
    name.value='';
    categories=[];
    render('');
    note.textContent='กำลังโหลด…';
    dialog.showModal();
    try {
      const target_date=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Bangkok'}).format(new Date());
      const result=await rpc('get_household_workspace',{target_date,monthly:false});
      if(seq!==generation) return;
      types=result.categories;
      categories=itemMode?result.items:types;
      if(itemMode){picker.reset(result);get('homeMapping').hidden=false;}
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
    if(!value){note.textContent=itemMode?'กรอกชื่อรายการ':'กรอกชื่อประเภท';return;}
    saving=save.disabled=close.disabled=name.disabled=parent.disabled=true;
    note.textContent='กำลังบันทึก…';
    try {
      const row=itemMode?await rpc('add_household_item',{payload:picker.payload()}):await rpc('add_household_category',{payload:{name:value,parent_id}});
      const exists=categories.some(c=>c.id===row.id);
      if(!exists) categories.push(row);
      else if(itemMode)Object.assign(categories.find(c=>c.id===row.id),row);
      render(parent_id||row.id);
      name.value='';
      if(itemMode)picker.reset({items:categories,categories:types});
      note.textContent=(exists&&!itemMode?'มีชื่อนี้แล้ว: ':'บันทึกแล้ว: ')+row.name;
    } catch(e){note.textContent=problem(e);}
    finally{saving=save.disabled=close.disabled=name.disabled=parent.disabled=false;}
  };
})();
