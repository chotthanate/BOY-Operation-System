(() => {
  'use strict';

  const svgNS = 'http://www.w3.org/2000/svg';
  const handlers = new WeakMap();
  const entries = [
    ['home', 'หน้าแรก', 'm3 10 9-7 9 7v10a1 1 0 0 1-1 1h-4v-7H8v7H4a1 1 0 0 1-1-1Z'],
    ['expenses', 'รายจ่าย', 'M5 3l2 1 2-1 3 1 3-1 2 1 2-1v18l-2-1-2 1-3-1-3 1-2-1-2 1Zm4 6h6m-6 4h6m-6 4h4'],
    ['stock', 'สต็อก', 'm12 3 9 5v8l-9 5-9-5V8Zm-9 5 9 5 9-5m-9 5v8M7.5 5.5l9 5'],
    ['dashboard', 'Dashboard', 'M4 4v16h16M8 15v-3m5 3V6m5 9v-6'],
    ['employees', 'พนักงาน', 'M15 21v-2a6 6 0 0 0-12 0v2M9 3a4 4 0 1 0 0 8 4 4 0 1 0 0-8m7 1a4 4 0 0 1 0 7m1 3a6 6 0 0 1 4 6'],
    ['more', 'เพิ่มเติม', 'M4 12h2m5 0h2m5 0h2']
  ];

  function icon(path) {
    const svg = document.createElementNS(svgNS, 'svg');
    svg.classList.add('boy-work-nav-icon');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    const shape = document.createElementNS(svgNS, 'path');
    shape.setAttribute('d', path);
    svg.append(shape);
    return svg;
  }

  function dashboardLink(value) {
    if (value) {
      try {
        const expected = new URL('dashboard.html', location.href);
        const requested = new URL(value, expected);
        if (requested.origin === expected.origin && requested.pathname === expected.pathname) {
          return 'dashboard.html' + requested.search + requested.hash;
        }
      } catch (_) { /* Use the canonical overview link. */ }
    }
    return 'dashboard.html';
  }

  async function showMore(branch, beforeLeave) {
    if (document.querySelector('#workMore')) return;
    const dialog=document.createElement('dialog');
    dialog.id='workMore';
    dialog.setAttribute('aria-label','เพิ่มเติม');
    dialog.innerHTML='<form method="dialog"><strong>เพิ่มเติม</strong><button aria-label="ปิดเมนูเพิ่มเติม">×</button></form><div>กำลังโหลด…</div>';
    document.body.append(dialog);
    dialog.onclose=()=>dialog.remove();
    dialog.showModal();
    const box=dialog.querySelector('div');
    try {
      // Keep one authoritative menu in the home page, including staff-specific links.
      const response=await fetch('index.html?v=20261226-h1',{signal:AbortSignal.timeout(8000)});
      if (!response.ok) throw Error();
      const doc=new DOMParser().parseFromString(await response.text(),'text/html');
      const groups=doc.querySelectorAll('.home-menu-list section');
      if(!groups.length)throw Error();
      box.replaceChildren();
      for(const group of groups){
        const role=window.BOY_AUTH_CONTEXT?.profile?.company_role;
        const links=[...group.querySelectorAll('a')].filter(item=>item.hasAttribute('data-online-settings')?(role==='admin'||window.BOY_AUTH_CONTEXT?.localAccess):!item.dataset.scope||role==='admin'||(role==='manager'&&item.dataset.scope==='manager'));
        if(!links.length)continue;
        const title=document.createElement('h3');title.textContent=group.querySelector('h3').textContent;box.append(title);
        for(const item of links){
          const href=new URL(item.getAttribute('href'),location.href);
          if(href.origin!==location.origin)continue;
          if(branch&&branch!=='HOUSEHOLD'&&href.searchParams.get('view')==='receipts'){
            href.pathname=href.pathname.replace(/stock\.html$/,'burger.html');
            href.search='?'+new URLSearchParams({branch,page:'receipts',work:'stock',online:'1'});
          }
          const link=document.createElement('a');link.href=href.href;link.textContent=item.textContent;
          if(item.target==='_blank'&&!window.boyStandalone){link.target='_blank';link.rel='noopener';}
          else link.onclick=async e=>{
            e.preventDefault();
            if(!beforeLeave||await beforeLeave(e,link)!==false){dialog.close();location.assign(link.href);}
          };
          box.append(link);
        }
      }
      const home=document.createElement('a');home.href='index.html#more';home.textContent='จัดการการเข้าสู่ระบบ';
      home.onclick=async e=>{e.preventDefault();if(!beforeLeave||await beforeLeave(e,home)!==false)location.assign(home.href);};
      box.append(home);
    }catch{box.textContent='เปิดเมนูไม่ได้ กรุณาปิดแล้วลองอีกครั้ง';}
  }

  function mount(target, { active, branch = null, dashboardHref, onNavigate } = {}) {
    const nav = typeof target === 'string' ? document.querySelector(target) : target;
    if (!nav) return null;
    const links = {
      home: 'index.html',
      expenses: 'expenses.html' + (branch ? '?' + new URLSearchParams({ branch }) : ''),
      stock: 'stock.html',
      dashboard: dashboardLink(dashboardHref),
      employees: 'employees.html',
      more: 'index.html#more'
    };
    nav.classList.add('boy-work-nav');
    if (nav.localName !== 'nav') nav.setAttribute('role', 'navigation');
    nav.setAttribute('aria-label', 'เมนูหลัก');
    nav.replaceChildren(...entries.map(([key, label, path]) => {
      const link = document.createElement('a');
      const text = document.createElement('span');
      link.setAttribute('href', links[key]);
      link.dataset.workSection = key;
      if (key === active) link.setAttribute('aria-current', 'page');
      text.textContent = label;
      link.append(icon(path), text);
      return link;
    }));
    nav.hidden = false;
    document.body.classList.add('boy-work-nav-mounted');
    document.documentElement.classList.add('boy-work-nav-active');
    nav.removeAttribute('aria-busy');

    const previous = handlers.get(nav);
    if (previous) nav.removeEventListener('click', previous);
    handlers.delete(nav);
    // More is available even on pages without a draft guard.

    let pending = false;
    const handle = async event => {
      const link = event.target.closest?.('a[data-work-section]');
      if (event.defaultPrevented || event.button !== 0 || !link || link.parentElement !== nav
        || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey
        || link.hasAttribute('download') || (link.target && link.target !== '_self')) return;
      if(link.dataset.workSection==='more'){event.preventDefault();void showMore(branch,onNavigate);return;}
      if(typeof onNavigate!=='function')return;
      event.preventDefault();
      if (pending) return;
      pending = true;
      const href = link.href;
      nav.setAttribute('aria-busy', 'true');
      try {
        // The caller handles its own draft or form state. Do not leave if
        // it cannot safely save to the existing local storage.
        if (await onNavigate(event, link) !== false && handlers.get(nav) === handle) {
          location.assign(href);
        }
      } catch (_) {
        if (handlers.get(nav) === handle) window.alert('ยังเปลี่ยนหน้าไม่ได้ กรุณาลองใหม่');
      } finally {
        pending = false;
        if (handlers.get(nav) === handle) nav.removeAttribute('aria-busy');
      }
    };
    handlers.set(nav, handle);
    nav.addEventListener('click', handle);
    return nav;
  }

  window.BOY_WORK_NAV = Object.freeze({ mount });
  // Do not move buttons on focus/blur; wait for the actual on-screen keyboard.
  window.visualViewport?.addEventListener('resize',()=>{
    document.body.classList.toggle('keyboard-open',window.innerHeight-window.visualViewport.height>140);
  });
  document.addEventListener('input',event=>{
    if(event.target.closest('#entryLines,#houseLines'))window.BOY_BRANCHES?.trial?.('type');
  });
  document.addEventListener('click',event=>{
    const link=event.target.closest('#expenseNavigation a:not([aria-current])');
    if(link&&!event.defaultPrevented)window.BOY_BRANCHES?.trial?.('switch');
  });
  const auto=document.querySelector('[data-work-auto]');
  if(auto && !new URLSearchParams(location.search).has('quick'))mount(auto,{active:auto.dataset.workAuto});
  // The browser handles normal page returns. Restore scroll after asynchronous lists on uncached returns.
  window.addEventListener('pagehide',()=>{try{history.replaceState({...history.state,boyY:scrollY},'');}catch{}});
  if(performance.getEntriesByType('navigation')[0]?.type==='back_forward'&&history.state?.boyY){
    const y=history.state.boyY;
    let tries=0;
    const timer=setInterval(()=>{if(window.scrollY>=y||++tries>24)return clearInterval(timer);if(document.documentElement.scrollHeight>=innerHeight+y){window.scrollTo(0,y);clearInterval(timer);}},90);
    for(const name of ['pointerdown','wheel','keydown'])window.addEventListener(name,()=>clearInterval(timer),{once:true});
  }
})();
