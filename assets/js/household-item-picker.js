window.householdItemPicker = (name, main, sub, rpc, saveItem) => {
  const addMain=document.getElementById(main.id+'Add');
  const addSub=document.getElementById(sub.id+'Add');
  function openCategory(child){
    if(saveItem.disabled)return;
    const parent_id=child?main.value:null;
    if(child&&!parent_id)return;
    const dialog=document.createElement('dialog');
    dialog.className='home-quick';
    dialog.setAttribute('aria-labelledby','quickTypeTitle');
    dialog.innerHTML=`<form>
      <h3 id="quickTypeTitle"></h3>
      <label><span></span><input maxlength="120" required autofocus></label>
      <small role="alert"></small>
      <footer><button type="button">ยกเลิก</button><button type="submit">บันทึก</button></footer>
    </form>`;
    const form=dialog.querySelector('form'), input=form.querySelector('input');
    const error=form.querySelector('small'), [cancel,submit]=form.querySelectorAll('button');
    form.querySelector('h3').textContent=child?'เพิ่มประเภทย่อย · '+main.selectedOptions[0].text:'เพิ่มประเภทหลัก';
    form.querySelector('span').textContent=child?'ชื่อประเภทย่อย':'ชื่อประเภทหลัก';
    dialog.onclose=()=>dialog.remove();
    dialog.oncancel=e=>{if(submit.disabled)e.preventDefault();};
    cancel.onclick=()=>dialog.close();
    form.onsubmit=async e=>{
      e.preventDefault();
      if(submit.disabled)return;
      const value=input.value.trim();
      if(!value){error.textContent='กรุณากรอกชื่อประเภท';return;}
      error.textContent='';
      submit.disabled=cancel.disabled=input.disabled=true;
      submit.textContent='กำลังบันทึก…';
      try{
        const row=await rpc('add_household_category',{payload:{name:value,parent_id}});
        if(!categories.some(c=>c.id===row.id))categories.push(row);
        if(!child)options(main,categories.filter(c=>!c.parent_id),row.id);
        children(child?row.id:'');
        dialog.close();
      }catch(err){
        error.textContent=/^[ก-๙]/.test(err.message)?err.message:'บันทึกไม่ได้ กรุณาลองใหม่';
        submit.disabled=cancel.disabled=input.disabled=false;
        submit.textContent='บันทึก';
      }
    };
    document.body.append(dialog);
    dialog.showModal();
  }
  addMain.onclick=()=>openCategory(false);
  addSub.onclick=()=>openCategory(true);
  let items=[], categories=[], selected;
  const key=s=>s.trim().toLocaleLowerCase('th');
  const options=(select, rows, value)=>{
    select.replaceChildren(new Option('ไม่ระบุ',''),...rows.map(c=>new Option(c.name,c.id)));
    select.value=value||'';
  };
  function children(value){
    options(sub,categories.filter(c=>c.parent_id===main.value),value);
    sub.disabled=addSub.disabled=!main.value;
  }
  main.onchange=()=>children('');
  function match(){
    const item=items.find(i=>key(i.name)===key(name.value));
    if(selected===item)return;
    selected=item;
    main.value=item?.category_id||'';
    children(item?.subcategory_id);
  }
  name.addEventListener('input',match);
  return {
    reset(data){
      items=data.items;categories=data.categories;selected=null;
      addMain.disabled=false;
      options(main,categories.filter(c=>!c.parent_id));
      match();
    },
    select(item){
      name.value=item.name;
      selected=null;
      match();
      main.focus();
    },
    payload(){
      return {id:selected?.id, name:name.value.trim(),category_id:main.value||null,subcategory_id:sub.value||null};
    }
  };
};
