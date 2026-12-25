window.householdItemPicker = (name, main, sub) => {
  let items=[], categories=[], selected;
  const key=s=>s.trim().toLocaleLowerCase('th');
  const options=(select, rows, value)=>{
    select.replaceChildren(new Option('ไม่ระบุ',''),...rows.map(c=>new Option(c.name,c.id)));
    select.value=value||'';
  };
  function children(value){
    options(sub,categories.filter(c=>c.parent_id===main.value),value);
    sub.disabled=!main.value;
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
